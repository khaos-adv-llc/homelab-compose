import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import nacl from 'tweetnacl';
import { openDb } from '../db.js';
import { createUnifi } from '../unifi.js';
import { allocateIp, checkKey, createProfiles } from '../profiles.js';
import { createAuth } from '../auth.js';
import { createApp } from '../server.js';
import { appleProfile, wgConfig } from '../public/profile.js';
import { mockOidc, mockUnifi, key, SERVER_KEY } from './mocks.js';

const DAY = 86_400_000;
const quiet = { error() {}, log() {} };

async function rig(t, unifiConfig = {}) {
  const gw = await mockUnifi();
  const db = openDb(':memory:');
  const unifi = createUnifi({ url: gw.url, site: 'default', server: 'Household VPN', apiKey: 'test-key', ...unifiConfig });
  const vpn = { endpointHost: 'vpn.test', dns: [], homeRoutes: ['10.210.40.2/32'], homeSsids: ['Home & Co'] };
  const profiles = createProfiles({ db, unifi, vpn, log: quiet });
  for (const u of ['mia', 'tom']) db.run('INSERT INTO users (sub, username, name, last_login) VALUES (?, ?, ?, 0)', u, u, u);
  t.after(() => { gw.close(); });
  const add = (sub = 'mia', name = 'Phone', publicKey = key()) => profiles.create(sub, { name, platform: 'iphone', publicKey });
  const live = (p) => gw.peers.some((x) => x.public_key === p.public_key);
  const row = (id) => db.get('SELECT * FROM profiles WHERE id = ?', id);
  const expire = (id) => db.run('UPDATE profiles SET expires_at = ? WHERE id = ?', Date.now() - 1, id);
  return { gw, db, unifi, vpn, profiles, add, live, row, expire };
}

test('adding a device creates the peer and returns everything the profile needs', async (t) => {
  const { gw, add, live } = await rig(t);
  const { profile, tunnel } = await add();
  assert.equal(profile.status, 'active');
  assert.ok(live(profile));
  assert.deepEqual(tunnel, { address: '10.200.201.3/32', serverPublicKey: SERVER_KEY, endpoint: 'vpn.test:51822', dns: ['10.210.40.2'], homeRoutes: ['10.210.40.2/32'], homeSsids: ['Home & Co'] });
  assert.equal(gw.peers.at(-1).name, 'mia Phone');
  assert.ok(!gw.calls.some((c) => c.startsWith('PUT')));
});

test('simultaneous requests never share an address or exceed the limit', async (t) => {
  const { add, gw } = await rig(t);
  const results = await Promise.allSettled(Array.from({ length: 8 }, () => add()));
  assert.equal(results.filter((r) => r.status === 'fulfilled').length, 5);
  assert.equal(new Set(gw.peers.map((p) => p.interface_ip)).size, gw.peers.length);
});

test('renewing extends the expiry without touching the peer', async (t) => {
  const { add, profiles, db, row, gw } = await rig(t);
  const { profile } = await add();
  db.run('UPDATE profiles SET expires_at = ? WHERE id = ?', Date.now() + DAY, profile.id);
  const before = JSON.stringify(gw.peers);
  await profiles.renew(profile.id, 'mia');
  assert.ok(row(profile.id).expires_at > Date.now() + 89 * DAY);
  assert.equal(JSON.stringify(gw.peers), before);
});

test('an expired device loses access, and renewing restores the same key and address', async (t) => {
  const { add, profiles, live, expire, row, gw } = await rig(t);
  const { profile } = await add();
  expire(profile.id);
  await profiles.sweep();
  assert.equal(live(profile), false);
  assert.equal(row(profile.id).status, 'expired');
  const other = (await add('tom')).profile;
  assert.notEqual(other.ip, profile.ip, 'the address stays reserved');
  await profiles.renew(profile.id, 'mia');
  const peer = gw.peers.find((p) => p.public_key === profile.public_key);
  assert.equal(peer.interface_ip, profile.ip);
  await profiles.sweep();
  assert.ok(live(profile));
});

