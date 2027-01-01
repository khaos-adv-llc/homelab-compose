# GuestPortal

Sign-in page for the guest WiFi. Guests enter a code you send them and get online,
then see the week's weather, the next buses, train tickets and things to do in
Aarau, in English, German, French or Italian depending on their device.

You manage it at `wifi-admin.valdeze.ch`:

| Page | What it's for |
|---|---|
| Guests | Create a guest pass, copy a ready-made message with the code, see and remove devices, end a pass early |
| Guest page | Heading, a message for today, house notes, your contact details, in four languages |
| Things to do | Places, their order, opening days and seasons |
| Travel | Your bus stop, popular destinations, Saver Day Pass prices |
| Lamp | Which Home Assistant lamp guests can control, and what it's called |
| Settings | Defaults for new passes, and a speed limit |

A pass has a code, a last day and a device limit. At the end of that day its
devices are disconnected and the code stops working.

## How it fits together

```
guest phone ── http, https ──> guest-door (10.210.40.10) ── socket ──> guest-portal ──> UniFi
you ── https ──> Traefik ─────────────────────────────────────────────> guest-portal:8080
```

UniFi can only send guests to port 80 of an IP address. On the Docker host that
port is Traefik, with every other service behind it, so the portal has an address
of its own. A container with its own address can't talk to the host it runs on, and
the portal needs Authentik there. So a small second container, the door, holds the
address. It has no secrets and no access to the other containers' networks.

Signing in is plain HTTP, because that's how UniFi sends guests here. The guide they
come back to is `https://wifi.valdeze.ch`; over HTTP, Safari warns everyone who uses
iCloud Private Relay. `guest-cert` gets a certificate for that one name, using the
Cloudflare token Traefik already has in `/docker/Traefik/secrets`, and renews it. The
door passes encrypted traffic through unopened, so the key isn't in the container
guests reach. Without a valid certificate the guide goes back to HTTP, signing in
carries on, and the Guests page says so.

## Setup

Do these in order. Guests aren't affected until step 6.

### 1. Reserve the address

`10.210.40.10` was free on 1 January 2027, but UniFi's DHCP range covers the whole
network and could hand it out. In UniFi, reserve it for the MAC address
`02:42:0a:d2:28:0a`. If UniFi only lets you do that for a device it has seen, do it
right after step 5.

To use another address, change `ipv4_address` in `docker-compose.yml`.

### 2. Authentik

1. Create an OAuth2/OIDC provider: confidential client, redirect URI
   `https://wifi-admin.valdeze.ch/auth/callback` (strict), scopes `openid`,
   `profile` and `email`, with a signing key selected.
2. Create an application with the slug `guests` that uses it.
3. Create the group `guest-admins` and add yourself.

### 3. DNS

Add a public DNS record: `wifi.valdeze.ch`, type A, `10.210.40.10`, **DNS only**
(not proxied). Without it the `*.valdeze.ch` wildcard sends guests to Traefik.
`wifi-admin.valdeze.ch` needs nothing; the wildcard is right for it.

### 4. Secrets

Put the `GUEST_PORTAL_…` values from `.env.example` in Infisical under
`/GuestPortal`. In Arcane, under Variables & Secrets → Providers, copy Connect's
provider with the path `/GuestPortal`, and leave "Inject into all containers" off.

Arcane shares provider values between all stacks, so `CONNECT_UNIFI_API_KEY` comes from
Connect's provider and needs no copy here. **To rotate it, change it in `/Connect` and
redeploy Connect and GuestPortal.**

An `.env` file in `/docker/GuestPortal` would override the provider. This keeps the
hourly `render-env.sh` job from writing one:

```bash
sudo sh -c 'grep -qxF GuestPortal /docker/.infisical/arcane-managed || echo GuestPortal >> /docker/.infisical/arcane-managed'
```

- `GUEST_PORTAL_NIC` is the host's network card that has `10.210.40.2`:

  ```bash
  ip -br addr | grep 10.210.40.2
  ```

- `GUEST_PORTAL_HOME_STOP` is a number and a name. Look yours up by replacing the
  search text:

  ```bash
  curl -s 'https://transport.opendata.ch/v1/locations?type=station&query=Aarau+Bahnhof'
  ```

### 5. Deploy

Keep to this order. Arcane creates `/docker/GuestPortal` on the first sync and refuses
if the folder is already there, and redeploying Duplicati first would create it.

1. Merge to `main`: the image builds from there.
2. In Arcane, add a Git Sync named `GuestPortal` for `GuestPortal/docker-compose.yml`,
   and sync it.
3. Deploy the stack from Arcane. `guest-portal-setup` exits straight away; that's normal.
4. Check the gateway settings. This only reads:

   ```bash
   docker exec guest-portal node check.js
   ```

5. Check the certificate. It can take a few minutes the first time:

   ```bash
   docker logs --tail 30 guest-cert
   ```

   If it fails, it tries again every hour. Until then the guide is plain HTTP.
