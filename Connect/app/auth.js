// Login through Authentik: authorization code flow with PKCE, state and nonce.
// Sessions live in the database; the cookie holds a random id and nothing else.
import crypto from 'node:crypto';
import * as oidc from 'openid-client';

const SESSION_MS = 8 * 3_600_000; // group membership is re-read at every login
const LOGIN_MS = 10 * 60_000;
const MAX_PENDING_LOGINS = 5000;

const hash = (v) => crypto.createHash('sha256').update(v).digest('hex');
const cookies = (req) => Object.fromEntries((req.headers.cookie || '').split(';').map((c) => {
  const i = c.indexOf('=');
  return [c.slice(0, i).trim(), c.slice(i + 1).trim()];
}));

export function createAuth({ cfg, db }) {
  // __Host- cookies can't be set or shadowed by other valdeze.ch subdomains.
  const prefix = cfg.secure ? '__Host-' : '';
  const SESSION = `${prefix}connect`;
  const LOGIN = `${prefix}connect-login`;
  const cookieOptions = { httpOnly: true, secure: cfg.secure, sameSite: 'lax', path: '/' };
  const pending = new Map();
  const redirectUri = `${cfg.baseUrl}/auth/callback`;

  let discovered;
  async function provider() {
    if (!discovered) {
      const issuer = new URL(cfg.oidc.issuer);
      const local = ['localhost', '127.0.0.1'].includes(issuer.hostname);
      discovered = oidc.discovery(issuer, cfg.oidc.clientId, cfg.oidc.clientSecret, undefined,
        local ? { execute: [oidc.allowInsecureRequests] } : undefined)
        .catch((err) => { discovered = undefined; throw err; });
    }
    return discovered;
  }

  return {
    async start(req, res) {
      const config = await provider();
      const now = Date.now();
      for (const [id, tx] of pending) if (tx.until < now || pending.size >= MAX_PENDING_LOGINS) pending.delete(id); else break;
      const id = crypto.randomBytes(32).toString('base64url');
      const tx = {
        state: oidc.randomState(),
        nonce: oidc.randomNonce(),
        verifier: oidc.randomPKCECodeVerifier(),
        until: now + LOGIN_MS,
      };
      pending.set(id, tx);
      res.cookie(LOGIN, id, { ...cookieOptions, maxAge: LOGIN_MS });
      res.redirect(oidc.buildAuthorizationUrl(config, {
        redirect_uri: redirectUri,
        scope: 'openid profile email',
        state: tx.state,
        nonce: tx.nonce,
        code_challenge: await oidc.calculatePKCECodeChallenge(tx.verifier),
        code_challenge_method: 'S256',
      }).href);
    },

    // Returns null on success, or the reason the visitor may not come in.
    async finish(req, res) {
      const id = cookies(req)[LOGIN];
      const tx = id && pending.get(id);
      pending.delete(id);
      res.clearCookie(LOGIN, cookieOptions);
      if (!tx || tx.until < Date.now()) return 'stale';

      const config = await provider();
      const tokens = await oidc.authorizationCodeGrant(config, new URL(req.originalUrl, cfg.baseUrl), {
        expectedState: tx.state,
        expectedNonce: tx.nonce,
        pkceCodeVerifier: tx.verifier,
        idTokenExpected: true,
      });
      let claims = tokens.claims();
      if (!Array.isArray(claims.groups)) {
        claims = { ...claims, ...(await oidc.fetchUserInfo(config, tokens.access_token, claims.sub)) };
      }
      const groups = Array.isArray(claims.groups) ? claims.groups : [];
      const admin = groups.includes(cfg.oidc.adminGroup);
      if (!admin && !groups.includes(cfg.oidc.userGroup)) return 'group';

      const username = String(claims.preferred_username || claims.email || claims.sub);
      db.run(
        `INSERT INTO users (sub, username, name, email, last_login) VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(sub) DO UPDATE SET username = excluded.username, name = excluded.name, email = excluded.email, last_login = excluded.last_login`,
        claims.sub, username, String(claims.name || username), claims.email ? String(claims.email) : null, Date.now(),
      );
      if (db.get('SELECT blocked FROM users WHERE sub = ?', claims.sub).blocked) return 'blocked';

      const session = crypto.randomBytes(32).toString('base64url');
      db.run('INSERT INTO sessions VALUES (?, ?, ?, ?)', hash(session), claims.sub, admin ? 1 : 0, Date.now() + SESSION_MS);
      res.cookie(SESSION, session, { ...cookieOptions, maxAge: SESSION_MS });
      return null;
    },

    session(req) {
      const id = cookies(req)[SESSION];
      if (!id) return null;
      const row = db.get(
        `SELECT s.admin, u.sub, u.username, u.name FROM sessions s JOIN users u USING (sub)
         WHERE s.id_hash = ? AND s.expires_at > ? AND u.blocked = 0`, hash(id), Date.now());
      return row ? { ...row, admin: Boolean(row.admin) } : null;
    },

    end(req, res) {
      const id = cookies(req)[SESSION];
      if (id) db.run('DELETE FROM sessions WHERE id_hash = ?', hash(id));
      res.clearCookie(SESSION, cookieOptions);
    },
  };
}
