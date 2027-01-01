// Profile lifecycle. Two rules hold everywhere:
//   1. Peers are matched by public key, and only keys recorded in our own
//      database are ever deleted. Peers made by hand in UniFi are untouchable.
//   2. The database is updated before the gateway when taking access away, and
//      a grant only counts once the peer has been read back.
import crypto from 'node:crypto';
import net from 'node:net';

const DAY = 86_400_000;
export const EXPIRED_GRACE_DAYS = 30;
export const PLATFORMS = ['iphone', 'android', 'mac', 'windows', 'linux'];

export class UserError extends Error {
  constructor(message, status = 400) { super(message); this.status = status; }
}

const toInt = (ip) => ip.split('.').reduce((n, o) => n * 256 + Number(o), 0);
const toIp = (n) => [24, 16, 8, 0].map((s) => Math.floor(n / 2 ** s) % 256).join('.');

export function allocateIp(subnet, taken) {
  const [gateway, bits] = subnet.split('/');
  const size = 2 ** (32 - Number(bits));
  if (net.isIPv4(gateway) === false || !(size >= 4)) throw new UserError('The VPN subnet on the gateway is not usable.', 503);
  const network = Math.floor(toInt(gateway) / size) * size;
  const used = new Set([...taken, gateway]);
  for (let n = network + 1; n < network + size - 1; n++) {
    if (!used.has(toIp(n))) return toIp(n);
  }
  throw new UserError('There are no free VPN addresses left. Ask your administrator.', 503);
}

export function cleanName(value) {
  const name = typeof value === 'string' ? value.normalize('NFC').replace(/\s+/g, ' ').trim() : '';
  if (!name || name.length > 32 || /[\p{C}]/u.test(name)) throw new UserError('Give the device a name of up to 32 characters.');
  return name;
}

export function checkKey(value) {
  if (typeof value === 'string' && /^[A-Za-z0-9+/]{43}=$/.test(value)) {
    const bytes = Buffer.from(value, 'base64');
    if (bytes.length === 32 && bytes.toString('base64') === value && bytes.some((b) => b !== 0)) return value;
  }
  throw new UserError('That is not a valid WireGuard public key.');
}

// How the peer shows up in UniFi's own client list.
const peerName = (username, device) =>
  `${username} ${device}`.normalize('NFKD').replace(/[^A-Za-z0-9 ._-]/g, '').replace(/\s+/g, ' ').trim().slice(0, 32) || 'connect';

