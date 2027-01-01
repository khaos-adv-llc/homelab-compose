// Guest passes: who may use the WiFi, until when, and on how many devices.
import crypto from 'node:crypto';
import { subnet } from './config.js';
import { UnifiError } from './unifi.js';

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const KEEP_MS = 30 * DAY;          // ended passes and their names are deleted after this
const SETTLE_MS = 60_000;          // how long the gateway may take to show a guest as let in
const WRONG_CODES = 10;            // per address, per window
const WINDOW_MS = 10 * MINUTE;
// No vowels, so no accidental words, and nothing that looks like something else.
const LETTERS = 'BCDFGHJKMNPQRTVWXZ';

export class UserError extends Error {
  constructor(message, status = 400) { super(message); this.status = status; }
}
// Shown to guests: `code` picks a message in their language, see i18n.js.
export class GuestError extends Error {
  constructor(code) { super(code); this.code = code; }
}

export const normaliseCode = (raw) => String(raw ?? '').toUpperCase().replace(/[^A-Z]/g, '').slice(0, 20);
export const showCode = (code) => `${code.slice(0, 4)}-${code.slice(4)}`;
const newCode = () => Array.from({ length: 8 }, () => LETTERS[crypto.randomInt(LETTERS.length)]).join('');

// The end of a day in Switzerland, for a date such as 2027-01-31.
export function endOfDay(date) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(date));
  const at = m && new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 23, 59, 59);
  if (!at || at.getMonth() !== Number(m[2]) - 1) throw new UserError('Choose a valid last day.');
  return at.getTime();
}

