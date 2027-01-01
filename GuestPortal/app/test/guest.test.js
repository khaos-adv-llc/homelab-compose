import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import https from 'node:https';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { loadConfig, subnet } from '../config.js';
import { start } from '../server.js';
import { createPasses, endOfDay } from '../passes.js';
import { advise, sbbLink } from '../transit.js';
import { bestDay } from '../weather.js';
import { html, openState } from '../pages.js';
import { LANGS, T, pickLang } from '../i18n.js';
import { createDoor, createTlsDoor } from '../door.js';
import { mockHome, mockOidc, mockUnifi } from './mocks.js';

const DAY = 86_400_000;
const PHONE = '02:00:00:00:00:01';
const quiet = { log() {}, error() {} };
const lastDay = new Date(Date.now() + 3 * DAY).toISOString().slice(0, 10);

// The public services, without the internet.
function services(asked = []) {
  const stop = (id, name) => ({ id, name });
  const at = (clock) => `2030-01-07T${clock}:00+0100`;
  const ride = { category: 'IR', number: '16', operator: 'SBB', passList: [{ station: stop('8502113', 'Aarau') }, { station: stop('8507000', 'Bern') }] };
  const answers = {
    forecast: { current: { temperature_2m: 4.4, weather_code: 3 }, daily: { time: Array.from({ length: 7 }, (_, i) => `2030-01-0${i + 1}`), weather_code: [61, 3, 3, 0, 3, 3, 3], temperature_2m_max: Array(7).fill(6), temperature_2m_min: Array(7).fill(1), precipitation_probability_max: [90, 40, 40, 0, 40, 40, 40] } },
    stationboard: { stationboard: [] },
    locations: { stations: [stop('8507000', 'Bern'), stop(null, 'Nowhere')] },
    connections: { connections: [{ from: { station: stop('8502996', 'Aarau, Bahnhof'), departure: at('09:00') }, to: { station: stop('8507000', 'Bern'), arrival: at('10:00') }, transfers: 0,
      sections: [{ journey: ride, departure: { station: stop('8502113', 'Aarau'), departure: at('09:00'), platform: '4' } }] }] },
    fare: { fares: { '2nd': { full: 40, halfFare: 20 } } },
  };
  return async (url, init) => {
    if (new URL(url).hostname === '127.0.0.1') return fetch(url, init);
    const name = new URL(url).pathname.split('/').pop();
    asked.push(name);
    return new Response(JSON.stringify(answers[name]), { headers: { 'content-type': 'application/json' } });
  };
}

async function rig(t, env = {}) {
  const gw = await mockUnifi();
  const oidc = await mockOidc();
  oidc.user = { sub: 'a', preferred_username: 'alex', groups: ['guest-admins'] };
  const asked = [];
  const cfg = loadConfig({
    GUEST_LISTEN: '0', ADMIN_PORT: '0', DB_PATH: ':memory:', ADMIN_BASE_URL: 'http://admin.test', GUEST_URL: 'http://wifi.test', GUEST_SUBNET: '127.0.0.0/8',
    OIDC_ISSUER: oidc.issuer, OIDC_CLIENT_ID: 'guests', OIDC_CLIENT_SECRET: 's', OIDC_ADMIN_GROUP: 'guest-admins', UNIFI_URL: gw.url, UNIFI_API_KEY: 'test-key', GUEST_HOME_STOP: '8502996 Aarau, Bahnhof', ...env,
  });
  const app = start(cfg, { fetch: services(asked), log: quiet });
  const up = (s) => (s.listening ? null : new Promise((r) => { s.once('listening', r); }));
  await Promise.all([up(app.guest), up(app.admin)]);
  const guestUrl = `http://127.0.0.1:${app.guest.address().port}`;
  const adminUrl = `http://127.0.0.1:${app.admin.address().port}`;
  t.after(() => { app.stop(); gw.close(); oidc.close(); });
  const pass = (extra) => app.passes.create({ name: 'Anna', lastDay, maxDevices: 2, ...extra }, 'test');
  const go = (path, init) => fetch(guestUrl + path, { redirect: 'manual', ...init });
  const connect = async (code) => (await go('/connect', { method: 'POST', body: new URLSearchParams({ code }) })).headers.get('location');
  async function signIn() {
    const jar = new Map();
    const hop = async (url) => {
      const res = await fetch(url, { redirect: 'manual', headers: { cookie: [...jar].map((c) => c.join('=')).join('; ') } });
      for (const c of res.headers.getSetCookie()) { const [k, v] = c.split(';')[0].split('='); jar.set(k, v); }
      return res;
    };
    const login = await hop(`${adminUrl}/auth/login`);
    const back = await fetch(login.headers.get('location'), { redirect: 'manual' });
    const res = await hop(back.headers.get('location').replace('http://admin.test', adminUrl));
    const cookie = [...jar].map((c) => c.join('=')).join('; ');
    const call = (path, body, origin = 'http://admin.test') => fetch(`${adminUrl}/api${path}`, {
      headers: { cookie, ...(body ? { 'content-type': 'application/json', ...(origin ? { origin } : {}) } : {}) }, ...(body ? { method: 'POST', body: JSON.stringify(body) } : {}),
    });
    return { res, call };
  }
  return { gw, oidc, asked, app, db: app.db, passes: app.passes, pass, go, connect, signIn, adminUrl };
}

