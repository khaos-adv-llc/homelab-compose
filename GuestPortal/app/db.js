// Local state. Pass codes are kept readable on purpose, so the host can look one
// up and send it again; they open the guest WiFi and nothing else.
//
// devices   one row per MAC address that used a pass. A device whose pass has
//           ended is work for the sweeper in passes.js until the gateway
//           confirms it is off, which is what makes ending a pass survive a
//           crash or an unreachable gateway.
import { DatabaseSync } from 'node:sqlite';

export function openDb(path) {
  const db = new DatabaseSync(path);
  db.exec(`
    PRAGMA foreign_keys = ON;
    PRAGMA busy_timeout = 5000;
    CREATE TABLE IF NOT EXISTS passes (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      code TEXT NOT NULL UNIQUE,
      max_devices INTEGER NOT NULL,
      created_at INTEGER NOT NULL,
      expires_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS devices (
      mac TEXT PRIMARY KEY,
      pass_id TEXT REFERENCES passes(id) ON DELETE SET NULL,
      name TEXT NOT NULL,
      first_at INTEGER NOT NULL,
      last_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS devices_pass ON devices(pass_id);
    CREATE TABLE IF NOT EXISTS places (
      id TEXT PRIMARY KEY,
      position INTEGER NOT NULL,
      data TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS sessions (
      id_hash TEXT PRIMARY KEY,
      username TEXT NOT NULL,
      expires_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS audit (
      id INTEGER PRIMARY KEY,
      at INTEGER NOT NULL,
      actor TEXT NOT NULL,
      action TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
  `);
  const cache = new Map();
  const stmt = (sql) => {
    if (!cache.has(sql)) cache.set(sql, db.prepare(sql));
    return cache.get(sql);
  };
  const api = {
    get: (sql, ...args) => stmt(sql).get(...args),
    all: (sql, ...args) => stmt(sql).all(...args),
    run: (sql, ...args) => stmt(sql).run(...args),
    tx(work) {
      db.exec('BEGIN IMMEDIATE');
      try { const out = work(); db.exec('COMMIT'); return out; } catch (err) { db.exec('ROLLBACK'); throw err; }
    },
    audit: (actor, action) => api.run('INSERT INTO audit (at, actor, action) VALUES (?, ?, ?)', Date.now(), actor, action),
    setting(key, fallback) {
      const row = api.get('SELECT value FROM settings WHERE key = ?', key);
      return row ? JSON.parse(row.value) : fallback;
    },
    setSetting: (key, value) => api.run(
      'INSERT INTO settings VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value', key, JSON.stringify(value)),
    close: () => db.close(),
  };
  return api;
}
