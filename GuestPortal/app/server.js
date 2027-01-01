// Two web servers in one process, on purpose:
//   guest   on a local socket; door.js is the only way to it
//   admin   on a port, behind Traefik and Authentik; guests have no route to it
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import express from 'express';
import { loadConfig } from './config.js';
import { openDb } from './db.js';
import { createUnifi, UnifiError } from './unifi.js';
import { createPasses, GuestError, UserError } from './passes.js';
import { createContent } from './content.js';
import { createAuth } from './auth.js';
import { createCache } from './cache.js';
import { createTransit } from './transit.js';
import { createLamp, LampError, readChange } from './lamp.js';
import { createWeather } from './weather.js';
import { LANGS, T, pickLang } from './i18n.js';
import { createCertificate, createTlsServer } from './tls.js';
import { busBlock, lampBlock, page, tripBlock, tripNote } from './pages.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const SWEEP_MS = 60_000;
const REQUESTS_PER_MINUTE = 60; // per guest, for everything that asks another service
const QUICK_MS = 3_000;         // the page itself never waits longer than this

const CSP = "default-src 'none'; style-src 'self'; script-src 'self'; font-src 'self'; img-src 'self' data:; connect-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'";
const swissDate = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Zurich' });
const orNull = (promise) => Promise.race([promise.catch(() => null), new Promise((r) => { setTimeout(r, QUICK_MS, null).unref(); })]);

function base({ secure }) {
  const app = express();
  app.disable('x-powered-by');
  app.set('query parser', 'simple');
  app.use((req, res, next) => {
    res.set({
      'content-security-policy': CSP, 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer', 'cache-control': 'no-store',
      ...(secure ? { 'strict-transport-security': 'max-age=31536000' } : {}),
    });
    next();
  });
  return app;
}

function fonts(app) {
  for (const [url, file] of Object.entries({
    'display.woff2': 'bricolage-grotesque/files/bricolage-grotesque-latin-wght-normal.woff2',
    'text.woff2': 'hanken-grotesk/files/hanken-grotesk-latin-wght-normal.woff2',
    'text-ext.woff2': 'hanken-grotesk/files/hanken-grotesk-latin-ext-wght-normal.woff2',
  })) {
    app.get(`/fonts/${url}`, (req, res) => {
      res.removeHeader('cache-control');
      res.sendFile(file, { root: path.join(here, 'node_modules/@fontsource-variable'), maxAge: '7d' });
    });
  }
}

