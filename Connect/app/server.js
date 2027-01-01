import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import express from 'express';
import { loadConfig } from './config.js';
import { openDb } from './db.js';
import { createUnifi, UnifiError } from './unifi.js';
import { createProfiles, UserError } from './profiles.js';
import { createAuth } from './auth.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const SWEEP_MS = 60_000;
const WRITES_PER_MINUTE = 20;

const NOTICES = {
  'signed-out': [200, 'You are signed out', 'Devices you have already set up keep working.', 'Sign in again'],
  group: [403, 'Your account does not have VPN access', 'Ask the person who runs this network to add you, then sign in again.', 'Try again'],
  blocked: [403, 'Your VPN access is switched off', 'Ask the person who runs this network to switch it back on.', 'Try again'],
  stale: [400, 'That sign-in took too long', 'Start again to get a fresh one.', 'Sign in'],
  failed: [502, 'Sign-in did not work', 'The login service could not be reached or refused the request. Try again in a moment.', 'Try again'],
};

// Only static text goes in here; nothing from the request is echoed back.
const notice = ([, title, text, action]) => `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light dark"><title>${title}</title><link rel="icon" href="/icon.svg"><link rel="stylesheet" href="/style.css"></head>
<body><main class="notice"><div class="say"><img src="/icon.svg" alt="Connect" width="40" height="40"><h1>${title}</h1><p>${text}</p>
<a class="button" href="/auth/login">${action}</a></div><div class="scene"><img src="/gateway.svg" alt=""></div></main></body></html>`;