// ---- Getting in ------------------------------------------------------------

test('a guest with a code gets online until the end of their last day', async (t) => {
  const { gw, go, connect, pass } = await rig(t);
  gw.join('127.0.0.1', PHONE);
  const redirect = await go('/guest/s/default/?id=02:00:00:00:00:99&url=http://example.com');
  assert.equal(redirect.headers.get('location'), '/');
  assert.match(await (await go('/')).text(), /name="code"/);
  assert.equal(await connect(pass().code.toLowerCase().replace('-', ' ')), './');
  const call = gw.calls.at(-1);
  assert.deepEqual([call.cmd, call.mac], ['authorize-guest', PHONE]);
  const minutes = (endOfDay(lastDay) - Date.now()) / 60_000;
  assert.ok(call.minutes >= minutes && call.minutes <= minutes + 2);
  assert.match(await (await go('/')).text(), /id="trip-form"/);
});

test('the device is the one that asked, whatever the redirect claimed', async (t) => {
  const { gw, connect, pass, go } = await rig(t);
  gw.join('127.0.0.1', PHONE);
  gw.join('127.0.0.9', '02:00:00:00:00:99');
  await go('/guest/s/default/?id=02:00:00:00:00:99');
  await connect(pass().code);
  assert.deepEqual(gw.calls.map((c) => c.mac), [PHONE]);
});

test('no code, no internet, and guessing is cut off', async (t) => {
  const { gw, connect, pass } = await rig(t);
  gw.join('127.0.0.1', PHONE);
  assert.equal(await connect(''), './?error=empty');
  for (let i = 0; i < 10; i++) assert.equal(await connect('BBBBCCCC'), './?error=wrong');
  assert.equal(await connect(pass().code), './?error=slow');
  assert.equal(gw.calls.length, 0);
});

test('a pass stops at its device limit, but not for a device it already has', async (t) => {
  const { gw, passes, pass } = await rig(t);
  for (const i of [1, 2, 3]) gw.join(`127.0.0.${i}`, `02:00:00:00:00:0${i}`);
  const { code } = pass();
  const results = await Promise.allSettled([1, 2, 3].map((i) => passes.connect(`127.0.0.${i}`, code)));
  assert.deepEqual(results.map((r) => r.reason?.code ?? 'in').sort(), ['full', 'in', 'in']);
  const inside = results.findIndex((r) => r.status === 'fulfilled') + 1;
  await passes.connect(`127.0.0.${inside}`, code);
});

test('a phone the gateway lists without an address yet is waited for', async (t) => {
  const { gw, connect, pass, passes } = await rig(t);
  await passes.sweep();
  gw.join('127.0.0.1', PHONE);
  gw.lag = 1;
  assert.equal(await connect(pass().code), './');
});

test('a returning device needs no code while its pass is valid', async (t) => {
  const { gw, app, connect, pass, db } = await rig(t);
  const phone = gw.join('127.0.0.1', PHONE);
  await connect(pass().code);
  phone.authorized = false; // the gateway forgot it, two minutes later
  const later = createPasses({ db, unifi: app.unifi, cfg: { guestSubnet: '127.0.0.0/8' }, access: () => ({}), log: quiet, now: () => Date.now() + 120_000 });
  assert.equal(await later.state('127.0.0.1'), 'known');
  await later.connect('127.0.0.1', '');
  assert.equal(phone.authorized, true);
});