export function createPasses({ db, unifi, cfg, access, log = console, now = Date.now, waitMs = 8_000, stepMs = 1_000 }) {
  const isGuestAddress = subnet(cfg.guestSubnet);
  const letIn = new Map(); // mac -> time, until the gateway's own list catches up
  const wrong = new Map(); // address -> { since, count }

  // One change on the gateway at a time, so ending a pass and a guest joining
  // with it can't overtake each other.
  let queue = Promise.resolve();
  const locked = (work) => { const run = queue.then(work); queue = run.catch(() => {}); return run; };

  const device = (mac) => db.get(
    `SELECT d.mac, d.pass_id AS passId, p.expires_at AS expiresAt FROM devices d LEFT JOIN passes p ON p.id = d.pass_id WHERE d.mac = ?`, mac);
  const valid = (d) => Boolean(d?.passId && d.expiresAt > now());

  // The guest is whoever holds the address the request came from. The address
  // in UniFi's redirect could name any device, so it is ignored.
  const find = async (ip, options) => (await unifi.guests(options)).find((c) => c.ip === ip);

  async function wait(ip) {
    // A phone that has just joined is listed without an address for a few seconds.
    for (const until = now() + waitMs; ;) {
      const client = await find(ip, { fresh: true });
      if (client) return client;
      if (now() >= until) throw new GuestError('notfound');
      await new Promise((r) => { setTimeout(r, stepMs); });
    }
  }

  const online = (client) => client.authorized || now() - (letIn.get(client.mac) ?? -Infinity) < SETTLE_MS;

  function checkCode(ip, raw) {
    const entry = wrong.get(ip);
    const recent = entry && now() - entry.since < WINDOW_MS ? entry : { since: now(), count: 0 };
    if (recent.count >= WRONG_CODES) throw new GuestError('slow');
    const code = normaliseCode(raw);
    if (!code) throw new GuestError('empty');
    const pass = db.get('SELECT * FROM passes WHERE code = ?', code);
    if (pass && pass.expires_at > now()) return pass;
    wrong.delete(ip);
    wrong.set(ip, { since: recent.since, count: recent.count + 1 });
    if (wrong.size > 1000) wrong.delete(wrong.keys().next().value);
    throw new GuestError(pass ? 'ended' : 'wrong');
  }

  const authorize = async (mac, expiresAt) => {
    const { downMbps, upMbps } = access();
    await unifi.authorize(mac, { minutes: Math.max(1, Math.ceil((expiresAt - now()) / MINUTE)), downMbps, upMbps });
    letIn.set(mac, now());
  };

  async function takeOff(mac) {
    letIn.delete(mac);
    const client = (await unifi.guests({ fresh: true })).find((c) => c.mac === mac);
    try { await unifi.remove(mac); } catch (err) {
      // A gateway that no longer knows an absent device refuses; that is fine.
      if (client?.authorized || !(err instanceof UnifiError) || ![400, 404].includes(err.status)) throw err;
    }
    db.run('DELETE FROM devices WHERE mac = ?', mac);
  }

  const ended = () => db.all(
    'SELECT d.mac FROM devices d LEFT JOIN passes p ON p.id = d.pass_id WHERE p.id IS NULL OR p.expires_at <= ?', now());

  let health = { ok: null, checkedAt: null, error: null, guests: [] };
  async function sweep() {
    try {
      for (const { mac } of ended()) await locked(async () => { if (!valid(device(mac))) await takeOff(mac); });
      db.run('DELETE FROM passes WHERE expires_at < ?', now() - KEEP_MS);
      db.run('DELETE FROM audit WHERE at < ?', now() - KEEP_MS * 3);
      for (const [mac, at] of letIn) if (now() - at > SETTLE_MS) letIn.delete(mac);
      const guests = await unifi.guests({ fresh: true });
      const stamp = now();
      for (const g of guests) db.run('UPDATE devices SET last_at = ? WHERE mac = ?', stamp, g.mac);
      health = { ok: true, checkedAt: stamp, error: null, guests };
    } catch (err) {
      health = { ...health, ok: false, error: err.message };
      throw err;
    }
  }
  // After a change: try at once, and leave the rest to the next minute.
  const settle = async () => { try { await sweep(); return true; } catch (err) { log.error(`gateway: ${err.message}`); return false; } };

  function fields(input) {
    const name = String(input?.name ?? '').trim();
    if (!name || name.length > 60) throw new UserError('Give the pass a name of up to 60 characters.');
    const maxDevices = input?.maxDevices;
    if (!Number.isInteger(maxDevices) || maxDevices < 1 || maxDevices > 50) throw new UserError('The device limit must be a whole number from 1 to 50.');
    const expiresAt = endOfDay(input?.lastDay);
    if (expiresAt <= now()) throw new UserError('The last day has already passed.');
    if (expiresAt > now() + 400 * DAY) throw new UserError('A pass can last a year at most.');
    return { name, maxDevices, expiresAt };
  }
  const load = (id) => {
    const pass = db.get('SELECT * FROM passes WHERE id = ?', id);
    if (!pass) throw new UserError('That pass no longer exists.', 404);
    return pass;
  };

  return {
    isGuestAddress,
    health: () => health,
    waiting: () => ended().length,
    sweep,

    // away     not on the guest WiFi (the host looking in from the home network)
    // code     needs a pass
    // known    has a valid pass, but the gateway has let go of the device
    // online   nothing left to do
    async state(ip) {
      if (!isGuestAddress(ip)) return 'away';
      const client = await find(ip);
      if (!client) return 'code';
      if (online(client)) return 'online';
      return valid(device(client.mac)) ? 'known' : 'code';
    },

    async connect(ip, rawCode) {
      if (!isGuestAddress(ip)) throw new GuestError('away');
      // Check the code first: a wrong one should not cost eight seconds.
      const typed = normaliseCode(rawCode);
      const pass = typed ? checkCode(ip, typed) : null;
      const client = await wait(ip);
      await locked(async () => {
        const known = device(client.mac);
        if (!pass) {
          if (online(client)) return;
          if (!valid(known)) throw new GuestError('empty');
          await authorize(client.mac, known.expiresAt);
          return;
        }
        const current = db.get('SELECT * FROM passes WHERE id = ?', pass.id);
        if (!current || current.expires_at <= now()) throw new GuestError('ended');
        if (known?.passId !== pass.id) {
          const used = db.get('SELECT COUNT(*) AS n FROM devices WHERE pass_id = ?', pass.id).n;
          if (used >= current.max_devices) throw new GuestError('full');
        }
        await authorize(client.mac, current.expires_at);
        db.run(
          `INSERT INTO devices (mac, pass_id, name, first_at, last_at) VALUES (?, ?, ?, ?, ?)
           ON CONFLICT(mac) DO UPDATE SET pass_id = excluded.pass_id, name = excluded.name, last_at = excluded.last_at`,
          client.mac, pass.id, client.name, now(), now());
      });
    },

    list() {
      const here = new Map(health.guests.map((g) => [g.mac, g]));
      const devices = db.all('SELECT mac, pass_id AS passId, name, first_at AS firstAt, last_at AS lastAt FROM devices ORDER BY first_at');
      const known = new Set(devices.map((d) => d.mac));
      return {
        passes: db.all('SELECT * FROM passes ORDER BY expires_at, name').map((p) => ({
          id: p.id, name: p.name, code: showCode(p.code), maxDevices: p.max_devices, createdAt: p.created_at, expiresAt: p.expires_at,
          active: p.expires_at > now(),
          devices: devices.filter((d) => d.passId === p.id).map((d) => ({ ...d, here: here.has(d.mac) })),
        })),
        // Let in through UniFi itself. Listed, never touched.
        others: health.guests.filter((g) => g.authorized && !known.has(g.mac)).map((g) => ({ name: g.name, mac: g.mac })),
      };
    },

    create(input, actor) {
      const { name, maxDevices, expiresAt } = fields(input);
      const id = crypto.randomUUID();
      const code = newCode();
      db.run('INSERT INTO passes VALUES (?, ?, ?, ?, ?, ?)', id, name, code, maxDevices, now(), expiresAt);
      db.audit(actor, `created a pass for ${name}`);
      return { id, code: showCode(code) };
    },

    async update(id, input, actor) {
      const before = load(id);
      const { name, maxDevices, expiresAt } = fields(input);
      db.run('UPDATE passes SET name = ?, max_devices = ?, expires_at = ? WHERE id = ?', name, maxDevices, expiresAt, id);
      db.audit(actor, `changed the pass for ${name}`);
      if (expiresAt === before.expires_at) return true;
      // The gateway keeps its own end time per device. If this fails, the guest
      // only has to press Connect again when the old time runs out.
      try {
        for (const { mac } of db.all('SELECT mac FROM devices WHERE pass_id = ?', id)) {
          await locked(async () => { const d = device(mac); if (valid(d)) await authorize(mac, d.expiresAt); });
        }
        return true;
      } catch (err) { log.error(`gateway: ${err.message}`); return false; }
    },

    async end(id, actor) {
      const pass = load(id);
      if (pass.expires_at > now()) {
        db.run('UPDATE passes SET expires_at = ? WHERE id = ?', now(), id);
        db.audit(actor, `ended the pass for ${pass.name}`);
      } else {
        db.run('DELETE FROM passes WHERE id = ?', id);
        db.audit(actor, `deleted the pass for ${pass.name}`);
      }
      return settle();
    },

    async removeDevice(mac, actor) {
      const d = db.get('SELECT d.name, p.name AS pass FROM devices d LEFT JOIN passes p ON p.id = d.pass_id WHERE d.mac = ?', mac);
      if (!d) throw new UserError('That device is already gone.', 404);
      db.run('UPDATE devices SET pass_id = NULL WHERE mac = ?', mac);
      db.audit(actor, `removed a device from the pass for ${d.pass}`);
      return settle();
    },
  };
}
