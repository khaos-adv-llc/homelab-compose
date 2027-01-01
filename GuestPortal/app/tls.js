// HTTPS for the guide. door.js passes encrypted connections through unopened, so
// the key stays out of the one container guests can reach. Ahead of each comes a
// line with the visitor's address, which the encryption would otherwise hide.
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import tls from 'node:tls';

const HELLO_MS = 10_000;

// Reads the certificate again whenever its file changes. `ready` is false
// without a valid one, and the guide then stays on plain HTTP.
export function createCertificate({ cert, key }, log = console) {
  let now = { context: null, until: null, raw: '' };
  let said;
  const say = (message, bad) => { if (message !== said) (bad ? log.error : log.log).call(log, `HTTPS: ${message}`); said = message; };
  function reload() {
    try {
      const raw = fs.readFileSync(cert, 'utf8') + fs.readFileSync(key, 'utf8');
      if (raw !== now.raw) {
        const pem = fs.readFileSync(cert);
        // Throws if the two don't belong together, as halfway through a renewal.
        const context = tls.createSecureContext({ cert: pem, key: fs.readFileSync(key), minVersion: 'TLSv1.2' });
        now = { context, until: Date.parse(new crypto.X509Certificate(pem).validTo), raw };
      }
      if (ready()) say(`certificate valid until ${new Date(now.until).toISOString().slice(0, 10)}`);
      else say('the certificate has expired', true);
    } catch (err) {
      if (!ready()) say(`no usable certificate yet (${err.code || err.message})`, true);
    }
  }
  const ready = () => Boolean(now.context) && now.until > Date.now();
  reload();
  return { reload, ready, context: () => now.context, until: () => (now.context ? now.until : null) };
}

// A web server for what door.js passes on. `guestIp` on the connection is the
// visitor's address; nothing the visitor sends can change it.
export function createTlsServer(app, certificate) {
  const web = http.createServer(app);
  const open = new Set();
  const server = net.createServer((raw) => {
    open.add(raw);
    raw.on('close', () => open.delete(raw));
    raw.on('error', () => raw.destroy());
    if (!certificate.ready()) { raw.destroy(); return; }
    const timer = setTimeout(() => raw.destroy(), HELLO_MS);
    raw.on('close', () => clearTimeout(timer));
    let head = Buffer.alloc(0);
    const read = () => {
      for (let chunk; (chunk = raw.read()) !== null;) {
        head = Buffer.concat([head, chunk]);
        const end = head.indexOf(10);
        if (end < 0 && head.length < 64) continue;
        raw.off('readable', read);
        const ip = head.subarray(0, Math.max(end, 0)).toString('latin1');
        if (!net.isIP(ip)) { raw.destroy(); return; }
        if (end + 1 < head.length) raw.unshift(head.subarray(end + 1));
        const secure = new tls.TLSSocket(raw, { isServer: true, secureContext: certificate.context() });
        secure.guestIp = ip;
        secure.on('error', () => secure.destroy());
        secure.once('secure', () => { clearTimeout(timer); web.emit('connection', secure); });
        return;
      }
    };
    raw.on('readable', read);
  });
  // Called on the way out. Browsers reconnect by themselves.
  server.closeIdleConnections = () => { for (const raw of open) raw.destroy(); };
  return server;
}
