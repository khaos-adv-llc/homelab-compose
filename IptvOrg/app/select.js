// Which channels to offer, which stream to use for each, and where its guide
// comes from. No network access in here.

const normalise = (s) => s
    .normalize('NFD').replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/\(.*?\)/g, '')
    .replace(/\bu?hd\b/g, '')
    .replace(/[^\p{L}\p{N}+]/gu, '');

export function parseTv7(m3u) {
    return m3u.split(/\r?\n/).filter((l) => l.startsWith('#EXTINF')).map((line) => ({
        id: line.match(/tvg-name="([^"]*)"/)?.[1] ?? '',
        name: line.slice(line.lastIndexOf('",') + 2).trim(),
    }));
}

/** Map of iptv-org channel id -> the TV7 name that already covers it. */
export function matchTv7(tv7, channels) {
    const byId = new Map(channels.map((c) => [c.id, c]));
    const byName = new Map();
    for (const c of channels) {
        for (const n of [c.name, ...c.alt_names]) {
            const key = normalise(n);
            if (key) byName.set(key, [...(byName.get(key) ?? []), c.id]);
        }
    }
    const taken = new Map();
    for (const { id, name } of tv7) {
        // TV7 mostly uses iptv-org's own ids. Names are only a fallback: a
        // Comedy Central on TV7 is the German one, and its id says so.
        if (byId.has(id)) {
            for (let c = byId.get(id); c && !taken.has(c.id); c = byId.get(c.replaced_by?.split('@')[0])) {
                taken.set(c.id, name);
            }
            continue;
        }
        const stem = id.replace(/\.\w+$/, '').replace(/HD$/, '');
        for (const key of [normalise(name), normalise(stem)]) {
            for (const match of byName.get(key) ?? []) taken.set(match, name);
        }
    }
    return taken;
}

