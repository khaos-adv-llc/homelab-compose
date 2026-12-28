# Getting secrets off disk: `.env` files → Arcane's Infisical provider

Infisical already holds every secret. Today `render-env.sh` copies them hourly
into plaintext `/docker/<stack>/.env` files. This runbook replaces those files
with Arcane's Infisical provider, which keeps the values in Arcane's memory.

Behaviour described here was read from the Arcane **v3.5.0** source.

This covers the stacks running in Arcane as of 2026-12-28. Any other stack needs
its own provider, set up as in phase 1, before it is started again.

## What this does and does not protect

| | Before | After |
|---|---|---|
| Plaintext secrets in `/docker/<stack>/.env` | yes | no |
| `.env` files swept into backups | yes | no, except the bootstrap stacks |
| Visible through `docker inspect` / the Docker socket | yes | **still yes** |
| Root on the host can get everything | yes | **still yes** |

Closing the `docker inspect` gap means moving apps to file-based Docker secrets
(`*_FILE` variables), a separate piece of work.

**Three stacks keep local files on purpose.** `Infisical` is the source,
`arcane` is the client and `postgres` is Arcane's database, so none of them can
wait for the provider. `env-cutover.sh` refuses to retire them.

## Rules worth knowing first

- **A stack's `.env` beats the provider.** Adding a provider changes nothing
  until that `.env` is gone, so adding providers is safe, and rollback is
  putting the file back.
- **Provider keys are shared by every project.** If two folders contain the same
  name, the provider created later wins silently. It also means anyone who can
  edit a compose file Arcane deploys can reference any secret.
- **One failed provider can block every deploy.** If a provider has no cached
  values (for example, Arcane restarted while Infisical was down), Arcane
  refuses all deploys. Running containers are unaffected.
- **Refreshing does not redeploy.** Arcane refetches hourly; a rotated secret
  reaches a container only when it is redeployed.
- **Plain `docker compose` on the host stops working for migrated stacks**,
  because it cannot see Arcane's memory. See break-glass below.

## Phase 0: prepare

0. Confirm Arcane is on v3.5.0 or later.

1. Merge this branch, then update the checkout the timer runs from:

   ```bash
   cd /home/tuckeraa/homelab-compose && git pull
   ```

2. Make sure you can reach Arcane directly at `http://<host-ip>:3552` and have
   a local admin login. You need both when Traefik and Authentik are redeployed.

3. Look for names that clash between folders (prints names only):

   ```bash
   sudo /home/tuckeraa/homelab-compose/scripts/env-cutover.sh collisions AuthentikOutpost HomeAssistant EdgeGateway Duplicati ServarrSuite Authentik Traefik
   ```

   Expect `PUID`, `PGID`, `TZ`, `UMASK` and `DOMAIN` as "shared (same value)",
   which is harmless. Resolve any `CONFLICT` before going on: make the values
   match, or rename one in both Infisical and its compose file.

4. In Infisical, create a machine identity `arcane-provider` with Universal
   Auth and a **read-only** role on the Homelab project. Do not reuse
   `render-env-host`: separate identities can be revoked separately.

5. Check that Infisical holds the values your containers are really using:

   ```bash
   sudo /home/tuckeraa/homelab-compose/scripts/env-cutover.sh drift AuthentikOutpost HomeAssistant EdgeGateway Duplicati ServarrSuite Authentik Traefik
   ```

   A container keeps the values it was created with, so an outdated value in
   Infisical does no harm until something recreates the container. On
   2026-12-28 that took `auth.valdeze.ch` offline: `newt` was recreated and
   loaded an old `PANGOLIN_ENDPOINT`. Fix every `DRIFT` in Infisical before
   redeploying that stack, and check that the environment selector says `prod`:
   nothing reads `staging`.

## Phase 1: pilot with AuthentikOutpost

It is one container with one secret and no stored data. While it restarts, only
logins that go through LDAP are affected.

