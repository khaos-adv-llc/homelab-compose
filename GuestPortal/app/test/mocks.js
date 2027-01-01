// Stand-ins for the UniFi gateway and Authentik, used by the tests and dev.js.
import http from 'node:http';
import crypto from 'node:crypto';
import * as jose from 'jose';

const body = async (req) => { let s = ''; for await (const c of req) s += c; return s; };
const json = (res, status, value, headers = {}) => { res.writeHead(status, { 'content-type': 'application/json', ...headers }); res.end(JSON.stringify(value)); };
const listen = (server) => new Promise((r) => server.listen(0, '127.0.0.1', () => r(server.address().port)));

// A gateway with guests on it. `authorized` is what the real one reports.
export async function mockUnifi() {
  const m = { clients: [], calls: [], mode: 'ok', lag: 0 };
  m.join = (ip, mac, extra = {}) => { const c = { mac, ip, hostname: 'Phone', is_guest: true, authorized: false, ...extra }; m.clients.push(c); return c; };
  const server = http.createServer(async (req, res) => {
    const data = await body(req);
    const url = req.url.replace('/proxy/network', '');
    if (req.headers['x-api-key'] !== 'test-key') return json(res, 401, { message: 'Unauthorized' });
    if (m.mode === 'down') return req.socket.destroy();
    if (m.mode === 'garbage') return json(res, 200, { nope: true });
    if (url === '/api/s/default/stat/sta') return json(res, 200, { meta: { rc: 'ok' }, data: m.clients.map((c) => (m.lag-- > 0 ? { ...c, ip: undefined } : c)) });
    if (url === '/api/s/default/cmd/stamgr' && req.method === 'POST') {
      const cmd = JSON.parse(data);
      m.calls.push(cmd);
      const client = m.clients.find((c) => c.mac === cmd.mac);
      if (cmd.cmd === 'authorize-guest') { if (client) client.authorized = true; return json(res, 200, { meta: { rc: 'ok' }, data: [{}] }); }
      if (!client) return json(res, 400, { meta: { rc: 'error', msg: 'api.err.UnknownStation' } });
      if (cmd.cmd === 'unauthorize-guest') client.authorized = false;
      return json(res, 200, { meta: { rc: 'ok' }, data: [] });
    }
    return json(res, 404, {});
  });
  m.url = `http://127.0.0.1:${await listen(server)}`;
  m.close = () => { server.closeAllConnections(); server.close(); };
  return m;
}

export async function mockOidc() {
  const { publicKey, privateKey } = await jose.generateKeyPair('RS256');
  const jwk = { ...(await jose.exportJWK(publicKey)), kid: 'k', alg: 'RS256', use: 'sig' };
  const m = { user: null, codes: new Map() };
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, m.issuer);
    if (url.pathname.endsWith('/.well-known/openid-configuration')) {
      return json(res, 200, { issuer: m.issuer, authorization_endpoint: `${m.issuer}authorize`, token_endpoint: `${m.issuer}token`, userinfo_endpoint: `${m.issuer}userinfo`, jwks_uri: `${m.issuer}jwks`, response_types_supported: ['code'], id_token_signing_alg_values_supported: ['RS256'], code_challenge_methods_supported: ['S256'] });
    }
    if (url.pathname.endsWith('/jwks')) return json(res, 200, { keys: [jwk] });
    if (url.pathname.endsWith('/authorize')) {
      const q = url.searchParams;
      const code = crypto.randomUUID();
      m.codes.set(code, { challenge: q.get('code_challenge'), nonce: q.get('nonce'), user: m.user });
      const back = new URL(q.get('redirect_uri'));
      back.searchParams.set('code', code);
      back.searchParams.set('state', q.get('state'));
      res.writeHead(302, { location: back.href });
      return res.end();
    }
    if (url.pathname.endsWith('/token')) {
      const form = new URLSearchParams(await body(req));
      const tx = m.codes.get(form.get('code'));
      m.codes.delete(form.get('code'));
      if (!tx || crypto.createHash('sha256').update(form.get('code_verifier')).digest('base64url') !== tx.challenge) return json(res, 400, { error: 'invalid_grant' });
      const id_token = await new jose.SignJWT({ ...tx.user, nonce: tx.nonce }).setProtectedHeader({ alg: 'RS256', kid: 'k' }).setIssuer(m.issuer).setAudience('guests').setIssuedAt().setExpirationTime('5m').sign(privateKey);
      return json(res, 200, { access_token: 'a', token_type: 'Bearer', expires_in: 300, id_token });
    }
    return json(res, 404, {});
  });
  m.issuer = `http://127.0.0.1:${await listen(server)}/application/o/guests/`;
  m.close = () => { server.closeAllConnections(); server.close(); };
  return m;
}