// ---- Getting out -----------------------------------------------------------

test('ending a pass disconnects its devices, and the code stops working', async (t) => {
  const { gw, connect, pass, passes } = await rig(t);
  const phone = gw.join('127.0.0.1', PHONE);
  const { id, code } = pass();
  await connect(code);
  assert.equal(await passes.end(id, 'test'), true);
  assert.equal(phone.authorized, false);
  assert.ok(gw.calls.some((c) => c.cmd === 'kick-sta' && c.mac === PHONE));
  assert.equal(await connect(code), './?error=ended');
});

test('ending a pass while the router is down is finished later', async (t) => {
  const { gw, connect, pass, passes } = await rig(t);
  const phone = gw.join('127.0.0.1', PHONE);
  const { id, code } = pass();
  await connect(code);
  gw.mode = 'down';
  assert.equal(await passes.end(id, 'test'), false);
  assert.equal(passes.waiting(), 1);
  gw.mode = 'garbage';
  await assert.rejects(passes.sweep());
  assert.equal(passes.waiting(), 1);
  gw.mode = 'ok';
  await passes.sweep();
  assert.equal(phone.authorized, false);
  assert.equal(passes.waiting(), 0);
});

test('a device that has left is cleared even though the router no longer knows it', async (t) => {
  const { gw, connect, pass, passes } = await rig(t);
  gw.join('127.0.0.1', PHONE);
  const { id, code } = pass();
  await connect(code);
  gw.clients.length = 0;
  assert.equal(await passes.end(id, 'test'), true);
  assert.equal(passes.waiting(), 0);
});

test('devices authorised in UniFi are listed and left alone', async (t) => {
  const { gw, passes } = await rig(t);
  const tv = gw.join('127.0.0.5', '02:00:00:00:00:05', { authorized: true, hostname: 'TV' });
  gw.join('127.0.0.6', '02:00:00:00:00:06', { is_guest: false, authorized: true });
  await passes.sweep();
  assert.deepEqual(passes.list().others, [{ name: 'TV', mac: tv.mac }]);
  assert.equal(gw.calls.length, 0);
});

test('a longer pass reaches devices that are already online', async (t) => {
  const { gw, connect, pass, passes } = await rig(t);
  gw.join('127.0.0.1', PHONE);
  const { id, code } = pass();
  await connect(code);
  const before = gw.calls.at(-1).minutes;
  const later = new Date(Date.now() + 5 * DAY).toISOString().slice(0, 10);
  assert.equal(await passes.update(id, { name: 'Anna', lastDay: later, maxDevices: 2 }, 'test'), true);
  assert.ok(gw.calls.at(-1).minutes > before + 2000);
});

// ---- What a stranger can see -----------------------------------------------

test('house details and the bus stop stay hidden until someone is in', async (t) => {
  const { gw, go, connect, pass, app, asked } = await rig(t, { GUEST_HOME_STOP: '8500001 Secret Stop' });
  gw.join('127.0.0.1', PHONE);
  const s = app.content.settings();
  app.content.save('page', { ...s, hostPhone: '+41 00 000 00 00', house: { en: 'Key under the mat' }, notice: { en: 'Hello you' } }, 'test');
  const outside = await (await go('/')).text();
  for (const secret of ['Secret Stop', '+41 00', 'under the mat', 'Hello you']) assert.ok(!outside.includes(secret), secret);
  assert.equal((await go('/api/trip?stop=Bern&date=2030-01-07&time=09:00')).status, 403);
  assert.equal((await go('/api/buses')).status, 403);
  assert.ok(!asked.includes('connections') && !asked.includes('stationboard'));
  await connect(pass().code);
  const inside = await (await go('/')).text();
  for (const secret of ['Secret Stop', '+41 00', 'under the mat', 'Hello you']) assert.ok(inside.includes(secret), secret);
});

test('with the router down, guests see the sign-in page and a clear message', async (t) => {
  const { gw, go, connect, pass } = await rig(t);
  gw.mode = 'down';
  assert.match(await (await go('/')).text(), /name="code"/);
  const where = await connect(pass().code);
  assert.equal(where, './?error=gateway');
  assert.ok((await (await go(where.slice(1))).text()).includes(T.en.errors.gateway));
});

