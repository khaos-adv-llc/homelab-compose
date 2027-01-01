// Reads the gateway settings this app depends on. Changes nothing.
//   docker exec guest-portal node check.js
import { loadConfig, subnet } from './config.js';
import { createUnifi } from './unifi.js';

try {
  const cfg = loadConfig();
  const guests = await createUnifi(cfg.unifi).guests();
  const inside = subnet(cfg.guestSubnet);
  console.log(`OK: signed in to ${cfg.unifi.url}. ${guests.length} guest ${guests.length === 1 ? 'device' : 'devices'} on the WiFi now.`);
  const strays = guests.filter((g) => g.ip && !inside(g.ip));
  if (strays.length) { console.error(`PROBLEM: ${strays.length} of them have an address outside GUEST_SUBNET (${cfg.guestSubnet}), for example ${strays[0].ip}.`); process.exitCode = 1; }
  if (!guests.length) console.log('Join the guest WiFi with a phone and run this again to check GUEST_SUBNET as well.');
} catch (err) { console.error(`PROBLEM: ${err.message}`); process.exitCode = 1; }