export function createApp({ cfg, db, profiles, auth, log = console }) {
  const app = express();
  app.disable('x-powered-by');
  app.use((req, res, next) => {
    res.set({
      // The page briefly holds a private key, so nothing but our own files may
      // run in it or receive data from it.
      'content-security-policy': "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; font-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
      'x-content-type-options': 'nosniff',
      'referrer-policy': 'no-referrer',
      'cross-origin-opener-policy': 'same-origin',
      'cache-control': 'no-store',
      ...(cfg.secure ? { 'strict-transport-security': 'max-age=31536000' } : {}),
    });
    next();
  });

  const show = (res, which) => res.status(NOTICES[which][0]).type('html').send(notice(NOTICES[which]));

  // Liveness only: a gateway outage shouldn't get the container restarted.
  app.get('/healthz', (req, res) => { res.json({ ok: true }); });

  app.get('/auth/login', async (req, res) => {
    try { await auth.start(req, res); } catch (err) { log.error(`login: ${err.message}`); show(res, 'failed'); }
  });
  app.get('/auth/callback', async (req, res) => {
    let refused;
    try { refused = await auth.finish(req, res); } catch (err) { log.error(`callback: ${err.message}`); refused = 'failed'; }
    if (refused) show(res, refused); else res.redirect('/');
  });
  app.get('/signed-out', (req, res) => { show(res, 'signed-out'); });
  app.get('/', (req, res) => {
    if (!auth.session(req)) { res.redirect('/auth/login'); return; }
    res.sendFile('index.html', { root: path.join(here, 'public'), cacheControl: false });
  });

  const vendor = (url, file) => app.get(url, (req, res) => {
    res.removeHeader('cache-control');
    res.sendFile(file, { root: path.join(here, 'node_modules'), maxAge: '1d' });
  });
  vendor('/vendor/nacl.js', 'tweetnacl/nacl-fast.min.js');
  vendor('/vendor/qrcode.mjs', 'qrcode-generator/dist/qrcode.mjs');
  vendor('/vendor/inter.woff2', '@fontsource-variable/inter/files/inter-latin-wght-normal.woff2');
  vendor('/vendor/inter-ext.woff2', '@fontsource-variable/inter/files/inter-latin-ext-wght-normal.woff2');
  app.use(express.static(path.join(here, 'public'), { index: false, cacheControl: false }));

  // ---- API ---------------------------------------------------------------

  const api = express.Router();
  const writes = new Map();
  api.use((req, res, next) => {
    const user = auth.session(req);
    if (!user) throw new UserError('Sign in again to continue.', 401);
    req.user = user;
    if (req.method !== 'GET') {
      // Cross-site request forgery: browsers always send Origin on writes.
      if (req.headers.origin !== cfg.baseUrl) throw new UserError('That request did not come from this page.', 403);
      const minute = Math.floor(Date.now() / 60_000);
      const seen = writes.get(user.sub);
      const count = seen?.minute === minute ? seen.count + 1 : 1;
      writes.set(user.sub, { minute, count });
      if (count > WRITES_PER_MINUTE) throw new UserError('That is a lot of changes at once. Wait a minute.', 429);
    }
    next();
  });
  api.use(express.json({ limit: '4kb' }));

  const view = (p) => {
    const health = profiles.health();
    return {
      id: p.id, name: p.name, platform: p.platform, ip: p.ip, status: p.status,
      createdAt: p.created_at, expiresAt: p.expires_at,
      // Active here but absent on the gateway: someone removed it by hand.
      missing: p.status === 'active' && health.ok === true && p.created_at < health.checkedAt
        && !health.peers.some((x) => x.publicKey === p.public_key),
    };
  };
  const own = (req) => {
    const p = db.get('SELECT * FROM profiles WHERE id = ? AND sub = ?', req.params.id, req.user.sub);
    if (!p) throw new UserError('That device no longer exists.', 404);
    return p.id;
  };

  api.get('/me', (req, res) => {
    const user = db.get('SELECT * FROM users WHERE sub = ?', req.user.sub);
    const { validityDays, maxDevices } = profiles.settings();
    res.json({
      user: { name: user.name, username: user.username, admin: req.user.admin },
      validityDays,
      maxDevices: user.max_devices ?? maxDevices,
      gatewayOk: profiles.health().ok !== false,
      profiles: db.all("SELECT * FROM profiles WHERE sub = ? AND status IN ('active','expired') ORDER BY created_at", req.user.sub).map(view),
    });
  });
  api.post('/logout', (req, res) => { auth.end(req, res); res.json({}); });
  api.post('/profiles', async (req, res) => {
    const { profile, tunnel } = await profiles.create(req.user.sub, req.body ?? {});
    res.status(201).json({ profile: view(profile), tunnel });
  });
  api.post('/profiles/:id/replace', async (req, res) => {
    const { profile, tunnel, removed } = await profiles.replace(own(req), req.body ?? {}, req.user.username);
    res.json({ profile: view(profile), tunnel, removed });
  });
  api.post('/profiles/:id/renew', async (req, res) => {
    res.json({ profile: view(await profiles.renew(own(req), req.user.username)) });
  });
  api.post('/profiles/:id/revoke', async (req, res) => {
    res.json({ removed: await profiles.revoke(own(req), req.user.username) });
  });

  const admin = express.Router();
  admin.use((req, res, next) => {
    if (!req.user.admin) throw new UserError('Only administrators can do that.', 403);
    next();
  });
  admin.get('/', (req, res) => {
    const { peers, ...gateway } = profiles.health();
    const known = new Set(db.all("SELECT public_key FROM profiles WHERE status IN ('active','pending') OR removed = 0").map((r) => r.public_key));
    res.json({
      gateway,
      settings: profiles.settings(),
      profiles: db.all("SELECT p.*, u.username, u.name AS person FROM profiles p JOIN users u USING (sub) WHERE p.status IN ('active','expired') ORDER BY p.expires_at")
        .map((p) => ({ ...view(p), username: p.username, person: p.person })),
      removing: db.all("SELECT p.name, u.username FROM profiles p JOIN users u USING (sub) WHERE p.status NOT IN ('active','pending') AND p.removed = 0"),
      users: db.all(`SELECT u.sub, u.username, u.name, u.email, u.blocked, u.max_devices AS maxDevices, u.last_login AS lastLogin,
        (SELECT COUNT(*) FROM profiles p WHERE p.sub = u.sub AND p.status = 'active') AS devices FROM users u ORDER BY u.name COLLATE NOCASE`)
        .map((u) => ({ ...u, blocked: Boolean(u.blocked), self: u.sub === req.user.sub })),
      others: peers.filter((p) => !known.has(p.publicKey)).map((p) => ({ name: p.name, ip: p.ip })),
      activity: db.all('SELECT at, actor, action, target FROM audit ORDER BY id DESC LIMIT 200'),
    });
  });
  admin.post('/refresh', async (req, res) => {
    try { await profiles.sweep(); } catch { /* reported through the gateway status */ }
    res.json({});
  });
  admin.post('/profiles/:id/renew', async (req, res) => {
    res.json({ profile: view(await profiles.renew(req.params.id, req.user.username, { admin: true })) });
  });
  admin.post('/profiles/:id/revoke', async (req, res) => {
    res.json({ removed: await profiles.revoke(req.params.id, req.user.username) });
  });
  admin.post('/users/:sub/block', async (req, res) => {
    if (req.params.sub === req.user.sub) throw new UserError('You cannot switch off your own access.');
    res.json({ removed: await profiles.block(req.params.sub, req.user.username) });
  });
  admin.post('/users/:sub/unblock', (req, res) => { profiles.unblock(req.params.sub, req.user.username); res.json({}); });

  const whole = (value, min, max, label) => {
    if (!Number.isInteger(value) || value < min || value > max) throw new UserError(`${label} must be a whole number from ${min} to ${max}.`);
    return value;
  };
  admin.post('/users/:sub/limit', (req, res) => {
    const user = db.get('SELECT username FROM users WHERE sub = ?', req.params.sub);
    if (!user) throw new UserError('That person no longer exists.', 404);
    const raw = req.body?.maxDevices;
    const limit = raw === null ? null : whole(raw, 0, 50, 'The device limit');
    db.run('UPDATE users SET max_devices = ? WHERE sub = ?', limit, req.params.sub);
    db.audit(req.user.username, limit === null ? 'reset the device limit of' : `set a limit of ${limit} devices for`, user.username);
    res.json({});
  });
  admin.post('/settings', (req, res) => {
    const days = whole(req.body?.validityDays, 1, 730, 'Days until expiry');
    const devices = whole(req.body?.maxDevices, 0, 50, 'The device limit');
    db.setSetting('validity_days', days);
    db.setSetting('max_devices', devices);
    db.audit(req.user.username, 'changed the settings to', `${days} days, ${devices} devices`);
    res.json({});
  });
  api.use('/admin', admin);
  api.use(() => { throw new UserError('Not found.', 404); });
  app.use('/api', api);

  app.use((req, res) => { res.status(404).type('text').send('Not found'); });
  app.use((err, req, res, next) => {
    if (res.headersSent) { next(err); return; }
    if (err instanceof UserError) { res.status(err.status).json({ error: err.message }); return; }
    if (err.status >= 400 && err.status < 500) { res.status(err.status).json({ error: 'That request was not understood.' }); return; }
    log.error(`${req.method} ${req.path}: ${err instanceof UnifiError ? err.message : err.stack}`);
    res.status(503).json({ error: 'The router did not confirm that. Try again in a minute.' });
  });
  return app;
}

export function start(cfg) {
  const db = openDb(cfg.dbPath);
  const unifi = createUnifi(cfg.unifi);
  const profiles = createProfiles({ db, unifi, vpn: cfg.vpn });
  const auth = createAuth({ cfg, db });
  const server = createApp({ cfg, db, profiles, auth }).listen(cfg.port, () => console.log(`Connect is listening on :${cfg.port}`));

  let last;
  const sweep = () => profiles.sweep().then(() => 'ok', (err) => err.message).then((state) => {
    if (state !== last) console.log(state === 'ok' ? 'Gateway: connected' : `Gateway: ${state}`);
    last = state;
  });
  sweep();
  const timer = setInterval(sweep, SWEEP_MS);
  const stop = () => { clearInterval(timer); server.close(() => { db.close(); process.exit(0); }); server.closeIdleConnections(); };
  process.on('SIGTERM', stop);
  process.on('SIGINT', stop);
  return { server, db, profiles };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try { start(loadConfig()); } catch (err) { console.error(`FATAL: ${err.message}`); process.exit(1); }
}
