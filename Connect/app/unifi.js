// The only code that talks to the UniFi gateway. It can do exactly four things:
// find the WireGuard server, list its peers, add one peer, delete peers by id.
//
// Ubiquiti does not document the peer endpoints. The shapes used here match
// what three independent open-source clients send (ubiquiti-community and
// filipowm's go-unifi, imaustink/unifi-operator):
//   GET  /v2/api/site/<site>/wireguard/<networkId>/users               -> [peer]
//   POST /v2/api/site/<site>/wireguard/<networkId>/users/batch         <- [peer]
//   POST /v2/api/site/<site>/wireguard/<networkId>/users/batch_delete  <- [id]
// There is also a PUT, deliberately unused: it replaces the whole peer and
// silently drops a pre-shared key that isn't sent back.
import http from 'node:http';
import https from 'node:https';
import tls from 'node:tls';

const TIMEOUT_MS = 10_000;
const SERVER_CACHE_MS = 5 * 60_000;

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
  let cached = null;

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
      throw new UnifiError(`The gateway refused ${method} ${path.split('/').pop()} (HTTP ${res.status}${detail ? `: ${detail}` : ''}).`);
    }
    if (!res.text) return null;
    try { return JSON.parse(res.text); } catch { throw new UnifiError('The gateway sent an answer that is not JSON.'); }
  }

  const site = encodeURIComponent(cfg.site);

  async function getServer() {
    if (cached && cached.until > Date.now()) return cached.server;
    const answer = await call('GET', `/api/s/${site}/rest/networkconf`);
    if (!Array.isArray(answer?.data)) throw new UnifiError('The gateway sent an unexpected network list.');
    const servers = answer.data.filter((n) => n.vpn_type === 'wireguard-server');
    const matches = servers.filter((n) => n.name === cfg.server);
    if (matches.length !== 1) {
      throw new UnifiError(`Expected one WireGuard server named "${cfg.server}", found ${matches.length}. Available: ${servers.map((s) => s.name).join(', ') || 'none'}.`);
    }
    // This object also carries the server's private key. Copy out only what is
    // needed so the key can't end up in a log or an API answer.
    const n = matches[0];
    const server = {
      id: n._id,
      name: n.name,
      enabled: n.enabled !== false,
      subnet: n.ip_subnet,
      port: n.local_port ? Number(n.local_port) : null,
      publicKey: n.wireguard_public_key || null,
      dns: n.dhcpd_dns_enabled ? [n.dhcpd_dns_1, n.dhcpd_dns_2].filter(Boolean) : [],
    };
    if (!server.publicKey) throw new UnifiError('The gateway did not report the WireGuard server public key.');
    if (!server.subnet) throw new UnifiError('The gateway did not report the WireGuard server subnet.');
    cached = { server, until: Date.now() + SERVER_CACHE_MS };
    return server;
  }

  const peersPath = async () => `/v2/api/site/${site}/wireguard/${encodeURIComponent((await getServer()).id)}/users`;

  async function listPeers() {
    const peers = await call('GET', await peersPath());
    // Never treat a surprising answer as "no peers": that would make revoked
    // access look already removed.
    if (!Array.isArray(peers) || peers.some((p) => !p?._id || !p.public_key)) {
      throw new UnifiError('The gateway sent an unexpected peer list.');
    }
    return peers.map((p) => ({ id: p._id, name: p.name, ip: p.interface_ip, publicKey: p.public_key }));
  }

  return {
    getServer,
    listPeers,
    async addPeer({ name, ip, publicKey }) {
      await call('POST', `${await peersPath()}/batch`, [{ name, interface_ip: ip, public_key: publicKey, allowed_ips: [] }]);
    },
    async deletePeers(ids) {
      if (ids.length) await call('POST', `${await peersPath()}/batch_delete`, ids);
    },
  };
}