/** Every stream worth checking: [{ url, channel, feed, labels, quality }]. */
export function candidates({ channels, feeds, streams }, taken, config) {
    const byId = new Map(channels.map((c) => [c.id, c]));
    const feedOf = new Map(feeds.map((f) => [`${f.channel}@${f.id}`, f]));
    const mainFeed = new Map(feeds.filter((f) => f.is_main).map((f) => [f.channel, f]));
    const out = [];
    for (const s of streams) {
        const channel = byId.get(s.channel);
        if (!channel || channel.is_nsfw || channel.categories.includes('xxx')) continue;
        if (config.excludeChannels.has(channel.id)) continue;
        // Dispatcharr stores per-stream headers but never sends them, and it
        // has no DASH support in its proxy.
        if (s.user_agent || s.referrer) continue;
        if (!/^https?:\/\//i.test(s.url) || /\s/.test(s.url) || /\.mpd(\?|$)/i.test(s.url)) continue;

        const feed = feedOf.get(`${s.channel}@${s.feed}`) ?? mainFeed.get(s.channel) ?? null;
        if (!config.includeChannels.has(channel.id)) {
            if (taken.has(channel.id) || channel.closed) continue;
            if (!config.countries.has(channel.country)) continue;
            if (channel.categories.some((c) => config.excludeCategories.has(c))) continue;
            if (config.languages.size && feed && !feed.languages.some((l) => config.languages.has(l))) continue;
        }
        out.push({ url: s.url, channel, feed, labels: s.labels ?? [], quality: parseInt(s.quality) || 0 });
    }
    return out;
}

/** One stream per channel. `state` says what works, `current` what was used last. */
export function pickStreams(list, state, current) {
    const best = new Map();
    const score = (s) => [
        state[s.url].fails === 0,
        current[s.channel.id] === s.url, // a new URL is a new stream to Dispatcharr
        s.feed?.is_main ?? false,
        !s.labels.includes('Not 24/7'),
        s.quality,
    ].map(Number);
    const better = (a, b) => {
        const [x, y] = [score(a), score(b)];
        const i = x.findIndex((v, k) => v !== y[k]);
        return i >= 0 && x[i] > y[i];
    };
    for (const s of list) {
        if (!state[s.url]?.listed) continue;
        const held = best.get(s.channel.id);
        if (!held || better(s, held)) best.set(s.channel.id, s);
    }
    return [...best.values()].sort((a, b) => a.channel.name.localeCompare(b.channel.name));
}

// Tried in this order. tvtv.us and distro.tv are missing because they are broken.
const SITES = [
    'i.mjh.nz', 'pluto.tv', 'plex.tv', 'xumo.tv', 'sky.com', 'freeview.co.uk',
    'virgintvgo.virginmedia.com', 'player.ee.co.uk', 'tvguide.com', 'tvpassport.com',
    'mytelly.co.uk', 'tvireland.ie', 'whattowatch.com', 'entertainment.ie', 'ontvtonight.com',
    'watchyour.tv', 'directv.com',
];
const REGION = { UK: 'gb' };

/** Guide entries per picked stream, best first. Streams without any are left out. */
export function pickGuides(picked, guides, feeds) {
    const byChannel = Map.groupBy(guides.filter((g) => g.channel), (g) => g.channel);
    const feedOf = new Map(feeds.map((f) => [`${f.channel}@${f.id}`, f]));
    const out = [];
    for (const s of picked) {
        const region = `/${REGION[s.channel.country] ?? s.channel.country.toLowerCase()}#`;
        const rank = (g) => {
            const site = SITES.indexOf(g.site);
            if (site < 0) return -1;
            // Free streaming services put the channel's own id in the URL, which
            // pins down the exact regional version.
            const key = g.site_id.split(/[#-]/).pop();
            const exact = key.length >= 12 && s.url.includes(key);
            const sameFeed = !g.feed || g.feed === s.feed?.id;
            if (!exact && !sameFeed) {
                // East and West coast run hours apart: no guide beats a wrong one.
                const zones = feedOf.get(`${g.channel}@${g.feed}`)?.timezones ?? [];
                if (!zones.some((z) => s.feed?.timezones.includes(z))) return -1;
            }
            const regional = !/\/\w\w#/.test(g.site_id) || g.site_id.includes(region);
            return exact * 1000 + regional * 200 + sameFeed * 100 + (SITES.length - site);
        };
        const options = (byChannel.get(s.channel.id) ?? [])
            .map((g) => ({ r: rank(g), g })).filter((o) => o.r >= 0)
            .sort((a, b) => b.r - a.r)
            .map(({ g: { site, site_id, lang } }) => ({ site, site_id, lang }));
        if (options.length) out.push({ id: s.channel.id, name: s.channel.name, options });
    }
    return out;
}

const clean = (s) => String(s).replace(/[\r\n]+/g, ' ').replaceAll('"', "'").trim();

export function renderM3u(picked, logos, categories) {
    const logoOf = new Map();
    for (const l of logos) if (l.in_use && !logoOf.has(l.channel)) logoOf.set(l.channel, l.url);
    const title = new Map(categories.map((c) => [c.id, c.name]));
    const lines = ['#EXTM3U'];
    for (const { channel: c, url } of picked) {
        // "General" says little, so use it only when there is nothing else.
        const category = c.categories.find((x) => x !== 'general') ?? 'general';
        lines.push(
            `#EXTINF:-1 tvg-id="${clean(c.id)}" tvg-name="${clean(c.name)}" ` +
            `tvg-logo="${clean(logoOf.get(c.id) ?? '')}" ` +
            `group-title="iptv-org: ${clean(title.get(category) ?? category)}",${clean(c.name)}`,
            url,
        );
    }
    return lines.join('\n') + '\n';
}

const xml = (s) => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

export function renderChannelsXml(guides) {
    return '<?xml version="1.0" encoding="UTF-8"?>\n<channels>\n' + guides.map((g) =>
        `  <channel site="${xml(g.site)}" site_id="${xml(g.site_id)}" lang="${xml(g.lang)}" ` +
        `xmltv_id="${xml(g.id)}">${xml(g.name)}</channel>\n`).join('') + '</channels>\n';
}

/** Joins guides into one, keeping only channels that have programmes. */
export function mergeGuides(guides) {
    const channels = [];
    const programmes = [];
    for (const text of guides) {
        const body = text.slice(text.indexOf('>', text.indexOf('<tv')) + 1, text.lastIndexOf('</tv>'));
        const start = body.indexOf('<programme ');
        if (start < 0) continue;
        const ids = guideIds(text);
        for (const [element, id] of body.slice(0, start).matchAll(/<channel id="([^"]*)">[^]*?<\/channel>/g)) {
            if (ids.has(id)) channels.push(element);
        }
        programmes.push(body.slice(start).trim());
    }
    return `<?xml version="1.0" encoding="UTF-8"?>\n<tv>\n${[...channels, ...programmes].join('\n')}\n</tv>\n`;
}

/** Ids of the channels that have programmes. */
export const guideIds = (text) => new Set([...text.matchAll(/<programme [^>]*?channel="([^"]*)"/g)].map((m) => m[1]));

/** A guide cut down to these channels. */
export const onlyChannels = (text, ids) => `<tv>\n${[
    ...text.matchAll(/<channel id="([^"]*)">[^]*?<\/channel>/g),
    ...text.matchAll(/<programme [^>]*?channel="([^"]*)"[^]*?<\/programme>/g),
].filter((m) => ids.has(m[1])).map((m) => m[0]).join('\n')}\n</tv>`;
