// Everything configurable comes from the environment. Any variable can also be
// supplied as NAME_FILE pointing at a file (Docker secrets).
import fs from 'node:fs';

function read(env, name, fallback) {
  const file = env[`${name}_FILE`];
  if (file) return fs.readFileSync(file, 'utf8').trim();
  return env[name]?.trim() || fallback;
}

export function loadConfig(env = process.env) {
  const get = (name, fallback) => read(env, name, fallback);
  const problems = [];
  const need = (name) => {
    const value = get(name);
    if (!value || value === 'REPLACE_ME') problems.push(name);
    return value;
  };
  const list = (value) => (value || '').split(',').map((s) => s.trim()).filter(Boolean);

  const cfg = {
    port: Number(get('PORT', '8080')),
    dbPath: get('DB_PATH', '/data/connect.db'),
    baseUrl: (need('PUBLIC_BASE_URL') || '').replace(/\/+$/, ''),
    oidc: {
      issuer: need('OIDC_ISSUER'),
      clientId: need('OIDC_CLIENT_ID'),
      clientSecret: need('OIDC_CLIENT_SECRET'),
      userGroup: need('OIDC_USER_GROUP'),
      adminGroup: need('OIDC_ADMIN_GROUP'),
    },
    unifi: {
      url: (need('UNIFI_URL') || '').replace(/\/+$/, ''),
      site: get('UNIFI_SITE', 'default'),
      server: need('UNIFI_WG_SERVER'),
      apiKey: get('UNIFI_API_KEY'),
      username: get('UNIFI_USERNAME'),
      password: get('UNIFI_PASSWORD'),
      fingerprint: get('UNIFI_TLS_FINGERPRINT'),
    },
    vpn: {
      endpointHost: need('WG_ENDPOINT_HOST'),
      endpointPort: get('WG_ENDPOINT_PORT'),
      homeRoutes: list(need('WG_HOME_ROUTES')),
      dns: list(get('WG_DNS')),
      homeSsids: list(get('WG_HOME_SSIDS')),
    },
  };
  if (!cfg.unifi.apiKey && !(cfg.unifi.username && cfg.unifi.password)) {
    problems.push('UNIFI_API_KEY (or UNIFI_USERNAME and UNIFI_PASSWORD)');
  }
  if (problems.length) throw new Error(`Missing configuration: ${problems.join(', ')}`);
  cfg.secure = cfg.baseUrl.startsWith('https://');
  return cfg;
}