// The guide itself. `stateOf` decides what the visitor may see; the admin page
// reuses all of this for its preview.
function guide({ cfg, content, weather, transit, lamp, stateOf, preview = false, log }) {
  const router = express.Router();
  const seen = new Map();
  const text = (v, max) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
  const langOf = (req) => pickLang(req.headers['accept-language'], /(?:^|;\s*)lang=([a-z]{2})\b/.exec(req.headers.cookie || '')?.[1]);

  router.get('/', async (req, res) => {
    const wanted = text(req.query.lang, 2);
    if (Object.hasOwn(LANGS, wanted)) {
      res.cookie('lang', wanted, { maxAge: 180 * 86_400_000, sameSite: 'lax', path: '/' });
      res.redirect(preview && req.query.state === 'code' ? './?state=code' : './');
      return;
    }
    const lang = langOf(req);
    const error = text(req.query.error, 20);
    const state = await stateOf(req);
    const inside = state === 'online' || state === 'away';
    const settings = content.settings();
    // The lamp is for guests only, not for everyone who can open the guide.
    const showLamp = state === 'online' && Boolean(lamp?.available());
    const [sky, board, light] = await Promise.all([orNull(weather()), inside ? orNull(transit.departures(settings.homeStop, settings.hub)) : null, showLamp ? orNull(lamp.state()) : null]);
    res.type('html').send(page({
      lang, state, settings, weather: sky, board, showLamp, light, preview,
      error: Object.hasOwn(T.en.errors, error) ? error : null,
      places: inside ? content.places() : [], guestUrl: cfg.guestUrl, today: swissDate.format(new Date()),
    }));
  });

  router.use('/api', async (req, res, next) => {
    const state = await stateOf(req);
    if (state !== 'online' && state !== 'away') { res.status(403).end(); return; }
    const minute = Math.floor(Date.now() / 60_000);
    const who = req.ip;
    const count = seen.get(who)?.minute === minute ? seen.get(who).count + 1 : 1;
    seen.set(who, { minute, count });
    if (seen.size > 2000) seen.clear();
    if (count > REQUESTS_PER_MINUTE) { res.status(429).end(); return; }
    req.guestState = state;
    next();
  });
  router.use('/api/lamp', (req, res, next) => {
    if (req.guestState !== 'online' || !lamp?.available()) { res.status(404).end(); return; }
    next();
  });
  router.get('/api/lamp', async (req, res) => {
    const light = await orNull(lamp.state().catch((err) => { log.error(`lamp: ${err.message}`); return null; }));
    res.type('html').send(String(lampBlock(light, { lang: langOf(req) })));
  });
  // Guests are known by their address alone, so any website they have open could
  // post here in their name. Browsers say which site a request comes from. Our own
  // names only, because a website can also point its name at this address.
  const names = [cfg.guestUrl, cfg.baseUrl].map((url) => new URL(url).host);
  const ownPage = (req) => {
    const { origin, host } = req.headers;
    if (!URL.canParse(origin ?? '')) return false;
    const from = new URL(origin);
    return from.host === host && (names.includes(host) || net.isIP(from.hostname) !== 0);
  };
  router.post('/api/lamp', (req, res, next) => { if (ownPage(req) && req.is('application/json')) next(); else res.status(403).end(); },
    express.json({ limit: '1kb' }), async (req, res) => {
      const wanted = readChange(req.body);
      if (!wanted) { res.status(400).end(); return; }
      try { await lamp.change(wanted); res.status(204).end(); } catch (err) { log.error(`lamp: ${err.message}`); res.status(502).end(); }
    });
  router.get('/api/buses', async (req, res) => {
    const settings = content.settings();
    res.type('html').send(String(busBlock(await orNull(transit.departures(settings.homeStop, settings.hub)), { lang: langOf(req), settings })));
  });
  router.get('/api/stops', async (req, res) => {
    const q = text(req.query.q, 80);
    res.json(q.length < 2 ? [] : await transit.stops(q).catch(() => []));
  });
  router.get('/api/trip', async (req, res) => {
    const lang = langOf(req);
    const L = T[lang];
    const say = (status, message) => { res.status(status).type('html').send(String(tripNote(message))); };
    const settings = content.settings();
    const q = text(req.query.stop, 80);
    const date = text(req.query.date, 10);
    const clock = text(req.query.time, 5);
    const today = swissDate.format(new Date());
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || Number.isNaN(Date.parse(date)) || date < today || !/^([01]\d|2[0-3]):[0-5]\d$/.test(clock)) { say(400, L.badDate); return; }
    try {
      const known = settings.destinations.find((d) => d.name === q);
      const stop = known ?? (q.length > 1 ? (await transit.stops(q))[0] : null);
      if (!stop) { say(404, L.noStop(q)); return; }
      if (stop.id === settings.homeStop.id) { say(400, L.sameStop); return; }
      const ends = req.query.way === 'home' ? { from: stop, to: settings.homeStop } : { from: settings.homeStop, to: stop };
      const trips = await transit.trips({ ...ends, date, clock });
      if (!trips.length) { say(404, L.noTrip); return; }
      res.type('html').send(String(tripBlock({ trips, half: req.query.half === 'on', back: req.query.back === 'on', date, today, lang, settings })));
    } catch (err) {
      log.error(`trip: ${err.message}`);
      say(502, L.tripDown);
    }
  });
  router.use(express.static(path.join(here, 'public'), { index: false, cacheControl: false }));
  return router;
}

export function createGuestApp({ cfg, passes, content, weather, transit, lamp, certificate, log = console }) {
  const app = base({ secure: false });
  // On the socket, every request comes from door.js and its word is good. On a
  // port, a visitor could write that header themselves, so it is ignored.
  const viaDoor = typeof cfg.guestListen === 'string';
  app.use((req, res, next) => {
    // Over HTTPS the door can't touch the headers, so it names the visitor
    // outside them; see tls.js.
    const ip = req.socket.guestIp ?? (viaDoor ? req.headers['x-forwarded-for'] : req.socket.remoteAddress);
    Object.defineProperty(req, 'ip', { value: (ip || '').replace(/^::ffff:/, '') });
    next();
  });
  // Only for those who came by name. UniFi sends new guests to the bare address,
  // and signing in there has to work whatever state the certificate is in.
  const name = new URL(cfg.guestUrl).host;
  app.use((req, res, next) => {
    if (req.socket.guestIp || req.method !== 'GET' || req.headers.host !== name || !certificate?.ready()) { next(); return; }
    res.redirect(`https://${name}${req.path.startsWith('//') ? '/' : req.url}`);
  });
  // If the router is down, show the sign-in page rather than an error.
  const stateOf = (req) => passes.state(req.ip).catch((err) => { log.error(`guest state: ${err.message}`); return 'code'; });

  // Where UniFi sends a device that isn't let in yet. Its parameters name a
  // device, and anyone could make those up, so they are ignored.
  app.get('/guest/s/:site', (req, res) => { res.redirect('/'); });

  app.post('/connect', express.urlencoded({ extended: false, limit: '1kb' }), async (req, res) => {
    const { ip } = req;
    try {
      await passes.connect(ip, req.body?.code);
      log.log(`guest ${ip}: let in`);
      res.redirect(303, './');
    } catch (err) {
      const code = err instanceof GuestError ? err.code : 'gateway';
      log.error(`guest ${ip}: ${err instanceof GuestError ? `not let in (${code})` : err.message}`);
      res.redirect(303, `./?error=${code}`);
    }
  });
  fonts(app);
  app.use(guide({ cfg, content, weather, transit, lamp, stateOf, log }));
  // Anything else a device asks for while it is held here.
  app.use((req, res) => { if (req.method === 'GET' && req.accepts('html')) res.redirect('/'); else res.status(404).end(); });
  app.use((err, req, res, next) => {
    if (res.headersSent) { next(err); return; }
    if (!(err.status < 500)) log.error(`${req.method} ${req.path}: ${err.stack}`);
    res.status(err.status < 500 ? err.status : 500).type('text').send('Something went wrong. Go back and try again.');
  });
  return app;
}

