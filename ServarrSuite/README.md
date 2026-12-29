# ServarrSuite

The full media/download/playback stack — around 28 services in one
compose file, covering VPN tunneling, download clients, indexers, the
*arr apps (Sonarr, Radarr, Lidarr, Bazarr), discovery/request tools,
playback (Jellyfin and friends), live TV, file access, a dashboard, and
backups. This is the largest and most interconnected stack in this repo by
far, and it's also where [Duplicati](https://duplicati.com/) — this
homelab's backup tool for *every* stack, not just this one — happens to
live (see the callout below and the top-level README).

Services are grouped by role in the compose file itself (networking/VPN,
download clients, indexers, *arr apps, discovery/requests, playback, live
TV, storage/file access, dashboard, backups), each with its own comment
block — read the compose file's own header comment for the full map before
making changes here.

## Prerequisites

- Existing `MediaServer` and `shared-services` Docker networks.
- A WireGuard-based VPN provider's credentials for the primary `gluetun`
  tunnel, and separately a ProtonVPN account for `gluetun-proton` (used
  specifically for Soulseek traffic) — see `.env.example` for the full
  list of VPN-related variables.
- An NVIDIA GPU passed through to the host, if you want hardware
  transcoding for Jellyfin and Dispatcharr (both declare
  `deploy.resources.reservations.devices` blocks requesting
  `driver: nvidia`) — they'll still run without a GPU, just without
  hardware-accelerated transcoding.
- The host media library directory (`/home/tuckeraa/media` in this
  homelab) — mounted into nearly every service here.
- Authentik configured for `profilarr-v2`'s native OIDC login, if you want
  that specific service's auth to work.

## Running it standalone

**This is the least portable stack in this repo, by a wide margin** — not
because any single service is hard to run alone, but because of how many
services here depend on each other directly (Prowlarr feeding indexers to
every *arr app, `soularr` bridging Lidarr to `slskd`, Duplicati's mounts
spanning several *other* stacks' host paths entirely, `deunhealth`
watching every VPN-namespaced container for stuck health checks). Lifting
out a single *arr app (say, just Sonarr) is realistic — copy its service
block, its `MediaServer` network, its media/config volumes, and its
Prowlarr connection if you want indexer integration. Lifting out the
*whole* stack is realistic too, since it's genuinely one self-contained
unit. Lifting out "some but not all" of it is where the real work is —
expect to trace through `depends_on`, shared `network_mode: service:*`
namespaces, and Duplicati's cross-stack mounts (which reach *outside* this
folder into `Authentik/`, `YTzero/`, and `Infisical/`'s host directories —
see the Duplicati section below) before assuming a partial extraction is
clean.

## How it fits into this homelab

- **Traefik / hostnames**: nearly every service with a web UI has its own
  `traefik.*` labels, using the shared `INTERNAL_DOMAIN` variable (default
  `internal.valdeze.ch`) — e.g. `sonarr.internal.valdeze.ch`,
  `radarr.internal.valdeze.ch`, `prowlarr.internal.valdeze.ch`,
  `media.internal.valdeze.ch` (Jellyfin), `home.internal.valdeze.ch`
  (Homepage), `duplicati.internal.valdeze.ch`. A few services have no
  Traefik label at all by design: `gluetun`/`gluetun-proton` (not web
  apps), `deunhealth` (a background watchdog, `network_mode: none`),
  `flaresolverr` (an internal helper for Prowlarr, not meant for direct
  browsing).
- **GPU**: `jellyfin` and `dispatcharr` both reserve an NVIDIA GPU device
  for hardware-accelerated transcoding — the only two services in this
  entire repo that do.