test('someone at home sees the guide without a code', async (t) => {
  const { go } = await rig(t, { GUEST_SUBNET: '10.0.0.0/24' });
  const text = await (await go('/')).text();
  assert.match(text, /id="trip-form"/);
});

// ---- HTTPS -----------------------------------------------------------------

function newPair(dir) {
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '30', '-subj', '/CN=wifi.test', '-keyout', path.join(dir, 'key'), '-out', path.join(dir, 'crt')], { stdio: 'ignore' });
}

// The real arrangement: both doors, both sockets, and a certificate.
async function secureRig(t, { pair = true } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tls-'));
  if (pair) newPair(dir);
  const at = (name) => path.join(dir, name);
  const r = await rig(t, { GUEST_LISTEN: at('guest.sock'), GUEST_URL: 'https://wifi.test', GUEST_TLS_CERT: at('crt'), GUEST_TLS_KEY: at('key'), GUEST_TLS_LISTEN: at('tls.sock') });
  const doors = [createDoor(at('guest.sock')), createTlsDoor(at('tls.sock'))];
  const [httpPort, tlsPort] = await Promise.all(doors.map((d) => new Promise((ok) => { d.listen(0, '127.0.0.1', () => ok(d.address().port)); })));
  t.after(() => { for (const d of doors) d.close(); doors[0].closeAllConnections(); fs.rmSync(dir, { recursive: true, force: true }); });
  const ask = (port, lib) => (url, { method = 'GET', headers = {}, body } = {}) => new Promise((ok, fail) => {
    const req = lib.request({ host: '127.0.0.1', port, path: url, method, headers: { host: 'wifi.test', ...headers }, rejectUnauthorized: false, agent: false }, async (res) => {
      let text = '';
      for await (const chunk of res) text += chunk;
      ok({ status: res.statusCode, headers: res.headers, text, serial: res.socket.getPeerCertificate?.().serialNumber });
    });
    req.on('error', fail);
    req.setTimeout(5000, () => req.destroy(new Error('timeout')));
    req.end(body);
  });
  return { ...r, dir, tlsPort, overHttps: ask(tlsPort, https), overHttp: ask(httpPort, http) };
}

test('over HTTPS the door still names the real visitor, whatever they claim', async (t) => {
  const { gw, pass, overHttps } = await secureRig(t);
  gw.join('127.0.0.1', PHONE);
  gw.join('127.0.0.9', '02:00:00:00:00:99');
  const res = await overHttps('/connect', { method: 'POST', headers: { 'x-forwarded-for': '127.0.0.9', 'content-type': 'application/x-www-form-urlencoded' }, body: `code=${pass().code}` });
  assert.equal(res.headers.location, './');
  assert.deepEqual(gw.calls.map((c) => c.mac), [PHONE]);
  assert.match((await overHttps('/')).text, /class="status"/);
  for (const url of ['/admin.js', '/auth/login', '/healthz', '/preview/']) assert.equal((await overHttps(url)).status, 302, url);
  assert.equal((await overHttps('/')).headers['strict-transport-security'], undefined);
});

test('by name the guide moves to HTTPS; signing in by address never does', async (t) => {
  const { gw, pass, overHttp } = await secureRig(t);
  gw.join('127.0.0.1', PHONE);
  assert.equal((await overHttp('/?lang=de')).headers.location, 'https://wifi.test/?lang=de');
  assert.equal((await overHttp('//evil.test/')).headers.location, 'https://wifi.test/');
  const byAddress = { host: '10.0.0.1' };
  assert.match((await overHttp('/', { headers: byAddress })).text, /name="code"/);
  const res = await overHttp('/connect', { method: 'POST', headers: { ...byAddress, 'content-type': 'application/x-www-form-urlencoded' }, body: `code=${pass().code}` });
  assert.equal(res.headers.location, './');
  assert.equal((await overHttp('/', { headers: byAddress })).status, 200);
});