const NOTICES = {
  'signed-out': [200, 'You’re signed out', 'Guests stay connected.', 'Sign in again'],
  group: [403, 'You can’t manage guests', 'Your account isn’t in the group for it. Add it in Authentik, then sign in again.', 'Try again'],
  stale: [400, 'That sign-in took too long', 'Start again to get a fresh one.', 'Sign in'],
  failed: [502, 'Sign-in didn’t work', 'Authentik couldn’t be reached or refused the request. Try again in a moment.', 'Try again'],
};
const notice = ([, title, text, action]) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light dark"><title>${title}</title><link rel="icon" href="/icon.svg"><link rel="stylesheet" href="/admin.css"></head>
<body><main class="alone"><img src="/icon.svg" alt="" width="56" height="56"><h1>${title}</h1><p>${text}</p><p><a class="button" href="/auth/login">${action}</a></p></main></body></html>`;

export function createAdminApp({ cfg, passes, content, weather, transit, lamp, auth, db, certificate, log = console }) {
  const app = base(cfg);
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
    res.sendFile('index.html', { root: path.join(here, 'admin'), cacheControl: false });
  });
  fonts(app);
  app.get('/icon.svg', (req, res) => { res.sendFile('icon.svg', { root: path.join(here, 'public'), cacheControl: false }); });
  app.use(express.static(path.join(here, 'admin'), { index: false, cacheControl: false }));

  // The guest page as guests see it. Its links are relative, hence the slash.
  app.use('/preview', (req, res, next) => {
    if (!auth.session(req)) { res.redirect('/auth/login'); return; }
    if (req.originalUrl === '/preview') { res.redirect('/preview/'); return; }
    next();
  });
  fonts({ get: (url, handler) => app.get(`/preview${url}`, handler) });
  app.use('/preview', guide({ cfg, content, weather, transit, lamp, preview: true, log, stateOf: async (req) => (req.query.state === 'code' ? 'code' : 'online') }));

  const api = express.Router();
  api.use((req, res, next) => {
    const user = auth.session(req);
    if (!user) throw new UserError('Sign in again to continue.', 401);
    req.user = user.username;
    // Cross-site request forgery: browsers always send Origin on writes.
    if (req.method !== 'GET' && req.headers.origin !== cfg.baseUrl) throw new UserError('That request did not come from this page.', 403);
    next();
  });
  api.use(express.json({ limit: '64kb' }));

  api.get('/', (req, res) => {
    const { ok, checkedAt, error } = passes.health();
    res.json({
      user: req.user, guestUrl: cfg.guestUrl, today: swissDate.format(new Date()),
      gateway: { ok, checkedAt, error, waiting: passes.waiting() },
      https: certificate && { ok: certificate.ready(), until: certificate.until() },
      ...passes.list(), settings: content.settings(), places: content.places(),
      activity: db.all('SELECT at, actor, action FROM audit ORDER BY id DESC LIMIT 100'),
    });
  });
  api.get('/stops', async (req, res) => {
    const q = String(req.query.q ?? '').trim().slice(0, 80);
    if (q.length < 2) { res.json([]); return; }
    try { res.json(await transit.stops(q)); } catch { throw new UserError('The timetable isn’t answering. Try again in a minute.', 502); }
  });
  api.get('/lamps', async (req, res) => {
    if (!lamp) { res.json({ connected: false }); return; }
    try { res.json({ connected: true, ...await lamp.choices() }); } catch (err) {
      if (!(err instanceof LampError)) throw err;
      throw new UserError(err.message, 502);
    }
  });
  api.post('/logout', (req, res) => { auth.end(req, res); res.json({}); });
  api.post('/passes', (req, res) => { res.status(201).json(passes.create(req.body, req.user)); });
  api.post('/passes/:id', async (req, res) => { res.json({ done: await passes.update(req.params.id, req.body, req.user) }); });
  api.post('/passes/:id/end', async (req, res) => { res.json({ done: await passes.end(req.params.id, req.user) }); });
  api.post('/devices/remove', async (req, res) => { res.json({ done: await passes.removeDevice(String(req.body?.mac), req.user) }); });
  api.post('/settings/:form', (req, res) => { content.save(req.params.form, req.body, req.user); res.json({}); });
  api.post('/places', (req, res) => { content.savePlace(null, req.body, req.user); res.status(201).json({}); });
  api.post('/places/:id', (req, res) => { content.savePlace(req.params.id, req.body, req.user); res.json({}); });
  api.post('/places/:id/move', (req, res) => { content.movePlace(req.params.id, Number(req.body?.step)); res.json({}); });
  api.post('/places/:id/remove', (req, res) => { content.removePlace(req.params.id, req.user); res.json({}); });
  api.use(() => { throw new UserError('Not found.', 404); });
  app.use('/api', api);

  app.use((req, res) => { res.status(404).type('text').send('Not found'); });
  app.use((err, req, res, next) => {
    if (res.headersSent) { next(err); return; }
    if (err instanceof UserError) { res.status(err.status).json({ error: err.message }); return; }
    if (err.status >= 400 && err.status < 500 && !(err instanceof UnifiError)) { res.status(err.status).json({ error: 'That request was not understood.' }); return; }
    log.error(`${req.method} ${req.path}: ${err.stack}`);
    res.status(500).json({ error: 'Something went wrong. The log of the container has the details.' });
  });
  return app;
}

export function build(cfg, { fetch, log } = {}) {
  const db = openDb(cfg.dbPath);
  const unifi = createUnifi(cfg.unifi);
  const content = createContent({ db, cfg });
  const passes = createPasses({ db, unifi, cfg, access: content.settings, log });
  const cached = createCache();
  const transit = createTransit({ cached, fetch });
  const weather = createWeather({ cached, place: cfg.weather, fetch });
  const lamp = cfg.homeAssistant && createLamp({ cfg: cfg.homeAssistant, settings: content.settings, fetch, log });
  const certificate = cfg.guestTls && createCertificate(cfg.guestTls, log);
  const parts = { cfg, db, unifi, content, passes, transit, weather, lamp, certificate, auth: createAuth({ cfg, db }), log };
  return { ...parts, guestApp: createGuestApp(parts), adminApp: createAdminApp(parts) };
}

export function start(cfg, options) {
  const parts = build(cfg, options);
  const { passes, db, certificate } = parts;
  // A crash leaves the old socket files behind, and they would be in the way.
  for (const file of [cfg.guestListen, cfg.guestTls?.listen]) if (typeof file === 'string') fs.rmSync(file, { force: true });
  const guest = parts.guestApp.listen(cfg.guestListen, () => console.log(`Guest page on ${cfg.guestListen}`));
  const secure = certificate && createTlsServer(parts.guestApp, certificate).listen(cfg.guestTls.listen, () => console.log(`Guest page, encrypted, on ${cfg.guestTls.listen}`));
  const admin = parts.adminApp.listen(cfg.adminPort, () => console.log(`Admin page on :${cfg.adminPort}`));
  let last;
  const sweep = () => passes.sweep().then(() => 'connected', (err) => err.message).then((state) => {
    if (state !== last) console.log(`Gateway: ${state}`);
    last = state;
  });
  sweep();
  parts.weather().catch(() => {});
  const timer = setInterval(() => { sweep(); certificate?.reload(); }, SWEEP_MS);
  const stop = (done) => {
    clearInterval(timer);
    const servers = [guest, admin, secure].filter(Boolean);
    let open = servers.length;
    for (const s of servers) { s.close(() => { if (--open === 0) { db.close(); done?.(); } }); s.closeIdleConnections(); }
  };
  return { ...parts, guest, secure, admin, stop };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const { stop } = start(loadConfig());
    for (const signal of ['SIGTERM', 'SIGINT']) process.once(signal, () => stop(() => process.exit(0)));
  } catch (err) { console.error(`FATAL: ${err.message}`); process.exit(1); }
}