- **Networking model** (per the compose file's own header comment):
  `MediaServer` is the network almost everything lives on; `shared-services`
  is Traefik's own second network, and `jellyfin` is deliberately dual-homed
  onto both, because its Traefik labels pin
  `traefik.docker.network=shared-services` and need to actually resolve
  there. `qbittorrent` (disabled) and `slskd` use `network_mode:
  service:gluetun`/`service:gluetun-proton` respectively — meaning they
  have no network of their own at all, they share their VPN container's
  network namespace outright, so *only* their traffic (not the whole
  stack's) is forced through that specific VPN tunnel.
- **Git Sync**: wired up like every other non-exempt stack — one compose
  file, so a sync touches the whole stack at once, not one service at a
  time.
- **Secrets**: a long list, covering the VPN credentials, `profilarr-v2`'s
  OIDC client, Jellystat's own Postgres + JWT secret, and Duplicati's own
  web UI password and settings-encryption key — all Infisical-backed via
  `render-env.sh` (see `.env.example` for the full list).

## Why is Duplicati here and not its own stack?

Duplicati (`lscr.io/linuxserver/duplicati`) backs up nearly every stack in
this repo, but it isn't a separate top-level folder — it's one service
inside this compose file, with one read-only bind mount per stack under
`/source/<name>` and one backup job per stack, all going to the same
S3-compatible destination. Its mounts reach well beyond this stack's own
services — e.g. `/docker/Authentik/{pgdump,data,templates,certs}` and
`/docker/YTzero/data` and `/docker/Infisical` are all mounted here too, read-only.
If you're adding backup coverage for a newly-deployed stack anywhere in
this repo, that means adding a source mount and a job **here**, in
`ServarrSuite/docker-compose.yml`, not in the new stack's own folder.

## Patched FlareSolverr

`flaresolverr` is the one service here built from source rather than pulled.
Upstream's newest image (v3.5.2, September 2026) contains Chromium 152 and a
Brotli version with flaws known to be exploited, and this container's job is
to open untrusted web pages. `flaresolverr/Dockerfile` takes that image and
applies Debian's current security updates.

- **Where it builds from**: this repo's `main` branch on GitHub. Git Sync only
  copies the compose file to the host, so a local `./flaresolverr` build
  folder wouldn't exist there.
- **Built-in checks**: the build fails if the fixes are missing, if Chromium
  and its driver don't match, or if the browser can't start.
- **If a build fails**: Arcane stops before changing any container, so
  everything keeps running, but no ServarrSuite change can deploy until it's
  fixed. To avoid that, build the new tag on the host before merging:
  `sudo docker build --pull --no-cache -t flaresolverr-patched:<tag> "https://github.com/khaos-adv-llc/homelab-compose.git#<branch>:ServarrSuite/flaresolverr"`.
  Arcane then finds the image locally and doesn't build it again.
- **Rebuilding (about monthly, or when a Chromium flaw is being exploited)**:
  change the date in the image tag in `docker-compose.yml`. The new tag isn't
  on the host yet, so the next deploy builds it. Nothing rebuilds it
  automatically, and the image gets out of date like any other.
- **Rolling back**: change the tag to an earlier date still on the host, or
  replace the `build` block and `image` with
  `image: ghcr.io/flaresolverr/flaresolverr:v3.5.2`.
- **Going back to upstream**: do this once they publish an image newer than
  v3.5.2 with a current Chromium, and delete `flaresolverr/`.

## Jellystat v2

Jellystat moved to [JellyStat/Jellystat](https://github.com/JellyStat/Jellystat)
in December 2026, and the old `cyfershepard/jellystat` image is no longer
developed. v2 is a rewrite with a new database, so it isn't an in-place
upgrade. Only watch history carries over; accounts, settings and API keys have
to be set up again.

1. **Before deploying v2**, open v1 and create a backup under Settings →
   Backup, then download it. The deploy replaces v1, so do this first.
   v2 only imports the Activity table, so if the backup fails, turn the other
   tables off and try again. v1 can also say a backup failed when it was saved,
   so check the file list.
2. Check that `JELLYSTAT_JWT_SECRET` is at least 32 characters. v2 won't start
   with a shorter one.
3. Deploy, then go straight to `stats.${DOMAIN}` and finish the setup wizard.
   Until an admin account exists, anyone who can reach the page can create it.
   Add the same Jellyfin server v1 tracked, since history is matched by
   server ID.
4. Under Settings → Backups, upload the v1 file and restore it. Then run a full
   sync so the history links up with the library.

- **Where the data is**: v2 uses `./jellystat/db-v2` and
  `./jellystat/backups-v2`. v1's `./jellystat/db` and
  `./jellystat/backup-data` aren't touched, and can be deleted once the history
  in v2 looks right.
- **Rolling back**: revert the commit that introduced v2. v1 starts again on
  its old data, without anything watched in the meantime.

## Notes / gotchas

- **`arr-dashboard` needs first-run setup in its own UI, not in `.env`.**
  It answers on `arr-dashboard.${DOMAIN}` and has no secrets in Infisical:
  the first visit to `/setup` creates the admin account, Sonarr/Radarr/
  Prowlarr are then added in its web UI by internal URL
  (`http://sonarr:8989`, `http://radarr:7878`, `http://prowlarr:9696`) plus
  each app's API key, and OIDC against Authentik is configured under
  Settings → Auth (redirect URI
  `https://arr-dashboard.${DOMAIN}/auth/oidc/callback`). Its
  `./arr-dashboard/secrets.json` holds the auto-generated key that encrypts
  those stored API keys — lose it and they can't be decrypted, which is why
  the directory has its own `/source/arr-dashboard` mount in
  `Duplicati/docker-compose.yml`.

- **Two independent VPN tunnels run side by side.** `gluetun` (a
  custom/self-chosen WireGuard provider) carries most download-client
  traffic; `gluetun-proton` is specifically ProtonVPN, used only for
  Soulseek (`slskd`) traffic — don't assume all VPN-routed traffic in this
  stack goes through the same tunnel.
- **`nzbget` and `nzbget2` are both active simultaneously** — two
  independent Usenet download-client instances/accounts, not a
  primary/backup pair. `qbittorrent` and `sabnzbd` are present in the file
  but fully commented out/disabled.
- **`deunhealth`** (`network_mode: none`) watches for containers stuck
  "unhealthy" specifically inside a VPN network namespace and restarts
  them — a real operational safety net for the `service:gluetun*`
  containers, not optional decoration.
- **A handful of on-host directories under `/docker/ServarrSuite/` are
  cleanup candidates, not active services** — `compose.yaml.backup...`,
  `sonarr.empty-...`, and duplicate `overseer`/`overseerr` and
  `Suggestarr`/`suggestarr` directories were noted during a host audit as
  probably-safe-to-remove leftovers, but haven't been individually
  confirmed deletable — check before removing anything you find under
  that path that isn't referenced by this compose file.
- **`homepage` mounts the raw Docker socket directly** (read-only
  discovery, per its own design) rather than going through `socket-proxy`
  — one of the containers tracked in the top-level README's Docker-socket
  hardening backlog, alongside Arcane, `newt`, and `deunhealth`.
- **Nothing here auto-updates.** No Watchtower-style container exists in
  this file (or anywhere else in this repo, as of this writing) — every
  image here is pulled and updated deliberately, not automatically.