test('without a valid certificate the guide stays on HTTP, and a new one is picked up', async (t) => {
  const { app, dir, overHttp, overHttps } = await secureRig(t, { pair: false });
  assert.equal((await overHttp('/')).status, 200);
  await assert.rejects(overHttps('/'));
  newPair(dir);
  app.certificate.reload();
  assert.equal((await overHttp('/')).status, 302);
  const first = (await overHttps('/')).serial;
  const old = fs.readFileSync(path.join(dir, 'crt'));
  newPair(dir);
  const fresh = fs.readFileSync(path.join(dir, 'crt'));
  fs.writeFileSync(path.join(dir, 'crt'), old); // key renewed, certificate not yet
  app.certificate.reload();
  assert.equal((await overHttps('/')).serial, first);
  fs.writeFileSync(path.join(dir, 'crt'), fresh);
  app.certificate.reload();
  assert.notEqual((await overHttps('/')).serial, first);
  const later = Date.now() + 31 * DAY;
  t.mock.method(Date, 'now', () => later);
  assert.equal(app.certificate.ready(), false);
  assert.equal((await overHttp('/')).status, 200);
  await assert.rejects(overHttps('/'));
});

test('junk on the HTTPS port harms nobody', async (t) => {
  const { dir, tlsPort, overHttps } = await secureRig(t);
  const send = (where, bytes) => new Promise((ok) => {
    const s = net.connect(where, () => s.write(bytes));
    s.on('error', () => {}); s.on('close', ok); s.resume();
  });
  await send({ port: tlsPort, host: '127.0.0.1' }, 'GET / HTTP/1.1\r\n\r\n');
  await send({ path: path.join(dir, 'tls.sock') }, 'not an address\n');
  await send({ path: path.join(dir, 'tls.sock') }, 'x'.repeat(5000));
  net.connect(tlsPort, '127.0.0.1').on('error', () => {}).destroy();
  assert.equal((await overHttps('/')).status, 200);
});

// ---- Admin -----------------------------------------------------------------

test('the door names the real visitor, and leads only to the guest page', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'door-'));
  const socket = path.join(dir, 'guest.sock');
  fs.writeFileSync(socket, ''); // left over from a crash
  const { gw, app, pass } = await rig(t, { GUEST_LISTEN: socket });
  const door = createDoor(socket);
  await new Promise((r) => { door.listen(0, '127.0.0.1', r); });
  t.after(() => { door.close(); door.closeAllConnections(); fs.rmSync(dir, { recursive: true, force: true }); });
  const url = `http://127.0.0.1:${door.address().port}`;
  gw.join('127.0.0.1', PHONE);
  gw.join('127.0.0.9', '02:00:00:00:00:99');
  const claim = { 'x-forwarded-for': '127.0.0.9' };
  const res = await fetch(`${url}/connect`, { method: 'POST', redirect: 'manual', headers: claim, body: new URLSearchParams({ code: pass().code }) });
  assert.equal(res.headers.get('location'), './');
  assert.deepEqual(gw.calls.map((c) => c.mac), [PHONE]);
  assert.equal((await fetch(`${url}/icon.svg`)).status, 200);
  assert.equal((await fetch(`${url}/auth/login`, { redirect: 'manual' })).headers.get('location'), '/');
  await new Promise((r) => { app.guest.close(r); app.guest.closeAllConnections(); });
  assert.equal((await fetch(url)).status, 502);
});

test('without the door, a visitor cannot claim to be someone else', async (t) => {
  const { gw, go, pass } = await rig(t);
  gw.join('127.0.0.1', PHONE);
  gw.join('127.0.0.9', '02:00:00:00:00:99');
  await go('/connect', { method: 'POST', headers: { 'x-forwarded-for': '127.0.0.9' }, body: new URLSearchParams({ code: pass().code }) });
  assert.deepEqual(gw.calls.map((c) => c.mac), [PHONE]);
});

test('the guest server has no admin pages', async (t) => {
  const { go } = await rig(t, { GUEST_SUBNET: '10.0.0.0/24' });
  for (const path of ['/admin.js', '/auth/login', '/healthz', '/preview/']) assert.equal((await go(path)).status, 302, path);
  assert.equal((await go('/api/passes', { method: 'POST' })).status, 404);
});

