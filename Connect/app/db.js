// Local state. There are never any private keys in here: they are generated in
// the visitor's browser and only the public half is sent to this app.
//
// profiles.status    pending | active | expired | revoked | failed
// profiles.removed   1 once the peer is confirmed absent from the gateway. Any
//                    row that is not active and not yet removed is work for
//                    the sweeper, which is what makes revocation survive a
//                    crash or an unreachable gateway.
import { DatabaseSync } from 'node:sqlite';

export function openDb(path) {
  const db = new DatabaseSync(path);
  db.exec(`
    PRAGMA foreign_keys = ON;
    PRAGMA busy_timeout = 5000;
    CREATE TABLE IF NOT EXISTS users (
      sub TEXT PRIMARY KEY,
      username TEXT NOT NULL,
      name TEXT NOT NULL,
      email TEXT,
      blocked INTEGER NOT NULL DEFAULT 0,
      max_devices INTEGER,
      last_login INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS profiles (
      id TEXT PRIMARY KEY,
      sub TEXT NOT NULL REFERENCES users(sub),
      name TEXT NOT NULL,
      platform TEXT NOT NULL,
      public_key TEXT NOT NULL UNIQUE,
      ip TEXT NOT NULL,
      status TEXT NOT NULL,
      removed INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL,
      expires_at INTEGER NOT NULL,
      ended_at INTEGER
    );
    CREATE INDEX IF NOT EXISTS profiles_sub ON profiles(sub);
    CREATE TABLE IF NOT EXISTS sessions (
      id_hash TEXT PRIMARY KEY,
      sub TEXT NOT NULL REFERENCES users(sub),
      admin INTEGER NOT NULL,
      expires_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS audit (
      id INTEGER PRIMARY KEY,
      at INTEGER NOT NULL,
      actor TEXT NOT NULL,
      action TEXT NOT NULL,
      target TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
  `);
  const cache = new Map();
  const stmt = (sql) => {
    if (!cache.has(sql)) cache.set(sql, db.prepare(sql));
    return cache.get(sql);
  };
  return {
    get: (sql, ...args) => stmt(sql).get(...args),
    all: (sql, ...args) => stmt(sql).all(...args),
    run: (sql, ...args) => stmt(sql).run(...args),
    audit: (actor, action, target) =>
      stmt('INSERT INTO audit (at, actor, action, target) VALUES (?, ?, ?, ?)').run(Date.now(), actor, action, target),
    setting: (key, fallback) => stmt('SELECT value FROM settings WHERE key = ?').get(key)?.value ?? fallback,
    setSetting: (key, value) =>
      stmt('INSERT INTO settings VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, String(value)),
    close: () => db.close(),
  };
}
