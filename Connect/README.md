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
Manage. An expired device is taken off the gateway, and renewing within 30 days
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

- `connect.valdeze.ch`: add a public DNS record like the one for `meals`.
  Without it, the `*.valdeze.ch` wildcard sends visitors to a LAN address.
- `CONNECT_WG_ENDPOINT_HOST`: a name that resolves to your home's public IP, not
  proxied by Cloudflare and not covered by the wildcard. This can't go through
  Pangolin.

### 5. Before merging to `main`

Put the four values from `.env.example` in Infisical under `/Connect`. The hourly
render includes Connect once this is merged.

### 6. Deploy

1. Run `render-env.sh Connect`, or add an Arcane provider for it.
2. Deploy the stack from Arcane. The image builds from `main`, so this only
   works after merging. The `connect-setup` job prepares `/docker/Connect/data`
   on each deploy and then exits, so there is no folder to create by hand.
3. Check the gateway settings. This only reads:

   ```bash
   docker exec connect node check.js
   ```

4. In Pangolin, add the resource `connect.valdeze.ch` → `connect`, port `8080`,
   HTTP. Turn off Pangolin's own login for it, or people have to sign in twice.
5. Add a test device, and confirm it appears in UniFi and connects from mobile
   data. Remove it and confirm that it's gone.
6. Add a Duplicati job for `/source/connect/data`.

## How it stays safe

- **Private keys never reach the server.** The browser makes them; Connect only
  receives the public half. A lost profile can't be recovered, only replaced.
- **It only deletes what it created**, matched by public key. Clients added by
  hand in UniFi are listed under Manage and left alone.
- **Removals survive outages.** They are recorded first and retried every minute
  until the gateway confirms. Manage shows anything still waiting.
- **The client's route list isn't a security boundary.** Anyone can edit their
  own profile, so the firewall rules above are what limits access.
- **Its credentials are environment variables**, because that is what both
  `render-env.sh` and Arcane's Infisical provider supply, so they show in
  `docker inspect`. To use Docker secret files, set `UNIFI_API_KEY_FILE` and
  `OIDC_CLIENT_SECRET_FILE` instead.

## Changing it

UniFi doesn't document the API for VPN clients, so a Network update could break
it. Connect then shows the error under Manage and refuses changes; existing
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
