// Builds the files a device imports. Runs in the browser, because they contain
// the private key.

const esc = (s) => String(s).replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c]);

export function wgConfig(privateKey, t, route) {
  const routes = route === 'all' ? ['0.0.0.0/0', '::/0'] : t.homeRoutes;
  return [
    '[Interface]', `PrivateKey = ${privateKey}`, `Address = ${t.address}`,
    ...(t.dns.length ? [`DNS = ${t.dns.join(', ')}`] : []),
    '', '[Peer]', `PublicKey = ${t.serverPublicKey}`, `AllowedIPs = ${routes.join(', ')}`, `Endpoint = ${t.endpoint}`, '',
  ].join('\n');
}

// WireGuard allows 15 characters in a tunnel name.
export function tunnelName(name) {
  const slug = name.normalize('NFKD').replace(/['’\u0300-\u036f]/g, '').replace(/[^A-Za-z0-9]+/g, '-').replace(/^-|-$/g, '').toLowerCase().slice(0, 10).replace(/-$/, '');
  return `home-${slug || 'vpn'}`;
}

// An Apple configuration profile: the only WireGuard import that can carry
// on-demand rules. Format: MOBILECONFIG.md in WireGuard/wireguard-apple.
export function appleProfile({ name, platform, config, endpoint, homeSsids, uuid = () => crypto.randomUUID() }) {
  const mac = platform === 'mac';
  const tunnel = tunnelName(name);
  // From the device name, which Replace keys keeps: installing the new profile
  // then overwrites the old one instead of sitting beside it.
  const id = `connect.wireguard.${[...new TextEncoder().encode(name)].map((b) => b.toString(16).padStart(2, '0')).join('')}`;
  const rule = (action, type, ssids) => `<dict><key>Action</key><string>${action}</string><key>InterfaceTypeMatch</key><string>${type}</string>${
    ssids ? `<key>SSIDMatch</key><array>${ssids.map((s) => `<string>${esc(s)}</string>`).join('')}</array>` : ''}</dict>`;
  // WireGuard only understands exactly these three rules (see its
  // ActivateOnDemandOption.swift). A Mac on Ethernet is most likely docked at
  // home, and a cable has no network name to tell, so it stays off there.
  const rules = [
    rule('Disconnect', 'WiFi', homeSsids),
    rule('Connect', 'WiFi'),
    mac ? rule('Disconnect', 'Ethernet') : rule('Connect', 'Cellular'),
  ];
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
<key>PayloadDisplayName</key><string>Home VPN (${esc(name)})</string>
<key>PayloadType</key><string>Configuration</string>
<key>PayloadVersion</key><integer>1</integer>
<key>PayloadIdentifier</key><string>${id}</string>
<key>PayloadUUID</key><string>${uuid()}</string>
<key>PayloadContent</key>
<array>
<dict>
<key>PayloadDisplayName</key><string>VPN</string>
<key>PayloadType</key><string>com.apple.vpn.managed</string>
<key>PayloadVersion</key><integer>1</integer>
<key>PayloadIdentifier</key><string>${id}.tunnel</string>
<key>PayloadUUID</key><string>${uuid()}</string>
<key>UserDefinedName</key><string>${tunnel}</string>
<key>VPNType</key><string>VPN</string>
<key>VPNSubType</key><string>com.wireguard.${mac ? 'macos' : 'ios'}</string>
<key>VendorConfig</key>
<dict><key>WgQuickConfig</key><string>${esc(config)}</string></dict>
<key>VPN</key>
<dict>
<key>RemoteAddress</key><string>${esc(endpoint)}</string>
<key>AuthenticationMethod</key><string>Password</string>
<key>OnDemandEnabled</key><integer>1</integer>
<key>OnDemandRules</key>
<array>
${rules.join('\n')}
</array>
</dict>
</dict>
</array>
</dict>
</plist>
`;
}