test('revoking while the gateway is down is finished later', async (t) => {
  const { add, profiles, gw, live, row } = await rig(t);
  const { profile } = await add();
  for (const mode of ['down', 'garbage', 'no-delete']) {
    gw.mode = mode;
    assert.equal(await profiles.revoke(profile.id, 'mia'), false, mode);
    assert.equal(row(profile.id).removed, 0, mode);
    gw.mode = 'ok';
  }
  assert.ok(live(profile));
  await profiles.sweep();
  assert.equal(live(profile), false);
  assert.equal(row(profile.id).removed, 1);
});

test('hand-made peers survive everything', async (t) => {
  const { add, profiles, gw } = await rig(t);
  const a = (await add()).profile;
  await add();
  await profiles.revoke(a.id, 'mia');
  await profiles.block('mia', 'admin');
  await profiles.sweep();
  assert.deepEqual(gw.peers.map((p) => p._id), ['hand-made']);
  await assert.rejects(add('tom', 'Steal', gw.peers[0].public_key), /already in use/);
});

test('a lost answer after the peer was saved still counts as success', async (t) => {
  const { add, gw, live } = await rig(t);
  gw.mode = 'add-then-drop';
  const { profile } = await add();
  assert.ok(live(profile));
  assert.equal(gw.calls.filter((c) => c.endsWith('/batch')).length, 1, 'never retried');
});

test('a refused or silently dropped add leaves nothing behind', async (t) => {
  const { add, gw, db } = await rig(t);
  for (const mode of ['refuse-add', 'lose-add']) { gw.mode = mode; await assert.rejects(add()); }
  gw.mode = 'ok';
  assert.equal(db.get("SELECT COUNT(*) AS n FROM profiles WHERE status = 'active'").n, 0);
  await add();
});

test('a failed replacement keeps the old profile working; a good one retires it', async (t) => {
  const { add, profiles, gw, live, row } = await rig(t);
  const { profile } = await add();
  gw.mode = 'refuse-add';
  await assert.rejects(profiles.replace(profile.id, { publicKey: key() }, 'mia'));
  gw.mode = 'ok';
  assert.ok(live(profile));
  assert.equal(row(profile.id).status, 'active');
  const next = await profiles.replace(profile.id, { publicKey: key() }, 'mia');
  assert.equal(live(profile), false);
  assert.ok(live(next.profile));
});

test('blocking removes devices and stops new ones, renewals included', async (t) => {
  const { add, profiles, live } = await rig(t);
  const { profile } = await add();
  const racing = add();
  await profiles.block('mia', 'admin');
  const raced = await racing.then((r) => r.profile, () => null);
  assert.equal(live(profile), false);
  if (raced) assert.equal(live(raced), false);
  await assert.rejects(add(), /switched off/);
  await assert.rejects(profiles.renew(profile.id, 'mia'), /switched off/);
});

test('a peer deleted in UniFi can only be put back by an administrator', async (t) => {
  const { add, profiles, gw, live } = await rig(t);
  const { profile } = await add();
  gw.peers = gw.peers.filter((p) => p.public_key !== profile.public_key);
  await profiles.sweep();
  assert.equal(live(profile), false);
  await assert.rejects(profiles.renew(profile.id, 'mia'), /by hand/);
  await profiles.renew(profile.id, 'admin', { admin: true });
  assert.ok(live(profile));
});

test('a crash halfway through adding is cleaned up', async (t) => {
  const { add, db, profiles, live } = await rig(t);
  const { profile } = await add();
  db.run("UPDATE profiles SET status = 'pending' WHERE id = ?", profile.id);
  await profiles.sweep();
  assert.equal(live(profile), false);
});

test('pointing at another server while devices exist is refused', async (t) => {
  const { add, db, gw, vpn } = await rig(t);
  await add();
  const other = createProfiles({ db, vpn, log: quiet, unifi: createUnifi({ url: gw.url, site: 'default', server: 'WireGuard VPN Server', apiKey: 'test-key' }) });
  await assert.rejects(other.sweep(), /different server/);
});

test('username and password login works against the gateway', async (t) => {
  for (const csrfHeader of [true, false]) {
    const { add, live, gw } = await rig(t, { apiKey: undefined, username: 'portal', password: 'pw' });
    gw.csrfHeader = csrfHeader;
    assert.ok(live((await add()).profile), `CSRF header: ${csrfHeader}`);
  }
});