6. From a device on the home network, open `https://wifi.valdeze.ch`. It should show
   the guide. The Docker host itself can't open it, which is normal. If nothing can,
   check that the host's switch port accepts a second MAC address and that
   `GUEST_PORTAL_NIC` is the right card.
7. At `wifi-admin.valdeze.ch`, create a pass for yourself. If the sign-in fails after
   Authentik sends you back, the client ID or secret in Infisical is wrong.
8. Only now redeploy Duplicati, then add `/source/guestportal/data` to a backup job.

### 6. Switch UniFi over

1. Add a firewall rule so the guide stays reachable after sign-in: **Allow**
   Hotspot → Internal, `10.210.40.10`, TCP 80 and 443, with return traffic allowed.
2. In the Guest network's DHCP settings, set the DNS server to the gateway,
   `10.210.70.1`. Access points look names up for guests who haven't signed in, and
   AdGuard on `10.210.40.2` didn't work for that. Guests go without AdGuard's ad
   blocking in return.
3. In the hotspot settings, save all of this in one go:
   - Choose **External Portal Server** and enter `http://10.210.40.10`. Not `https://`
     and not the name: sign-in has to work without DNS and without a certificate.
   - Under **Pre-Authorization Allowances**, list `10.210.40.10`. The Docker host's own
     address must not be there: an allowance covers every port, so guests would reach
     Traefik and every service behind it.
   - Leave "Secure Portal" and HTTPS redirection off.

Then test with a phone: forget the guest WiFi, join it again, and enter your code. A
phone that's already authorised won't see the page until you unauthorise it in
UniFi. Once online, check that `https://wifi.valdeze.ch` shows the guide and that the
phone **can't** open `https://10.210.40.2`.

If nothing pops up, open `http://10.210.40.10` on the phone. If that works but names
don't, restart the access point.

This first sign-in is also the real test of the API key, because `check.js` only
reads. If the page says the router isn't answering and the log of `guest-portal` shows
a refusal, set `UNIFI_USERNAME` and `UNIFI_PASSWORD` in the compose file instead of
`UNIFI_API_KEY`.

To go back, choose the previous portal type in the same place.

### 7. The lamp (optional)

Guests can switch one Home Assistant lamp, dim it and change how warm its light is.

1. In Home Assistant, add a user for the portal (Settings → People → Users). Leave
   **Administrator** off and allow local access only.
2. Sign in as that user in a private window. In its profile, under Security, create a
   long-lived access token.
3. Save it in Infisical under `/GuestPortal` as `GUEST_PORTAL_HA_TOKEN`, then redeploy
   GuestPortal.
4. Under **Lamp** at `wifi-admin.valdeze.ch`, choose the lamp and turn on "Show the
   lamp to guests". If an automation controls the lamp too, choose the toggle that
   pauses it under "Manual override".

Home Assistant can't limit a token to one lamp: this one can control everything that
user can. The limit is in `app/lamp.js`, which only ever sends changes to the lamp you
chose. The token stays in `guest-portal`; the door never has it. To cut the portal
off, delete the token in Home Assistant.

## Good to know

- **Who can use the lamp?** Devices with internet access on the guest WiFi, until
  their pass ends, wherever they are in its range. Anyone who opens the guide from
  another network doesn't see it. "View guest page" in the admin page does, and it
  controls the real lamp.

- **How sure is it that they're guests?** A neighbour can join the WiFi but gets
  nowhere without a code. Ten wrong codes block that device for ten minutes. The
  network itself is open, though, so someone skilled and nearby could copy the
  address of a connected phone, or read traffic that isn't encrypted. A WiFi password
  on top, sent in the same message, closes most of that.
- **iPhones and some others change their WiFi address now and then.** They then
  count as a new device and need the code again. Allow a few more devices than
  people, or remove the old ones.
- **Ticket prices** are the normal fares for one adult in 2nd class. SBB doesn't
  publish its saver prices, so the page says when one is likely and opens SBB's shop
  on that exact connection, where the price shows before paying.
- **Saver Day Pass prices** are typed in under Travel. Check them about once a year.
- **If the gateway is unreachable**, nobody new gets in and those online stay online.
  Passes that end meanwhile are dealt with as soon as it answers; the Guests page
  says so.
- **What is stored:** pass names and codes, and each device's name and network
  address. Devices are deleted when their pass ends, passes 30 days later.
- Weather comes from Open-Meteo, timetables and fares from transport.opendata.ch.
  Both are free and need no account. Guests' devices never contact them.

## Changing it

```bash
cd GuestPortal/app && npm install && npm test
```

`npm run dev` runs everything with a fake gateway and login, and prints the addresses
and a code. After changing anything in `app/`, raise the image tag in
`docker-compose.yml`, or the old image stays in use. Raise it every month or so
anyway to pick up Node security updates.

UniFi doesn't document the calls used to let guests in, so a Network update could
break them. The Guests page shows the error if so.