test('only the admin group gets in, and only from the admin page', async (t) => {
  const { oidc, signIn, adminUrl, passes } = await rig(t);
  assert.equal((await fetch(`${adminUrl}/api/`)).status, 401);
  assert.equal((await fetch(`${adminUrl}/preview/`, { redirect: 'manual' })).headers.get('location'), '/auth/login');
  oidc.user = { sub: 'b', preferred_username: 'visitor', groups: ['family'] };
  assert.equal((await signIn()).res.status, 403);
  oidc.user = { sub: 'a', preferred_username: 'alex', groups: ['guest-admins'] };
  const { call } = await signIn();
  const body = { name: 'Tom', lastDay, maxDevices: 2 };
  assert.equal((await call('/passes', body, 'http://evil.test')).status, 403);
  assert.equal((await call('/passes', body, null)).status, 403);
  assert.equal((await call('/passes', body)).status, 201);
  assert.equal((await (await call('/')).json()).passes[0].name, 'Tom');
  assert.equal((await call('/passes', { ...body, maxDevices: 0 })).status, 400);
  assert.equal((await call('/passes', { ...body, lastDay: '2020-01-01' })).status, 400);
  assert.equal(passes.list().passes.length, 1);
});

test('the admin forms accept what the server sends them', async (t) => {
  const { signIn } = await rig(t);
  const { call } = await signIn();
  const { settings, places } = await (await call('/')).json();
  for (const form of ['page', 'travel', 'access', 'lamp']) assert.equal((await call(`/settings/${form}`, settings)).status, 200, form);
  for (const p of places) assert.equal((await call(`/places/${p.id}`, p)).status, 200, p.title.en);
  assert.equal((await call(`/places/${places[0].id}`, { ...places[0], link: 'javascript:alert(1)' })).status, 400);
  await call(`/places/${places[1].id}/move`, { step: -1 });
  await call(`/places/${places[2].id}/remove`, {});
  const after = (await (await call('/')).json()).places;
  assert.deepEqual([after[0].id, after[1].id, after.length], [places[1].id, places[0].id, places.length - 1]);
});

// ---- The lamp --------------------------------------------------------------

async function lampRig(t, env = {}, chosen = {}) {
  const home = await mockHome();
  t.after(() => home.close());
  const r = await rig(t, { HOMEASSISTANT_URL: home.url, HOMEASSISTANT_TOKEN: 'ha-token', ...env });
  r.app.content.save('lamp', { lamp: { ...r.app.content.settings().lamp, show: true, entity: 'light.couch', hold: 'input_boolean.override', ...chosen } }, 'test');
  const origin = `http://127.0.0.1:${r.app.guest.address().port}`;
  const set = (body, headers = {}) => r.go('/api/lamp', { method: 'POST', headers: { 'content-type': 'application/json', origin, ...headers }, body: typeof body === 'string' ? body : JSON.stringify(body) });
  const enter = async () => { r.gw.join('127.0.0.1', PHONE); await r.connect(r.pass().code); };
  return { ...r, home, set, enter };
}

test('a guest can switch, dim and warm the lamp, and the automation is held first', async (t) => {
  const { go, home, set, enter } = await lampRig(t);
  await enter();
  const text = await (await go('/')).text();
  assert.match(text, /aria-checked="true"/);
  assert.match(text, /data-lamp="brightness"[^>]*value="50"/);
  assert.equal((await set({ brightness: 20 })).status, 204);
  assert.deepEqual(home.calls, [['input_boolean/turn_on', { entity_id: 'input_boolean.override' }], ['light/turn_on', { entity_id: 'light.couch', brightness_pct: 20 }]]);
  await set({ kelvin: 99999 });
  assert.equal(home.calls.at(-1)[1].color_temp_kelvin, 6535);
  await set({ on: false });
  assert.deepEqual(home.calls.at(-1), ['light/turn_off', { entity_id: 'light.couch' }]);
  const off = await (await go('/api/lamp')).text();
  assert.match(off, /aria-checked="false"/);
  assert.ok(!off.includes('type="range"'));
});

test('only guests who are in get the lamp, and lose it with their pass', async (t) => {
  const { go, set, enter, home, passes } = await lampRig(t);
  assert.equal((await set({ on: false })).status, 403);
  await enter();
  assert.equal((await set({ on: false })).status, 204);
  await passes.end(passes.list().passes[0].id, 'test');
  const before = home.calls.length;
  assert.equal((await set({ on: true })).status, 403);
  assert.ok(!(await (await go('/')).text()).includes('id="lamp"'));
  assert.equal(home.calls.length, before);
});