test('a pinned certificate is enforced before the credential is sent', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'connect-'));
  t.after(() => fs.rmSync(dir, { recursive: true }));
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1', '-subj', '/CN=unifi.local', '-keyout', `${dir}/k`, '-out', `${dir}/c`], { stdio: 'ignore' });
  const tls = { key: fs.readFileSync(`${dir}/k`), cert: fs.readFileSync(`${dir}/c`) };
  const gw = await mockUnifi({ tls });
  t.after(gw.close);
  const cfg = { url: gw.url, site: 'default', server: 'Household VPN', apiKey: 'test-key' };
  const good = new crypto.X509Certificate(tls.cert).fingerprint256;
  await assert.rejects(createUnifi(cfg).listPeers(), /Could not reach/);
  await assert.rejects(createUnifi({ ...cfg, fingerprint: 'AB'.repeat(32) }).listPeers(), /does not match/);
  assert.equal(gw.requests, 0);
  assert.equal((await createUnifi({ ...cfg, fingerprint: good }).listPeers()).length, 1);
});

test('addresses and keys are validated', () => {
  assert.equal(allocateIp('10.0.0.1/30', []), '10.0.0.2');
  assert.throws(() => allocateIp('10.0.0.1/30', ['10.0.0.2']), /no free/);
  assert.equal(allocateIp('10.0.1.129/25', []), '10.0.1.130');
  for (const bad of [null, '', 'x', `${'A'.repeat(43)}=`, `${key()}\nAllowedIPs`]) assert.throws(() => checkKey(bad));
});

test('browser keys match a standard X25519 implementation', () => {
  const pair = nacl.box.keyPair();
  const der = Buffer.concat([Buffer.from('302e020100300506032b656e04220420', 'hex'), pair.secretKey]);
  const pub = crypto.createPublicKey(crypto.createPrivateKey({ key: der, format: 'der', type: 'pkcs8' })).export({ format: 'der', type: 'spki' }).subarray(-32);
  assert.equal(Buffer.from(pair.publicKey).toString('base64'), pub.toString('base64'));
});

test('Apple profiles carry the on-demand rules WireGuard expects', () => {
  const t = { address: '10.0.0.3/32', dns: ['10.0.0.1'], homeRoutes: ['10.0.0.1/32'], serverPublicKey: SERVER_KEY, endpoint: 'vpn.test:51822' };
  const make = (platform, name = 'Mia’s <phone>') => appleProfile({ name, platform, config: wgConfig(key(), t, 'home'), endpoint: t.endpoint, homeSsids: ['Home & Co', 'Attic'] });
  const rules = (xml) => [...xml.matchAll(/<key>Action<\/key><string>(\w+)<\/string><key>InterfaceTypeMatch<\/key><string>(\w+)<\/string>/g)].map((m) => `${m[1]} ${m[2]}`);
  const phone = make('iphone');
  assert.deepEqual(rules(phone), ['Disconnect WiFi', 'Connect WiFi', 'Connect Cellular']);
  assert.deepEqual(rules(make('mac')), ['Disconnect WiFi', 'Connect WiFi', 'Disconnect Ethernet']);
  assert.ok(phone.includes('<array><string>Home &amp; Co</string><string>Attic</string></array>'));
  assert.ok(phone.includes('com.wireguard.ios') && make('mac').includes('com.wireguard.macos'));
  assert.ok(phone.includes('Mia’s &lt;phone&gt;') && !phone.includes('<phone>'));
  const id = (xml) => xml.match(/PayloadIdentifier<\/key><string>([^<]+)/)[1];
  assert.equal(id(phone), id(make('iphone')), 'replacing keys overwrites the installed profile');
  assert.notEqual(id(phone), id(make('iphone', 'Other')));
});

