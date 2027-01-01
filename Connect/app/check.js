// Read-only test of the gateway settings: `docker exec connect node check.js`.
// Lists the WireGuard server and its peers; changes nothing.
import { loadConfig } from './config.js';
import { createUnifi } from './unifi.js';

try {
  const cfg = loadConfig();
  const unifi = createUnifi(cfg.unifi);
  const server = await unifi.getServer();
  const peers = await unifi.listPeers();
  console.log(`Signed in to ${cfg.unifi.url} with ${cfg.unifi.apiKey ? 'an API key' : 'a username and password'}`);
  console.log(`Server:    ${server.name} (${server.enabled ? 'on' : 'OFF'}), subnet ${server.subnet}`);
  console.log(`Endpoint:  ${cfg.vpn.endpointHost}:${cfg.vpn.endpointPort || server.port || '51820 (assumed: the gateway reported no port)'}`);
  console.log(`DNS:       ${(cfg.vpn.dns.length ? cfg.vpn.dns : server.dns).join(', ') || 'none'}`);
  console.log(`Home-only: ${cfg.vpn.homeRoutes.join(', ')}`);
  console.log(`Home Wi-Fi: ${cfg.vpn.homeSsids.join(', ') || 'not set, so no automatic connection'}`);
  console.log(`Peers:     ${peers.length}`);
  for (const p of peers) console.log(`  ${p.ip}  ${p.name}`);
} catch (err) {
  console.error(`Failed: ${err.message}`);
  process.exitCode = 1;
}
