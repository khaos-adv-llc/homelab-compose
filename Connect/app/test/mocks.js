// Stand-ins for the UniFi gateway and Authentik, used by the tests and dev.js.
import http from 'node:http';
import https from 'node:https';
import crypto from 'node:crypto';
import * as jose from 'jose';

const body = async (req) => { let s = ''; for await (const c of req) s += c; return s; };
const json = (res, status, value, headers = {}) => { res.writeHead(status, { 'content-type': 'application/json', ...headers }); res.end(JSON.stringify(value)); };
const listen = (server) => new Promise((r) => server.listen(0, '127.0.0.1', () => r(server.address().port)));
export const key = () => crypto.randomBytes(32).toString('base64');

export const SERVER_KEY = Buffer.from('not a real key, used in tests 01').toString('base64');

export async function mockUnifi({ tls } = {}) {
  const m = { peers: [{ _id: 'hand-made', name: 'Made by hand', interface_ip: '10.200.201.2', public_key: key(), allowed_ips: [], network_id: 'net1' }], calls: [], mode: 'ok', requests: 0, csrfHeader: true };
  const session = `TOKEN=h.${Buffer.from('{"csrfToken":"csrf"}').toString('base64url')}.s`;
  let n = 0;
  const handler = async (req, res) => {
    m.requests++;
    const data = await body(req);
    const url = req.url.replace('/proxy/network', '');
    m.calls.push(`${req.method} ${url}`);
    if (url === '/api/auth/login') {
      const { username, password } = JSON.parse(data);
      if (username !== 'portal' || password !== 'pw') return json(res, 403, {});
      return json(res, 200, {}, { 'set-cookie': `${session}; path=/; httponly`, ...(m.csrfHeader ? { 'x-csrf-token': 'csrf' } : {}) });
    }
    const byCookie = req.headers.cookie === session && (req.method === 'GET' || req.headers['x-csrf-token'] === 'csrf');
    if (req.headers['x-api-key'] !== 'test-key' && !byCookie) return json(res, 401, { message: 'Unauthorized' });
    if (m.mode === 'down') return req.socket.destroy();
    if (m.mode === 'garbage') return json(res, 200, { nope: true });
    if (url === '/api/s/default/rest/networkconf') {
      return json(res, 200, { meta: { rc: 'ok' }, data: [
        { _id: 'lan', name: 'Trusted', purpose: 'corporate' },
        { _id: 'net0', name: 'WireGuard VPN Server', vpn_type: 'wireguard-server', ip_subnet: '10.200.200.1/24', wireguard_public_key: key(), local_port: 51820 },
        { _id: 'net1', name: 'Household VPN', purpose: 'remote-user-vpn', vpn_type: 'wireguard-server', enabled: true, ip_subnet: '10.200.201.1/24', local_port: '51822', wireguard_public_key: SERVER_KEY, x_wireguard_private_key: 'SECRET', dhcpd_dns_enabled: true, dhcpd_dns_1: '10.210.40.2' },
      ] });
    }
    const base = '/v2/api/site/default/wireguard/net1/users';
    if (url === base && req.method === 'GET') return json(res, 200, m.peers);
    if (url === `${base}/batch` && req.method === 'POST') {
      if (m.mode === 'refuse-add') return json(res, 400, { message: 'no' });
      if (m.mode !== 'lose-add') m.peers.push(...JSON.parse(data).map((p) => ({ _id: `p${++n}`, network_id: 'net1', ...p })));
      if (m.mode === 'add-then-drop') return req.socket.destroy();
      return json(res, 200, []);
    }
    if (url === `${base}/batch_delete` && req.method === 'POST') {
      if (m.mode === 'no-delete') return json(res, 500, {});
      const ids = JSON.parse(data);
      m.peers = m.peers.filter((p) => !ids.includes(p._id));
      return json(res, 200, {});
    }
    return json(res, 405, { code: 'api.err.MethodNotAllowed' });
  };
  const server = tls ? https.createServer(tls, handler) : http.createServer(handler);
  m.url = `${tls ? 'https' : 'http'}://127.0.0.1:${await listen(server)}`;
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
      const id_token = await new jose.SignJWT({ ...tx.user, nonce: tx.nonce }).setProtectedHeader({ alg: 'RS256', kid: 'k' }).setIssuer(m.issuer).setAudience('connect').setIssuedAt().setExpirationTime('5m').sign(privateKey);
      return json(res, 200, { access_token: 'a', token_type: 'Bearer', expires_in: 300, id_token });
    }
    return json(res, 404, {});
  });
  m.issuer = `http://127.0.0.1:${await listen(server)}/application/o/connect/`;
  m.close = () => { server.closeAllConnections(); server.close(); };
  return m;
}