export function createProfiles({ db, unifi, vpn, log = console }) {
  // One gateway operation at a time: address allocation and "is this peer
  // still there" checks are only valid while nothing else is changing peers.
  let tail = Promise.resolve();
  const locked = (fn) => {
    const run = tail.then(fn);
    tail = run.catch(() => {});
    return run;
  };

  const health = { ok: null, error: null, checkedAt: null, peers: [] };

  const settings = () => ({
    validityDays: Number(db.setting('validity_days', '90')),
    maxDevices: Number(db.setting('max_devices', '5')),
  });
  const expiry = () => Date.now() + settings().validityDays * DAY;
  const getUser = (sub) => db.get('SELECT * FROM users WHERE sub = ?', sub);
  const getProfile = (id) => {
    const p = db.get('SELECT * FROM profiles WHERE id = ?', id);
    if (!p) throw new UserError('That device no longer exists.', 404);
    return p;
  };

  async function livePeers() {
    try {
      const server = await unifi.getServer();
      // Our records describe peers on one specific server. Pointing the app at
      // another one would make every pending removal look finished.
      const bound = db.setting('server_id');
      if (bound && bound !== server.id) {
        if (db.get("SELECT 1 FROM profiles WHERE status = 'active' OR removed = 0 LIMIT 1")) {
          throw new UserError('UNIFI_WG_SERVER points at a different server than the one existing devices were issued on. Switch it back, revoke them, then change it.', 503);
        }
      }
      if (bound !== server.id) db.setSetting('server_id', server.id);
      const peers = await unifi.listPeers();
      Object.assign(health, { ok: true, error: null, checkedAt: Date.now(), peers });
      return { server, peers };
    } catch (err) {
      Object.assign(health, { ok: false, error: err.message, checkedAt: Date.now() });
      throw err;
    }
  }

  const has = (peers, key) => peers.some((p) => p.publicKey === key);

  function freeIp(server, peers) {
    const reserved = db.all("SELECT ip FROM profiles WHERE status IN ('pending','active','expired') OR removed = 0").map((r) => r.ip);
    return allocateIp(server.subnet, [...peers.map((p) => p.ip), ...reserved]);
  }

  // Add and read back. A timeout can mean the peer was added anyway, so the
  // list, not the answer, decides. Callers leave removed = 0 until success so
  // the sweeper cleans up if even the read-back fails.
  async function addAndConfirm(peer) {
    let failure;
    try { await unifi.addPeer(peer); } catch (err) { failure = err; }
    const { peers } = await livePeers();
    const found = peers.find((p) => p.publicKey === peer.publicKey);
    if (!found) throw failure || new Error('The gateway accepted the device but did not save it.');
    if (found.ip !== peer.ip) throw new Error('The gateway assigned a different address than requested.');
  }

  async function removeEnded() {
    const ended = () => db.all("SELECT id, public_key FROM profiles WHERE status NOT IN ('active','pending') AND removed = 0");
    if (!ended().length) return;
    let { peers } = await livePeers();
    const keys = new Set(ended().map((r) => r.public_key));
    const ids = peers.filter((p) => keys.has(p.publicKey)).map((p) => p.id);
    if (ids.length) {
      await unifi.deletePeers(ids);
      ({ peers } = await livePeers());
    }
    for (const row of ended()) {
      if (!has(peers, row.public_key)) db.run('UPDATE profiles SET removed = 1 WHERE id = ?', row.id);
    }
    if (ended().length) throw new Error('The gateway still lists devices that should be gone.');
  }

  // Issues inside the lock. Returns the new row once the peer is confirmed.
  async function issue({ user, name, platform, publicKey }) {
    const { server, peers } = await livePeers();
    if (!server.enabled) throw new UserError('The VPN is switched off on the gateway.', 503);
    if (has(peers, publicKey) || db.get('SELECT 1 FROM profiles WHERE public_key = ?', publicKey)) {
      throw new UserError('That key is already in use. Try again.', 409);
    }
    const row = { id: crypto.randomUUID(), ip: freeIp(server, peers) };
    db.run(
      "INSERT INTO profiles (id, sub, name, platform, public_key, ip, status, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, 'pending', ?, ?)",
      row.id, user.sub, name, platform, publicKey, row.ip, Date.now(), expiry(),
    );
    try {
      await addAndConfirm({ name: peerName(user.username, name), ip: row.ip, publicKey });
    } catch (err) {
      db.run("UPDATE profiles SET status = 'failed', ended_at = ? WHERE id = ?", Date.now(), row.id);
      await removeEnded().catch(() => {});
      throw err;
    }
    db.run("UPDATE profiles SET status = 'active' WHERE id = ?", row.id);
    return { profile: getProfile(row.id), tunnel: tunnel(server, row.ip) };
  }

  const tunnel = (server, ip) => ({
    address: `${ip}/32`,
    serverPublicKey: server.publicKey,
    endpoint: `${vpn.endpointHost}:${vpn.endpointPort || server.port || 51820}`,
    dns: vpn.dns.length ? vpn.dns : server.dns,
    homeRoutes: vpn.homeRoutes,
    homeSsids: vpn.homeSsids,
  });

  function mayIssue(sub, replacing) {
    const user = getUser(sub);
    if (!user || user.blocked) throw new UserError('Your VPN access is switched off. Ask your administrator.', 403);
    const used = db.get("SELECT COUNT(*) AS n FROM profiles WHERE sub = ? AND status IN ('active','expired') AND id != ?", sub, replacing || '').n;
    const limit = user.max_devices ?? settings().maxDevices;
    if (used >= limit) throw new UserError(`You can have up to ${limit} ${limit === 1 ? 'device' : 'devices'}. Remove one first.`, 409);
    return user;
  }

  const end = (id, status) => db.run('UPDATE profiles SET status = ?, ended_at = ? WHERE id = ?', status, Date.now(), id);

  // Access is withdrawn in the database first. If the gateway is unreachable
  // the sweeper keeps trying, and the caller is told it isn't finished.
  async function finishRemoval() {
    try { await removeEnded(); return true; } catch (err) { log.error(`removal pending: ${err.message}`); return false; }
  }

  return {
    settings,
    health: () => health,

    create: (sub, { name, platform, publicKey }) => locked(async () => {
      const device = cleanName(name);
      if (!PLATFORMS.includes(platform)) throw new UserError('Choose what kind of device this is.');
      checkKey(publicKey);
      const user = mayIssue(sub);
      const result = await issue({ user, name: device, platform, publicKey });
      db.audit(user.username, 'added', `${user.username}: ${device}`);
      return result;
    }),

    // New keys for the same device. The new peer goes in before the old one
    // comes out, so a gateway failure leaves the old profile working.
    replace: (id, { publicKey }, actor) => locked(async () => {
      checkKey(publicKey);
      const old = getProfile(id);
      if (!['active', 'expired'].includes(old.status)) throw new UserError('That device has been removed.', 409);
      const user = mayIssue(old.sub, old.id);
      const result = await issue({ user, name: old.name, platform: old.platform, publicKey });
      end(old.id, 'revoked');
      const removed = await finishRemoval();
      db.audit(actor, 'replaced the keys of', `${user.username}: ${old.name}`);
      return { ...result, removed };
    }),

    // Same keys, later expiry: the device needs no changes. An expired peer was
    // taken off the gateway, so it is put back at its reserved address.
    renew: (id, actor, { admin = false } = {}) => locked(async () => {
      const p = getProfile(id);
      const user = getUser(p.sub);
      if (user.blocked) throw new UserError('VPN access is switched off for this person.', 403);
      // The sweeper may not have noticed yet that this one has run out.
      if (p.status === 'active' && p.expires_at <= Date.now()) { end(p.id, 'expired'); p.status = 'expired'; }
      if (!['active', 'expired'].includes(p.status)) throw new UserError('That device has been removed. Add it again.', 409);
      const { peers } = await livePeers();
      if (!has(peers, p.public_key)) {
        if (p.status === 'active' && !admin) {
          throw new UserError('This device was taken off the router by hand. Ask your administrator.', 409);
        }
        if (peers.some((x) => x.ip === p.ip)) throw new UserError('Its address is now used by something else. Replace the keys instead.', 409);
        db.run('UPDATE profiles SET removed = 0 WHERE id = ?', p.id);
        await addAndConfirm({ name: peerName(user.username, p.name), ip: p.ip, publicKey: p.public_key });
      }
      db.run("UPDATE profiles SET status = 'active', removed = 0, ended_at = NULL, expires_at = ? WHERE id = ?", expiry(), p.id);
      db.audit(actor, 'renewed', `${user.username}: ${p.name}`);
      return getProfile(p.id);
    }),

    revoke: (id, actor) => locked(async () => {
      const p = getProfile(id);
      if (['active', 'expired'].includes(p.status)) {
        end(p.id, 'revoked');
        db.audit(actor, 'removed', `${getUser(p.sub).username}: ${p.name}`);
      }
      return finishRemoval();
    }),

    block: (sub, actor) => {
      // Outside the lock on purpose: takes effect at once even if the gateway
      // is hanging. mayIssue() and renew() re-check it inside the lock.
      const user = getUser(sub);
      if (!user) throw new UserError('That person no longer exists.', 404);
      db.run('UPDATE users SET blocked = 1 WHERE sub = ?', sub);
      db.run('DELETE FROM sessions WHERE sub = ?', sub);
      db.audit(actor, 'switched off access for', user.username);
      return locked(async () => {
        db.run("UPDATE profiles SET status = 'revoked', ended_at = ? WHERE sub = ? AND status IN ('active','expired')", Date.now(), sub);
        return finishRemoval();
      });
    },

    unblock: (sub, actor) => {
      const user = getUser(sub);
      if (!user) throw new UserError('That person no longer exists.', 404);
      db.run('UPDATE users SET blocked = 0 WHERE sub = ?', sub);
      db.audit(actor, 'switched on access for', user.username);
    },

    // Runs every minute: expires what is due, retries unfinished removals and
    // keeps the gateway status fresh.
    sweep: () => locked(async () => {
      const now = Date.now();
      // Issuing holds the lock throughout, so a pending row seen here was
      // abandoned by a crash and its owner never received a profile.
      db.run("UPDATE profiles SET status = 'failed', ended_at = ? WHERE status = 'pending'", now);
      for (const p of db.all("SELECT p.id, p.name, u.username FROM profiles p JOIN users u USING (sub) WHERE p.status = 'active' AND p.expires_at <= ?", now)) {
        end(p.id, 'expired');
        db.audit('Connect', 'expired', `${p.username}: ${p.name}`);
      }
      db.run("UPDATE profiles SET status = 'revoked' WHERE status = 'expired' AND expires_at <= ?", now - EXPIRED_GRACE_DAYS * DAY);
      db.run('DELETE FROM sessions WHERE expires_at <= ?', now);
      db.run('DELETE FROM audit WHERE at < ?', now - 365 * DAY);
      await livePeers();
      await removeEnded();
    }),
  };
}
