// Everything configurable comes from the environment. Any variable can also be
// supplied as NAME_FILE pointing at a file (Docker secrets). What the host
// changes day to day lives in the admin page instead; see content.js.
import fs from 'node:fs';
import net from 'node:net';

// Dates here are always Swiss dates, wherever the container thinks it is.
process.env.TZ = 'Europe/Zurich';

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

  const cfg = {
    // The socket door.js passes guests through. A port number also works, and is
    // what the tests and dev.js use.
    guestListen: get('GUEST_LISTEN', '/door/guest.sock'),
    // HTTPS for the guide, if there is a certificate for it. See tls.js.
    guestTls: get('GUEST_TLS_CERT') ? { listen: get('GUEST_TLS_LISTEN', '/door/guest-tls.sock'), cert: get('GUEST_TLS_CERT'), key: get('GUEST_TLS_KEY') } : null,
    adminPort: Number(get('ADMIN_PORT', '8080')),
    dbPath: get('DB_PATH', '/data/guests.db'),
    baseUrl: (need('ADMIN_BASE_URL') || '').replace(/\/+$/, ''),
    guestUrl: (need('GUEST_URL') || '').replace(/\/+$/, ''),
    guestSubnet: need('GUEST_SUBNET'),
    oidc: {
      issuer: need('OIDC_ISSUER'),
      clientId: need('OIDC_CLIENT_ID'),
      clientSecret: need('OIDC_CLIENT_SECRET'),
      adminGroup: need('OIDC_ADMIN_GROUP'),
    },
    unifi: {
      url: (need('UNIFI_URL') || '').replace(/\/+$/, ''),
      site: get('UNIFI_SITE', 'default'),
      apiKey: get('UNIFI_API_KEY'),
      username: get('UNIFI_USERNAME'),
      password: get('UNIFI_PASSWORD'),
      fingerprint: get('UNIFI_TLS_FINGERPRINT'),
    },
    weather: { lat: get('WEATHER_LAT', '47.39'), lon: get('WEATHER_LON', '8.05') },
    // Without a token there is no lamp, and everything else works as usual.
    homeAssistant: get('HOMEASSISTANT_TOKEN') ? { url: get('HOMEASSISTANT_URL', 'http://host.docker.internal:8123').replace(/\/+$/, ''), token: get('HOMEASSISTANT_TOKEN') } : null,
    wifiName: get('GUEST_WIFI_NAME', 'Guest WiFi'),
    homeStop: null,
  };

  // "8502996 Aarau, Bahnhof": the stop's number, then its name.
  const stop = get('GUEST_HOME_STOP', '8502996 Aarau, Bahnhof').match(/^(\d{7})\s+(.{2,80})$/);
  if (stop) cfg.homeStop = { id: stop[1], name: stop[2] }; else problems.push('GUEST_HOME_STOP (number, space, name)');
  if (!cfg.unifi.apiKey && !(cfg.unifi.username && cfg.unifi.password)) {
    problems.push('UNIFI_API_KEY (or UNIFI_USERNAME and UNIFI_PASSWORD)');
  }
  if (cfg.guestTls && !cfg.guestTls.key) problems.push('GUEST_TLS_KEY');
  try { subnet(cfg.guestSubnet); } catch { problems.push('GUEST_SUBNET (such as 10.0.0.0/24)'); }
  if (problems.length) throw new Error(`Missing or invalid configuration: ${problems.join(', ')}`);
  if (/^\d+$/.test(cfg.guestListen)) cfg.guestListen = Number(cfg.guestListen);
  cfg.secure = cfg.baseUrl.startsWith('https://');
  return cfg;
}

// Returns a function that says whether an IPv4 address is inside the subnet.
export function subnet(cidr) {
  const [address, bits] = String(cidr).split('/');
  if (!net.isIPv4(address) || !/^\d{1,2}$/.test(bits || '') || Number(bits) > 32) throw new Error('not a subnet');
  const list = new net.BlockList();
  list.addSubnet(address, Number(bits), 'ipv4');
  return (ip) => net.isIPv4(ip) && list.check(ip, 'ipv4');
}