1. In Arcane, open Variables & Secrets → Providers → Add Provider:

   | Field | Value |
   |---|---|
   | Name | `infisical-AuthentikOutpost` |
   | Preset | Infisical |
   | URL | `http://infisical-backend:8080` |
   | Project ID | `INFISICAL_PROJECT_ID` in `render-env.sh` |
   | Environment | `prod` |
   | Client ID / Secret | from `arcane-provider` |
   | Path | `/AuthentikOutpost` |
   | Key Prefix | leave empty |
   | Enabled | on |
   | **Inject into all containers** | **off** |
   | Scope | All Agents, or only this host's agent if you have several |

   No `/api` suffix. This URL goes container to container over
   `shared-services`, so fetching secrets does not depend on Traefik or DNS. The
   trade-off is that the traffic is unencrypted on that Docker network, which
   internet-facing containers also join. `https://infisical.valdeze.ch` encrypts
   it, but then a cold-started Arcane cannot deploy anything while Traefik is
   down.

2. Press **Test Connection**. It must succeed and list `AUTHENTIK_TOKEN`.
   Then **Add Provider**.

3. Retire the file. This checks Infisical against the current `.env` and the
   running containers, records salted fingerprints of them, and moves `.env` to
   `/docker/.infisical/retired/`:

   ```bash
   sudo /home/tuckeraa/homelab-compose/scripts/env-cutover.sh retire AuthentikOutpost
   ```

4. In Arcane, take AuthentikOutpost **Down**, then **Up**.

5. Prove nothing changed:

   ```bash
   sudo /home/tuckeraa/homelab-compose/scripts/env-cutover.sh verify AuthentikOutpost
   ```

   Then open Applications → Outposts in Authentik and confirm that the LDAP
   outpost is healthy, which exercises its token.

6. Restart Arcane and redeploy AuthentikOutpost once more. This proves that Arcane can
   refetch from an empty cache.

7. Push a trivial change to `AuthentikOutpost/docker-compose.yml` (a comment will do) and
   confirm that Git Sync still succeeds without a `.env`.

8. Leave it for a day, run `status`, and confirm no `.env` came back.

**If anything is wrong:** `env-cutover.sh rollback AuthentikOutpost`, then redeploy.

## Phase 2: the remaining stacks, one at a time

Repeat phase 1 with a new provider per stack (`infisical-<stack>`, path
`/<stack>`), in this order:

1. `HomeAssistant`
2. `EdgeGateway`: from the LAN, because it carries remote access
3. `Duplicati`
4. `ServarrSuite`: about 25 containers, so allow for downtime
5. `Authentik`: log in to Arcane first; SSO is down during the redeploy
6. `Traefik`: use `http://<host-ip>:3552`; every hostname is down during it

`AdGuardHome` and `FileBrowser` use no variables, so they need no provider and no
restart. Just run `retire <stack> --no-redeploy` for each.

`Ntfy`, `SocketProxy` and `TraefikLogDashboard` need nothing: their compose files
use no variables, and `render-env.sh` never wrote a `.env` for them.

## Phase 3: clean up

1. After about a week, delete each set-aside copy: `env-cutover.sh purge <stack>`.
2. Run `env-cutover.sh status`. Of the active stacks, only `arcane` and
   `Infisical` (and possibly an empty one for `postgres`) should still have an
   env file.
3. Stop the hourly render:

   ```bash
   sudo systemctl disable --now homelab-env-render.timer
   ```

   After this, changes to Arcane's own secrets need `render-env.sh arcane`.
4. Older Duplicati backups still contain `/docker/Traefik/.env` and
   `/docker/Infisical/.env`. The Infisical backup holds both its database dump
   and its encryption key, so confirm that job is encrypted, with the
   passphrase stored somewhere other than Infisical.

## Break-glass: starting a migrated stack without Arcane

Naming a stack explicitly still renders its `.env`:

```bash
sudo /home/tuckeraa/homelab-compose/scripts/render-env.sh AuthentikOutpost
```

Then `docker compose up -d` in `/docker/AuthentikOutpost`, and delete the `.env`
afterwards: while it exists it overrides the provider and will go stale.

**Traefik is different:** `render-env.sh` reaches Infisical *through* Traefik, so
it cannot render Traefik's own `.env` while Traefik is down. The only secret
belongs to the forward-auth outpost, so start the proxy without it:

```bash
cd /docker/Traefik && sudo AUTHENTIK_OUTPOST_TOKEN=placeholder docker compose up -d socket-proxy traefik
```

Then redeploy the stack from Arcane to bring the outpost back.

If Infisical itself is down, start `postgres`, `Infisical` and `arcane` first;
they need only local files. If one broken provider is blocking all deploys,
disable that provider in Arcane.
