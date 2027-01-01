# Connect

`connect.valdeze.ch`: people sign in with Authentik and set up WireGuard on
their own devices. Administrators see every device and person, and can remove
or renew any of them. The code is in [`app/`](./app).

| Word in the app | What happens |
|---|---|
| Add a device | Creates a client on the UniFi WireGuard server and shows the profile once, as a QR code and a file |
| Renew | Moves the expiry date. Same keys, so nothing changes on the device |
| Replace keys | New profile for the same device; the old one stops working |
| Remove | Deletes the client from UniFi |
| Switch off access | Removes all of someone's devices and blocks their sign-in here |

Devices expire after 90 days and people can have 5; both can be changed under
Settings. An expired device is taken off the gateway, and renewing within 30 days
brings it back unchanged. Renewing needs an Authentik login, so someone you
remove from Authentik loses access at the next expiry. **To cut someone off at
once, use Switch off access too**: disabling them in Authentik alone doesn't
remove devices they already have.

## Setup

### 1. Give it its own VPN server

**Don't point this at the existing "WireGuard VPN Server".** The firewall rules
`VPN trusted sources -> Internal` and `-> Management` allow everything from
`10.200.200.0/24`, so each person you let in would reach every port on Internal
and the Management network.

In UniFi, under Settings → VPN → VPN Server, create a second WireGuard server:

- Name: `Household VPN` (must match `UNIFI_WG_SERVER`)
- Port: an unused one, such as `51822`
- Subnet: `10.200.201.0/24`
- DNS: `10.210.40.2`

As of January 2027 the firewall already keeps a new VPN subnet out of Internal
(except AdGuard DNS), Management, Guest and the IoT networks, and lets it out to
the internet. The router itself and other VPN clients are open to it. Add these
rules for source `10.200.201.0/24`:

- **Allow** VPN → Internal, `10.210.40.2`, TCP 443. Place it above that block
  rule. This is what makes `*.valdeze.ch` work.
- **Block** VPN → Gateway, TCP 22 and 443, so they can't open the router's own
  login page.
- **Block** VPN → VPN, so they can't reach your own VPN clients.

Then check that the `Allow WireGuard VPNs` rule (External → Gateway) includes the
new port. UniFi appears to maintain that rule itself. If the port isn't there,
allow it.

AdGuard has its own list. Under Settings → DNS settings → Access settings, add
`10.200.201.0/24` to **Allowed clients**. Without it the tunnel connects but no
name resolves, because AdGuard ignores clients that aren't listed.

To give people everything you can reach instead, skip this section and set
`UNIFI_WG_SERVER: WireGuard VPN Server`, with the networks they need in
`WG_HOME_ROUTES`.

### 2. UniFi credential

Create a separate local admin on the gateway for Connect and create its API key
there. UniFi has no role limited to VPN clients, so this key can change other
network settings: treat it like an admin password.

Connect reaches the gateway at `portal.valdeze.ch` and checks its signed
certificate. If that certificate lapses, Connect refuses changes until it is
renewed; existing devices keep working. For a gateway with a self-signed
certificate, set `UNIFI_TLS_FINGERPRINT` to its SHA-256 fingerprint instead.

If the key is refused for VPN clients, set `UNIFI_USERNAME` and
`UNIFI_PASSWORD` in the compose file instead of `UNIFI_API_KEY`.

### 3. Authentik

1. Create an OAuth2/OIDC provider: confidential client, redirect URI
   `https://connect.valdeze.ch/auth/callback` (strict), scopes `openid`,
   `profile` and `email`, with a signing key selected.
2. Create an application with the slug `connect` that uses it.
3. Create the groups `connect-users` and `connect-admins`. Nobody gets in
   without one of them.

### 4. Names

- `connect.valdeze.ch`: add the public DNS record Pangolin shows for the resource.
  Without it, the `*.valdeze.ch` wildcard sends visitors to a LAN address.
