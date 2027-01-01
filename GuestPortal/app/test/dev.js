// Runs the whole app against a fake gateway and login, with live weather and
// timetables: npm run dev. This computer plays a phone that has just joined the
// guest WiFi.
import { loadConfig } from '../config.js';
import { start } from '../server.js';
import { mockHome, mockOidc, mockUnifi } from './mocks.js';

const unifi = await mockUnifi();
unifi.join('127.0.0.1', '02:00:00:00:00:01', { hostname: 'This computer' });
const oidc = await mockOidc();
oidc.user = { sub: 'admin', preferred_username: 'admin', name: 'Alex Admin', groups: ['guest-admins'] };
const home = await mockHome();
const admin = process.env.ADMIN_PORT || '8080';
const guest = process.env.GUEST_PORT || '8081';
const cfg = loadConfig({
  ADMIN_PORT: admin, GUEST_LISTEN: guest, DB_PATH: process.env.DB_PATH || ':memory:', ADMIN_BASE_URL: `http://localhost:${admin}`, GUEST_URL: 'http://wifi.example.test',
  GUEST_SUBNET: '127.0.0.0/8', OIDC_ISSUER: oidc.issuer, OIDC_CLIENT_ID: 'guests', OIDC_CLIENT_SECRET: 'mock', OIDC_ADMIN_GROUP: 'guest-admins',
  HOMEASSISTANT_URL: home.url, HOMEASSISTANT_TOKEN: 'ha-token', UNIFI_URL: unifi.url, UNIFI_API_KEY: 'test-key', GUEST_WIFI_NAME: 'Example Guest WiFi', GUEST_HOME_STOP: process.env.GUEST_HOME_STOP,
});
const { passes, content } = start(cfg);
content.save('lamp', { lamp: { ...content.settings().lamp, show: true, entity: 'light.couch', hold: 'input_boolean.override' } }, 'dev');
const { code } = passes.create({ name: 'Anna and Tom', lastDay: new Date(Date.now() + 3 * 86_400_000).toISOString().slice(0, 10), maxDevices: 4 }, 'dev');
console.log(`\nGuest page: http://127.0.0.1:${guest}   code: ${code}\nAdmin page: http://localhost:${admin}\n`);
