// Does a stream really play? A playlist that loads proves little: dead channels
// often keep serving one. So follow it down to the video itself.

import { lookup } from 'node:dns/promises';
import { BlockList, isIP } from 'node:net';

const TIMEOUT = 15_000;
const MAX_PLAYLIST = 2 * 1024 * 1024;

// The list is public and anyone can add to it. Nothing on it has any business
// pointing at this network.
const local = new BlockList();
for (const [net, bits] of [['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8],
    ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.168.0.0', 16], ['224.0.0.0', 3]]) local.addSubnet(net, bits);
for (const [net, bits] of [['::', 127], ['fc00::', 7], ['fe80::', 10], ['ff00::', 8]]) local.addSubnet(net, bits, 'ipv6');

export async function assertPublic(url) {
    const host = new URL(url).hostname.replace(/^\[|\]$/g, '');
    const addresses = isIP(host) ? [{ address: host, family: isIP(host) }] : await lookup(host, { all: true });
    if (addresses.some((a) => local.check(a.address, a.family === 6 ? 'ipv6' : 'ipv4'))) {
        throw new Error('local address');
    }
}

async function open(url, { userAgent, signal, allow }) {
    for (let hop = 0; hop < 8; hop++) {
        await allow(url);
        const res = await fetch(url, { headers: { 'User-Agent': userAgent }, redirect: 'manual', signal });
        const next = res.status >= 300 && res.status < 400 && res.headers.get('location');
        if (!next) {
            if (res.ok && res.body) return { res, url };
            await res.body?.cancel();
            const error = new Error(`HTTP ${res.status}`);
            if (res.status === 429) error.retryAfter = Math.min(Number(res.headers.get('retry-after')) || 10, 120);
            throw error;
        }
        await res.body?.cancel();
        url = new URL(next, url).href;
    }
    throw new Error('too many redirects');
}

/** First chunk of a response, and the rest too if it is a playlist. */
async function read(target, options) {
    const { res, url } = await open(target, options);
    const reader = res.body.getReader();
    try {
        let data = Buffer.alloc(0);
        while (data.length < MAX_PLAYLIST) {
            const { done, value } = await reader.read();
            if (done) break;
            data = Buffer.concat([data, value]);
            if (data.length >= 1024 && !isPlaylist(data)) break;
        }
        return { data, url, type: res.headers.get('content-type') ?? '' };
    } finally {
        reader.cancel().catch(() => {});
    }
}

const isPlaylist = (data) => data.subarray(0, 64).toString('latin1').replace(/^\u00ef\u00bb\u00bf/, '').trimStart().startsWith('#EXTM3U');

function assertVideo({ data, type }) {
    if (data.length < 188) throw new Error('empty video');
    if (/^(text\/html|application\/(json|xml))/i.test(type) || /^\s*[<{]/.test(data.subarray(0, 16).toString('latin1'))) {
        throw new Error('a web page, not video');
    }
}

export async function probe(url, { userAgent, allow = assertPublic, timeout = TIMEOUT }) {
    const options = { userAgent, allow, signal: AbortSignal.timeout(timeout) };
    let got = await read(url, options);
    for (let depth = 0; isPlaylist(got.data); depth++) {
        if (depth > 2) throw new Error('playlists all the way down');
        const lines = got.data.toString('utf8').split(/\r?\n/).map((l) => l.trim());
        if (lines.some((l) => /^#EXT-X-(SESSION-)?KEY:/.test(l) && /SAMPLE-AES|KEYFORMAT="(?!identity)/.test(l))) {
            throw new Error('DRM');
        }
        const master = lines.some((l) => l.startsWith('#EXT-X-STREAM-INF'));
        if (!master && lines.includes('#EXT-X-ENDLIST')) throw new Error('a recording, not live');
        const uris = lines.filter((l) => l && !l.startsWith('#'));
        if (!uris.length) throw new Error('empty playlist');
        got = await read(new URL(master ? uris[0] : uris.at(-1), got.url).href, options);
    }
    assertVideo(got);
}

/** "Slow down" says nothing about the channel, so it isn't a failure. */
export const UNKNOWN = 'not checked: the host asked us to slow down';
const MAX_REFUSALS = 5;
// Dispatcharr plays from the same address, so its requests count towards the
// same limit. jmp2.uk allows one every 2 seconds; this leaves half for viewers.
const SLOW_GAP = 4;

/**
 * Run `work` over every URL, limited overall and per host. Gives null for a
 * stream that works, otherwise the reason. A host that answers 429 gets the
 * pause it asks for and widely spaced requests from then on. It is added to
 * `slow`, so that the next round starts out that way.
 */
export async function probeAll(urls, { concurrency, perHost }, work, slow = new Set(), second = 1000) {
    const hosts = new Map();
    for (const url of new Set(urls)) {
        let name;
        try { name = new URL(url).host; } catch { name = ''; }
        if (!hosts.has(name)) hosts.set(name, { name, queue: [], active: 0, refusals: 0, until: 0 });
        hosts.get(name).queue.push(url);
    }
    const results = new Map();
    await new Promise((resolve) => {
        let active = 0;
        const run = async (host, url) => {
            try {
                await work(url);
                results.set(url, null);
                host.refusals = 0;
            } catch (e) {
                if (!e.retryAfter) {
                    results.set(url, e.cause?.code ?? e.message ?? 'failed');
                    return;
                }
                slow.add(host.name);
                host.queue.push(url);
                if (++host.refusals >= MAX_REFUSALS) {
                    for (const left of host.queue.splice(0)) results.set(left, UNKNOWN);
                    return;
                }
                host.until = Date.now() + (e.retryAfter + 1) * second;
                setTimeout(next, (e.retryAfter + 1) * second + 5);
            }
        };
        const next = () => {
            for (const host of hosts.values()) {
                while (host.queue.length && active < concurrency && host.active < (slow.has(host.name) ? 1 : perHost) && Date.now() >= host.until) {
                    if (slow.has(host.name)) {
                        host.until = Date.now() + SLOW_GAP * second;
                        setTimeout(next, SLOW_GAP * second + 5);
                    }
                    active++;
                    host.active++;
                    run(host, host.queue.shift()).finally(() => { active--; host.active--; next(); });
                }
            }
            if (!active && [...hosts.values()].every((h) => !h.queue.length)) resolve();
        };
        next();
    });
    return results;
}
