# IptvOrg

Adds free channels from [iptv-org](https://github.com/iptv-org/iptv) to
Dispatcharr, next to Init7's TV7. Every few hours it takes iptv-org's list,
leaves out what TV7 already has, checks that the rest really plays from this
connection, and fetches a guide from [iptv-org/epg](https://github.com/iptv-org/epg)
for what is left.

| Address (inside `MediaServer` only) | What it is |
|---|---|
| `http://iptv-org:8080/channels.m3u` | The playlist for Dispatcharr |
| `http://iptv-org:8080/guide.xml` | The guide for Dispatcharr |
| `http://iptv-org:8080/report.txt` | What was left out, and why |

It is set to English-language channels from the US, the UK and Ireland, without
religious, shopping and parliament channels. Change that in
[`docker-compose.yml`](./docker-compose.yml), then redeploy.

## Setup

There are no secrets, so it needs no Infisical folder or Arcane provider.

1. Merge to `main`. The image is built from there.
2. In Arcane, add a Git Sync for `IptvOrg/docker-compose.yml` and deploy it.
   The first check takes about 45 minutes, because one host behind many of the
   streams limits requests, and the check leaves room for people watching. The guide comes after it. Follow
   it in the container's log; until then both addresses answer 503.
3. In Dispatcharr, add an M3U account:

   | Field | Value |
   |---|---|
   | Name | `iptv-org` |
   | URL | `http://iptv-org:8080/channels.m3u` |
   | Account Type | Standard |
   | Max Streams | `0` |
   | User-Agent | Use Default (if you ever change it, change `USER_AGENT` here too) |
   | Hash Key Override | `TVG-ID` |
   | Refresh Interval | `6` |
   | Stale Stream Retention | `1` |

   **Don't skip the Hash Key Override.** It makes Dispatcharr recognise a channel
   by its id. Without it, a channel whose stream address changes counts as a new
   one and loses its number and any edits.

4. Add an EPG source: type XMLTV, URL `http://iptv-org:8080/guide.xml`, refresh
   every 12 hours. Do this before the next step, so channels find their guide as
   they are created.
5. In the M3U account's groups, enable the ones you want (`iptv-org: News`,
   `iptv-org: Movies` and so on) and tick **Auto Channel Sync** for each. The cog
   sets the first channel number; start above your TV7 channels. From then on
   channels appear and disappear by themselves.

If Jellyfin gets its channels from Dispatcharr, refresh its guide afterwards.

## How it decides

- **Already on TV7.** TV7's list names most channels by iptv-org's own ids, so
  those match exactly. The others are matched by name. Comedy Central on TV7 is
  the German one, so the American one stays.
- **Working.** It follows each stream down to the video, using the User-Agent
  Dispatcharr sends. DRM, recordings, and anything that would need special
  headers or DASH are left out, because Dispatcharr can't play them.
- **Gone.** A channel is dropped after three failed checks in a row, since many
  of them are not on air around the clock. If more than half fail at once, that
  is the internet connection, and the old list stays.
- **One stream per channel**, and the same one for as long as it works.

## Limits

- A channel that shows a "not available in your country" picture passes: it is
  working video. Add its id to `EXCLUDE_CHANNELS`.
- Many channels have no guide anywhere. `report.txt` lists them.
- Guide websites change and their scripts break. Another source is
  tried when one gives nothing. iptv-org repairs the scripts; to get the repairs, raise the image tag and redeploy.
- iptv-org collects links that others published. It doesn't vouch for whoever is
  behind a stream, and some addresses are plain IPs rather than broadcasters.

## Reading the report

```bash
docker exec iptv-org wget -qO- http://127.0.0.1:8080/report.txt
```

## Working on it

`node --test test/*.test.js` in `app/` runs the tests. Nothing needs installing.
Raise the image tag in the compose file with every change to `app/`.
