// The guest-facing half, in a container of its own. It holds the portal's own
// address on the home network, has no secrets, and can reach nothing but the
// app's socket. All it does is pass requests on and say who sent them.
import http from 'node:http';
import net from 'node:net';
import { pipeline } from 'node:stream';
import { pathToFileURL } from 'node:url';

const plain = (address) => (address || '').replace(/^::ffff:/, '');
const IDLE_MS = 60_000;
const MAX_OPEN = 500;

export function createDoor(socketPath) {
  const server = http.createServer((req, res) => {
    const up = http.request({
      socketPath, agent: false, method: req.method, path: req.url, timeout: 30_000,
      // Overwrites whatever the guest sent under that name.
      headers: { ...req.headers, connection: 'close', 'x-forwarded-for': plain(req.socket.remoteAddress) },
    }, (answer) => {
      const { connection, 'keep-alive': _, ...headers } = answer.headers;
      res.writeHead(answer.statusCode, headers);
      answer.pipe(res);
      answer.on('error', () => res.destroy());
    });
    up.on('timeout', () => up.destroy(new Error('timeout')));
    up.on('error', () => {
      if (res.headersSent) { res.destroy(); return; }
      res.writeHead(502, { 'content-type': 'text/plain; charset=utf-8', 'retry-after': '5' });
      res.end('Starting up. Try again in a few seconds.');
    });
    res.on('close', () => up.destroy());
    req.pipe(up);
  });
  server.requestTimeout = 20_000;
  return server;
}

// HTTPS stays closed to this container: it says who is calling, then passes the
// encrypted bytes on as they are. tls.js reads that line.
export function createTlsDoor(socketPath) {
  const server = net.createServer((guest) => {
    const up = net.connect(socketPath);
    up.write(`${plain(guest.remoteAddress)}\n`);
    guest.setTimeout(IDLE_MS, () => guest.destroy());
    pipeline(guest, up, () => {});
    pipeline(up, guest, () => {});
  });
  server.maxConnections = MAX_OPEN;
  return server;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const server = createDoor(process.env.GUEST_LISTEN || '/door/guest.sock').listen(80, () => console.log('Door open on :80'));
  createTlsDoor(process.env.GUEST_TLS_LISTEN || '/door/guest-tls.sock').listen(443, () => console.log('Door open on :443'));
  for (const signal of ['SIGTERM', 'SIGINT']) process.once(signal, () => { server.close(() => process.exit(0)); server.closeIdleConnections(); });
}
