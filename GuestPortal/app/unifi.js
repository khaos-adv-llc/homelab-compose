// The only code that talks to the UniFi gateway. It can do exactly three
// things: list who is on the WiFi, let a guest in, and put a guest out.
//
// The connection handling is Connect's (Connect/app/unifi.js); a fix there
// probably belongs here too. These are the long-standing Network API calls
// rather than the newer /integration/v1 ones, because those refuse a
// username and password login:
//   GET  /api/s/<site>/stat/sta      -> who is connected
//   POST /api/s/<site>/cmd/stamgr    <- authorize-guest, unauthorize-guest, kick-sta
import http from 'node:http';
import https from 'node:https';
import tls from 'node:tls';

const TIMEOUT_MS = 10_000;
const CLIENTS_CACHE_MS = 2_000;

export class UnifiError extends Error {}

const normalise = (fp) => fp.replace(/^sha256[ =:]*(fingerprint=)?/i, '').replace(/[^0-9a-f]/gi, '').toUpperCase();

// For a gateway still on its self-signed certificate. Rather than switching
// verification off, pin it: the socket is only handed to the HTTP client, and
// so the credential only sent, after the fingerprint has matched.
function pinnedAgent(fingerprint) {
  const expected = normalise(fingerprint);
  if (expected.length !== 64) throw new Error('UNIFI_TLS_FINGERPRINT must be a SHA-256 fingerprint');
  const agent = new https.Agent({ keepAlive: false });
  agent.createConnection = (options, done) => {
    const socket = tls.connect({
      host: options.host,
      port: options.port,
      servername: options.servername || undefined,
      rejectUnauthorized: false,
      timeout: TIMEOUT_MS,
    });
    const fail = (err) => { socket.destroy(); done(err); };
    socket.once('error', fail);
    socket.once('timeout', () => fail(new UnifiError('The gateway did not answer in time.')));
    socket.once('secureConnect', () => {
      const actual = normalise(socket.getPeerCertificate().fingerprint256 || '');
      if (actual !== expected) {
        fail(new UnifiError(`The gateway's certificate does not match UNIFI_TLS_FINGERPRINT. It presented ${actual}.`));
        return;
      }
      socket.removeListener('error', fail);
      socket.setTimeout(0);
      done(null, socket);
    });
  };
  return agent;
}

// Some UniFi OS builds send the CSRF token only inside the session cookie, which
// is a JWT. It is our own session, so reading it without verifying is fine.
function csrfFromCookies(cookies) {
  for (const cookie of cookies) {
    const [, payload] = cookie.match(/^(?:UOS_)?TOKEN=[^.;]*\.([^.;]+)/) || [];
    try { if (payload) return JSON.parse(Buffer.from(payload, 'base64url')).csrfToken; } catch { /* not a JWT */ }
  }
  return undefined;
}

export function createUnifi(cfg) {
  const base = new URL(cfg.url);
  const agent = base.protocol === 'https:' && cfg.fingerprint ? pinnedAgent(cfg.fingerprint) : undefined;
  let session = null; // { cookie, csrf } when using username/password
  let cached = null; // { at, promise }

  function send(method, path, body, headers = {}) {
    return new Promise((resolve, reject) => {
      const payload = body === undefined ? undefined : JSON.stringify(body);
      const req = (base.protocol === 'https:' ? https : http).request(new URL(path, base), {
        method,
        agent,
        timeout: TIMEOUT_MS,
        headers: {
          accept: 'application/json',
          ...(payload === undefined ? {} : { 'content-type': 'application/json', 'content-length': Buffer.byteLength(payload) }),
          ...headers,
        },
      }, (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('error', reject);
        res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, text: Buffer.concat(chunks).toString('utf8') }));
      });
      req.on('timeout', () => req.destroy(new UnifiError('The gateway did not answer in time.')));
      req.on('error', (err) => reject(err instanceof UnifiError ? err : new UnifiError(`Could not reach the gateway (${err.code || err.message}).`)));
      req.end(payload);
    });
  }

  async function login() {
    const res = await send('POST', '/api/auth/login', { username: cfg.username, password: cfg.password, rememberMe: false });
    if (res.status !== 200) throw new UnifiError(`The gateway rejected the login (HTTP ${res.status}).`);
    const cookies = res.headers['set-cookie'] || [];
    session = {
      cookie: cookies.map((c) => c.split(';')[0]).join('; '),
      csrf: res.headers['x-csrf-token'] || res.headers['x-updated-csrf-token'] || csrfFromCookies(cookies),
    };
  }

  async function call(method, path, body) {
    let res;
    for (let attempt = 0; ; attempt++) {
      if (!cfg.apiKey && !session) await login();
      const headers = cfg.apiKey
        ? { 'x-api-key': cfg.apiKey }
        : { cookie: session.cookie, ...(session.csrf ? { 'x-csrf-token': session.csrf } : {}) };
      res = await send(method, `/proxy/network${path}`, body, headers);
      if (!cfg.apiKey && res.headers['x-updated-csrf-token']) session.csrf = res.headers['x-updated-csrf-token'];
      // A 401 means the request was refused outright, so repeating it after a
      // fresh login is safe even for writes.
      if (res.status === 401 && !cfg.apiKey && attempt === 0) { session = null; continue; }
      break;
    }
    if (res.status < 200 || res.status > 299) {
      let detail = '';
      try { const j = JSON.parse(res.text); detail = j.message || j.meta?.msg || j.code || ''; } catch { /* not JSON */ }
      throw Object.assign(new UnifiError(`The gateway refused ${method} ${path.split('/').pop()} (HTTP ${res.status}${detail ? `: ${detail}` : ''}).`), { status: res.status });
    }
    if (!res.text) return null;
    try { return JSON.parse(res.text); } catch { throw new UnifiError('The gateway sent an answer that is not JSON.'); }
  }

  const site = encodeURIComponent(cfg.site);
  const manage = (body) => call('POST', `/api/s/${site}/cmd/stamgr`, body);

  async function readClients() {
    const answer = await call('GET', `/api/s/${site}/stat/sta`);
    // Never treat a surprising answer as "nobody here".
    if (!Array.isArray(answer?.data)) throw new UnifiError('The gateway sent an unexpected list of devices.');
    return answer.data.filter((c) => c.is_guest && c.mac).map((c) => ({
      mac: String(c.mac).toLowerCase(),
      ip: c.ip || null,
      name: String(c.name || c.hostname || '').slice(0, 64),
      authorized: c.authorized === true,
    }));
  }

  return {
    // Guests only. Shared for two seconds, so a room full of phones doesn't
    // turn into a storm of requests.
    guests({ fresh = false } = {}) {
      if (fresh || !cached || Date.now() - cached.at > CLIENTS_CACHE_MS) {
        const entry = { at: Date.now(), promise: readClients() };
        entry.promise.catch(() => { if (cached === entry) cached = null; });
        cached = entry;
      }
      return cached.promise;
    },
    async authorize(mac, { minutes, downMbps, upMbps }) {
      cached = null;
      await manage({
        cmd: 'authorize-guest', mac, minutes,
        ...(downMbps ? { down: downMbps * 1000 } : {}),
        ...(upMbps ? { up: upMbps * 1000 } : {}),
      });
      cached = null;
    },
    async remove(mac) {
      cached = null;
      await manage({ cmd: 'unauthorize-guest', mac });
      // Also drops connections that are already open. The device is out either
      // way, so a refusal here doesn't matter.
      await manage({ cmd: 'kick-sta', mac }).catch(() => {});
      cached = null;
    },
  };
}