test('someone who sees the guide from elsewhere gets no lamp', async (t) => {
  const { go, set, home } = await lampRig(t, { GUEST_SUBNET: '10.0.0.0/24' });
  const text = await (await go('/')).text();
  assert.match(text, /id="trip-form"/);
  assert.ok(!text.includes('id="lamp"'));
  assert.equal((await set({ on: false })).status, 404);
  assert.equal((await go('/api/lamp')).status, 404);
  assert.equal(home.calls.length, 0);
});

test('other websites and odd requests cannot move the lamp', async (t) => {
  const { go, set, enter, home, app } = await lampRig(t);
  await enter();
  for (const origin of ['http://evil.test', 'null', '']) assert.equal((await set({ on: false }, { origin })).status, 403, origin);
  assert.equal((await go('/api/lamp', { method: 'POST', body: '{"on":false}' })).status, 403);
  // A website whose name leads to the portal: both headers agree, and are wrong.
  const named = (host) => new Promise((ok, fail) => {
    const req = http.request({ host: '127.0.0.1', port: app.guest.address().port, path: '/api/lamp', method: 'POST', headers: { host, origin: `http://${host}`, 'content-type': 'application/json' } }, (res) => { res.resume(); ok(res.statusCode); });
    req.on('error', fail);
    req.end('{}');
  });
  assert.equal(await named('evil.test'), 403);
  assert.equal(await named('wifi.test'), 400);
  assert.equal((await set('{"on":false}', { 'content-type': 'text/plain' })).status, 403);
  for (const body of [{ on: 'no' }, { on: true, entity_id: 'lock.door' }, { entity_id: 'light.bedroom' }, { brightness: '5' }, { kelvin: 2.5 }, {}, []]) assert.equal((await set(body)).status, 400, JSON.stringify(body));
  assert.equal(home.calls.length, 0);
});

test('a silent Home Assistant costs guests the lamp and nothing else', async (t) => {
  const { go, set, enter, home } = await lampRig(t);
  await enter();
  home.mode = 'down';
  const text = await (await go('/')).text();
  assert.ok(text.includes(T.en.lampDown));
  assert.match(text, /id="trip-form"/);
  assert.equal((await set({ on: true })).status, 502);
  home.mode = 'ok';
  home.states['light.couch'].state = 'unavailable';
  assert.ok((await (await go('/api/lamp')).text()).includes(T.en.lampDown));
});

test('the host chooses the lamp, can hide it, and may leave Home Assistant out', async (t) => {
  const { signIn, go, enter, app, adminUrl } = await lampRig(t);
  const { call } = await signIn();
  const found = await (await call('/lamps')).json();
  assert.deepEqual(found, { connected: true, lamps: [{ id: 'light.bedroom', name: 'Bedroom' }, { id: 'light.couch', name: 'Couch Lamp' }], holds: [{ id: 'input_boolean.override', name: 'Couch Override' }] });
  const lamp = app.content.settings().lamp;
  for (const bad of [{ entity: 'lock.door' }, { entity: 'light.x/../../services' }, { entity: '' }, { hold: 'lock.door' }]) assert.equal((await call('/settings/lamp', { lamp: { ...lamp, ...bad } })).status, 400, JSON.stringify(bad));
  assert.equal((await fetch(`${adminUrl}/preview/api/lamp`, { redirect: 'manual' })).status, 302);
  await enter();
  await call('/settings/lamp', { lamp: { ...lamp, show: false } });
  assert.ok(!(await (await go('/')).text()).includes('id="lamp"'));
  const plain = await rig(t);
  assert.deepEqual(await (await (await plain.signIn()).call('/lamps')).json(), { connected: false });
});

// ---- Language --------------------------------------------------------------

test('the page follows the device language, and a choice sticks', async (t) => {
  const { go } = await rig(t);
  const lang = async (headers) => /<html lang="(..)"/.exec(await (await go('/', { headers })).text())[1];
  assert.equal(await lang({ 'accept-language': 'de-CH,de;q=0.9,en;q=0.8' }), 'de');
  assert.equal(await lang({ 'accept-language': 'pt-BR,pt;q=0.9,it;q=0.5,en;q=0.3' }), 'it');
  assert.equal(await lang({ 'accept-language': 'ja' }), 'en');
  const chosen = await go('/?lang=fr', { headers: { 'accept-language': 'de' } });
  assert.equal(await lang({ 'accept-language': 'de', cookie: chosen.headers.getSetCookie()[0].split(';')[0] }), 'fr');
  assert.equal(pickLang(undefined, 'xx'), 'en');
});