test('login, permissions and cross-site protection over HTTP', async (t) => {
  const { db, profiles } = await rig(t);
  const idp = await mockOidc();
  const cfg = { secure: false, baseUrl: '', oidc: { issuer: idp.issuer, clientId: 'connect', clientSecret: 's', userGroup: 'users', adminGroup: 'admins' } };
  // baseUrl is only known once the port is, and createAuth reads it up front.
  const http = await import('node:http');
  const server = http.createServer((req, res) => app(req, res));
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  cfg.baseUrl = `http://127.0.0.1:${server.address().port}`;
  const app = createApp({ cfg, db, profiles, auth: createAuth({ cfg, db }), log: quiet });
  t.after(() => { server.closeAllConnections(); server.close(); idp.close(); });

  const go = (url, opts = {}) => fetch(url, { redirect: 'manual', ...opts });
  async function login(user) {
    idp.user = user;
    const first = await go(`${cfg.baseUrl}/auth/login`);
    const cookie = first.headers.getSetCookie()[0].split(';')[0];
    const callback = (await go(first.headers.get('location'))).headers.get('location');
    const last = await go(callback, { headers: { cookie } });
    return { status: last.status, callback, cookie, session: last.headers.getSetCookie().map((c) => c.split(';')[0]).find((c) => c.startsWith('connect=')) };
  }
  const call = (session, url, body, origin = cfg.baseUrl) => go(`${cfg.baseUrl}/api${url}`, {
    method: body ? 'POST' : 'GET', headers: { cookie: session || '', 'content-type': 'application/json', origin }, body: body && JSON.stringify(body),
  });

  assert.equal((await go(`${cfg.baseUrl}/`)).headers.get('location'), '/auth/login');
  assert.equal((await call('', '/me')).status, 401);
  assert.equal((await login({ sub: 'x', name: 'X', groups: [] })).status, 403);

  const mia = await login({ sub: 'mia', preferred_username: 'mia', name: 'Mia', groups: ['users'] });
  assert.equal(mia.status, 302);
  const page = await go(`${cfg.baseUrl}/`, { headers: { cookie: mia.session } });
  assert.equal(page.status, 200);
  const assets = [...(await page.text()).matchAll(/(?:src|href)="(\/[^"]+\.\w+)"/g)].map((m) => m[1]);
  for (const asset of [...assets, '/profile.js', '/vendor/qrcode.mjs', '/vendor/inter-ext.woff2', '/gateway.svg']) assert.equal((await go(cfg.baseUrl + asset)).status, 200, asset);
  for (const secret of ['/server.js', '/db.js', '/../server.js', '/%2e%2e/server.js']) assert.equal((await go(cfg.baseUrl + secret)).status, 404, secret);
  assert.equal((await go(mia.callback, { headers: { cookie: mia.cookie } })).status, 400, 'a callback works once');
  const stolen = await login({ sub: 'mia', name: 'Mia', groups: ['users'] });
  assert.equal((await go(stolen.callback)).status, 400, 'a callback needs the browser that started it');

  assert.equal((await call(mia.session, '/profiles', { name: 'P', platform: 'mac', publicKey: key() }, 'https://evil.test')).status, 403);
  const made = await call(mia.session, '/profiles', { name: 'P', platform: 'mac', publicKey: key() });
  assert.equal(made.status, 201);
  const { profile } = await made.json();

  const tom = await login({ sub: 'tom', preferred_username: 'tom', name: 'Tom', groups: ['users'] });
  for (const action of ['renew', 'revoke', 'replace']) assert.equal((await call(tom.session, `/profiles/${profile.id}/${action}`, { publicKey: key() })).status, 404);
  for (const [url, b] of [['/admin'], [`/admin/profiles/${profile.id}/revoke`, {}], ['/admin/users/mia/block', {}], ['/admin/settings', { validityDays: 1, maxDevices: 1 }]]) {
    assert.equal((await call(tom.session, url, b)).status, 403, url);
  }

  const boss = await login({ sub: 'boss', preferred_username: 'boss', name: 'Boss', groups: ['admins'] });
  const overview = await (await call(boss.session, '/admin')).text();
  assert.ok(overview.includes('Made by hand'));
  assert.ok(!overview.includes('SECRET'));
  assert.equal((await call(boss.session, '/admin/users/mia/block', {})).status, 200);
  assert.equal((await call(mia.session, '/me')).status, 401, 'blocking ends the session');
  assert.equal((await login({ sub: 'mia', name: 'Mia', groups: ['users'] })).status, 403);
});