- `CONNECT_WG_ENDPOINT_HOST`: a name that resolves to your home's public IP, not
  proxied by Cloudflare and not covered by the wildcard. This can't go through
  Pangolin.

### 5. Before merging to `main`

Put the values from `.env.example` in Infisical under `/Connect`. The hourly
render includes Connect once this is merged.

`CONNECT_HOME_SSIDS` is optional; see [Connecting automatically](#connecting-automatically).

### 6. Deploy

1. Run `render-env.sh Connect`, or add an Arcane provider for it.
2. Deploy the stack from Arcane. The image builds from `main`, so this only
   works after merging. The `connect-setup` job prepares `/docker/Connect/data`
   on each deploy and then exits, so there is no folder to create by hand.

   If the first Git Sync fails with "a project or directory with that name
   already exists", Duplicati was probably redeployed first: it mounts
   `/docker/Connect/data`, so Docker created the empty folder. Remove it, sync
   again, and run `docker restart duplicati` once Connect is up. `rmdir` refuses
   if there is anything inside:

   ```bash
   sudo rmdir /docker/Connect/data /docker/Connect
   ```

3. Check the gateway settings. This only reads:

   ```bash
   docker exec connect node check.js
   ```

4. In Pangolin, add the resource `connect.valdeze.ch` → `connect`, port `8080`,
   HTTP. Turn off Pangolin's own login for it, or people have to sign in twice.
5. Add a test device, and confirm it appears in UniFi and connects from mobile
   data. Remove it and confirm that it's gone.
6. Add a Duplicati job for `/source/connect/data`.

## Connecting automatically

Set `CONNECT_HOME_SSIDS` in Infisical to your home Wi-Fi name, or several
separated by commas, and redeploy. People adding an iPhone, iPad or Mac can then
choose **Automatically**: the tunnel turns on away from home and off on that
Wi-Fi. On a Mac this covers Wi-Fi only, and the tunnel stays off on Ethernet.

- It comes as an Apple configuration profile, because WireGuard's own files and
  QR codes can't carry these rules. Open it on the device itself. Apple marks it
  as not signed, which is expected.
- To remove it, delete the profile in the device's settings as well as in
  Connect. Otherwise the device keeps trying to use a tunnel that no longer works.
- Devices already set up don't change. In WireGuard, edit the tunnel and set
  On-Demand there, or use Replace keys. After Replace keys, delete the old tunnel
  if it came from a QR code or `.conf` file.
- WireGuard for Android and Windows has no such setting, so the choice isn't
  shown there.

## How it stays safe

- **Private keys never reach the server.** The browser makes them; Connect only
  receives the public half. A lost profile can't be recovered, only replaced.
- **It only deletes what it created**, matched by public key. Clients added by
  hand in UniFi are listed under All devices and left alone.
- **Removals survive outages.** They are recorded first and retried every minute
  until the gateway confirms. All devices shows anything still waiting.
- **The client's route list isn't a security boundary.** Anyone can edit their
  own profile, so the firewall rules above are what limits access.
- **Its credentials are environment variables**, because that is what both
  `render-env.sh` and Arcane's Infisical provider supply, so they show in
  `docker inspect`. To use Docker secret files, set `UNIFI_API_KEY_FILE` and
  `OIDC_CLIENT_SECRET_FILE` instead.

## Changing it

UniFi doesn't document the API for VPN clients, so a Network update could break
it. Connect then shows administrators the error and refuses changes; existing
devices keep working.

```bash
cd Connect/app && npm install && npm test
```

`npm run dev` runs the whole app at `http://localhost:8080` with a fake gateway
and login. After changing anything in `app/`, raise the image tag in
`docker-compose.yml`, or the old image stays in use. Raise it every month or so
anyway to pick up Node security updates.

Don’t change `UNIFI_WG_SERVER` while devices exist: Connect refuses all changes
on a different server until you switch back and remove them.