test('every text exists in all four languages', () => {
  const shape = (v) => (v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, shape(v[k])])) : typeof v);
  for (const l of Object.keys(LANGS)) assert.deepEqual(shape(T[l]), shape(T.en), l);
});

// ---- Travel ----------------------------------------------------------------

test('a ticket search shows the fare and links to that connection at SBB', async (t) => {
  const { gw, go, connect, pass } = await rig(t);
  gw.join('127.0.0.1', PHONE);
  await connect(pass().code);
  const q = 'stop=Bern&date=2030-01-07&time=09:00';
  const full = await (await go(`/api/trip?${q}`)).text();
  assert.match(full, /CHF\s40\.00/);
  assert.match(full, /time=09_00/);
  const half = await (await go(`/api/trip?${q}&half=on&back=on`)).text();
  assert.match(half, /CHF\s40\.00/);
  assert.match(half, /CHF\s20\.00/);
  assert.equal((await go('/api/trip?stop=Bern&date=2020-01-07&time=09:00')).status, 400);
});

test('advice only promises what is known', () => {
  const trips = [{ fare: { full: 65, half: 32.5 } }, { fare: null }];
  const saver = { half: 29, full: 52 };
  const ask = (x) => advise({ trips, half: false, back: false, date: '2030-01-09', today: '2030-01-07', saver, ...x });
  assert.deepEqual(ask({ back: true }), { single: 65, total: 130, varies: false, supersaver: true, dayPass: { from: 52, tooLate: false } });
  assert.equal(ask({ date: '2030-01-07' }).dayPass.tooLate, true);
  assert.deepEqual(ask({ trips: [{ fare: { full: 3.6, half: 2.6 } }] }), { single: 3.6, total: 3.6, varies: false, supersaver: false, dayPass: null });
  assert.equal(ask({ trips: [{ fare: null }] }), null);
});

test('the SBB link survives names with spaces and accents', () => {
  const url = new URL(sbbLink('fr', { from: { id: '8503000', name: 'Zürich HB' }, to: { id: '8501120', name: 'Lausanne' }, departs: '2030-01-07T09:05:00+0100' }));
  assert.equal(url.searchParams.get('stops'), 'Zürich HB_I8503000~Lausanne_I8501120');
  assert.deepEqual([url.pathname, url.searchParams.get('day'), url.searchParams.get('time')], ['/fr', '2030-01-07', '09_05']);
});

// ---- Small pieces ----------------------------------------------------------

test('values are escaped', () => {
  assert.equal(String(html`<p title="${'"x"'}">${'<script>'}${[html`<b>${'&'}</b>`]}${null}</p>`), '<p title="&quot;x&quot;">&lt;script&gt;<b>&amp;</b></p>');
});

test('places know when they are shut', () => {
  assert.equal(openState({ closed: [1], season: null }, '2030-01-07'), 'closed'); // a Monday
  assert.equal(openState({ closed: [], season: [4, 10] }, '2030-01-07'), 'season');
  assert.equal(openState({ closed: [], season: [11, 2] }, '2030-01-07'), 'open');
});

test('a best day is only named when one stands out', () => {
  const d = (kind, rain) => ({ kind, rain });
  const sun = d('sun', 0);
  assert.equal(bestDay([d('rain', 90), sun, d('rain', 80)]), sun);
  assert.equal(bestDay([sun, d('partly', 5), d('sun', 0)]), null);
});

test('a pass ends at midnight in Switzerland, summer and winter', () => {
  assert.equal(new Date(endOfDay('2030-01-31')).toISOString(), '2030-01-31T22:59:59.000Z');
  assert.equal(new Date(endOfDay('2030-07-31')).toISOString(), '2030-07-31T21:59:59.000Z');
  assert.throws(() => endOfDay('2030-02-31'));
});

test('bad configuration is named', () => {
  assert.throws(() => loadConfig({ GUEST_SUBNET: 'x' }), /ADMIN_BASE_URL.*UNIFI_API_KEY.*GUEST_SUBNET/);
  assert.equal(subnet('10.1.0.0/26')('10.1.0.63'), true);
  assert.equal(subnet('10.1.0.0/26')('10.1.0.64'), false);
});
