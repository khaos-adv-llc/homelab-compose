// Runs the whole app against mocks: npm run dev, then open http://localhost:8080.
// DEV_USER=mia signs in as an ordinary user instead of an administrator.
import { loadConfig } from '../config.js';
import { start } from '../server.js';
import { mockOidc, mockUnifi } from './mocks.js';

const unifi = await mockUnifi();
const oidc = await mockOidc();
oidc.user = process.env.DEV_USER === 'mia'
  ? { sub: 'mia', preferred_username: 'mia', name: 'Mia Example', email: 'mia@example.test', groups: ['connect-users'] }
  : { sub: 'admin', preferred_username: 'admin', name: 'Alex Admin', email: 'alex@example.test', groups: ['connect-users', 'connect-admins'] };
const port = process.env.PORT || '8080';
start(loadConfig({
  PORT: port, DB_PATH: process.env.DB_PATH || ':memory:', PUBLIC_BASE_URL: `http://localhost:${port}`,
  OIDC_ISSUER: oidc.issuer, OIDC_CLIENT_ID: 'connect', OIDC_CLIENT_SECRET: 'mock', OIDC_USER_GROUP: 'connect-users', OIDC_ADMIN_GROUP: 'connect-admins',
  UNIFI_URL: unifi.url, UNIFI_WG_SERVER: 'Household VPN', UNIFI_API_KEY: 'test-key',
  WG_ENDPOINT_HOST: 'vpn.example.test', WG_HOME_ROUTES: '10.210.40.2/32', WG_HOME_SSIDS: process.env.WG_HOME_SSIDS ?? 'Example Home',
}));
