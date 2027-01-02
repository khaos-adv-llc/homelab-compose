// Serves /channels.m3u, /guide.xml and /report.txt, and rebuilds them on a timer.
// If a rebuild goes wrong, the previous files stay up.

import { spawn } from 'node:child_process';
import { createReadStream } from 'node:fs';
import { mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import config from './config.js';
import { probe, probeAll, UNKNOWN } from './probe.js';
import * as select from './select.js';

const file = (name) => path.join(config.dataDir, name);
const log = (...args) => console.log(new Date().toISOString(), ...args);

async function save(name, content) {
    await writeFile(file(`${name}.tmp`), content);
    await rename(file(`${name}.tmp`), file(name));
}

async function get(url) {
    const res = await fetch(url, { signal: AbortSignal.timeout(120_000) });
    if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
    return res;
}

/** Folds one round of checks into what is known about each stream. */
export function updateState(previous, results, maxFails) {
    const before = Object.values(previous).filter((s) => s.fails === 0).length;
    const working = [...results.values()].filter((e) => e === null).length;
    // Half the list failing at once is this connection, not the channels.
    if (!working || working < before / 2) throw new Error(`only ${working} streams work, ${before} did last time`);
    const state = {};
    for (const [url, error] of results) {
        const old = previous[url];
        if (error === UNKNOWN) {
            state[url] = old ?? { fails: 1, listed: false, error };
            continue;
        }
        const fails = error === null ? 0 : (old?.fails ?? 0) + 1;
        state[url] = { fails, listed: error === null || (!!old?.listed && fails < maxFails), ...(error && { error }) };
    }
    return state;
}

export async function refreshChannels() {
    const names = ['channels', 'feeds', 'streams', 'guides', 'logos', 'categories'];
    const [tv7Text, ...data] = await Promise.all([
        get(config.tv7Url).then((r) => r.text()),
        ...names.map((n) => get(`${config.api}/${n}.json`).then((r) => r.json())),
    ]);
    const api = Object.fromEntries(names.map((n, i) => [n, data[i]]));
    const tv7 = select.parseTv7(tv7Text);
    // Without this, a broken TV7 list would bring every duplicate back.
    if (tv7.length < 50) throw new Error(`TV7 list has only ${tv7.length} channels`);
    const taken = select.matchTv7(tv7, api.channels);

    const list = select.candidates(api, taken, config);
    log(`checking ${list.length} streams`);
    const saved = await readFile(file('state.json'), 'utf8').then(JSON.parse, () => ({ streams: {}, current: {} }));
    const slow = new Set(saved.slow);
    const results = await probeAll(list.map((s) => s.url), config, (url) => probe(url, config), slow);

    const streams = updateState(saved.streams, results, config.maxFails);
    const picked = select.pickStreams(list, streams, saved.current);
    const guides = select.pickGuides(picked, api.guides, api.feeds);

    await save('channels.m3u', select.renderM3u(picked, api.logos, api.categories));
    await save('guides.json', JSON.stringify(guides));
    await save('state.json', JSON.stringify({
        streams, slow: [...slow], current: Object.fromEntries(picked.map((s) => [s.channel.id, s.url])),
    }));
    await save('report.txt', report({ list, taken, tv7, results, picked, guides, api }));
    log(`offering ${picked.length} channels, ${guides.length} with a guide source`);
}

function report({ list, taken, tv7, results, picked, guides, api }) {
    const name = new Map(api.channels.map((c) => [c.id, c]));
    const listed = new Set(picked.map((s) => s.channel.id));
    const guided = new Set(guides.map((g) => g.id));
    const wanted = new Map(list.map((s) => [s.channel.id, s]));
    const errors = Object.entries(Object.groupBy([...results.values()].filter(Boolean), (e) => e))
        .map(([e, all]) => [all.length, e]).sort((a, b) => b[0] - a[0]);
    const section = (title, lines) => `\n== ${title} (${lines.length})\n${lines.join('\n')}\n`;
    return [
        `Checked ${new Date().toISOString()}`,
        `${list.length} streams for ${wanted.size} channels -> ${picked.length} channels work, ${guides.length} with a guide source`,
        section('Why streams failed', errors.map(([n, e]) => `${n}  ${e}`)),
        section('Left out: already on TV7', [...taken]
            .filter(([id]) => config.countries.has(name.get(id).country))
            .map(([id, tv]) => `${id}  ${name.get(id).name}  <- TV7: ${tv}`)),
        section('TV7 channels not recognised', tv7
            .filter((t) => !name.has(t.id) && ![...taken.values()].includes(t.name)).map((t) => `${t.id}  ${t.name}`)),
        section('Left out: no working stream', [...wanted.values()]
            .filter((s) => !listed.has(s.channel.id)).map((s) => `${s.channel.id}  ${s.channel.name}`)),
        section('Offered without a guide source', picked
            .filter((s) => !guided.has(s.channel.id)).map((s) => `${s.channel.id}  ${s.channel.name}`)),
    ].join('\n');
}

async function grab(entries) {
    const output = file('guide.part.xml');
    await rm(output, { force: true });
    await save('channels.xml', select.renderChannelsXml(entries));
    // The downloader has a DATA_DIR setting of its own.
    const { DATA_DIR, ...env } = process.env;
    await new Promise((resolve, reject) => {
        const child = spawn(process.execPath, [
            '--max-old-space-size=1536', '-r', '@swc-node/register', 'scripts/commands/epg/grab.ts',
            `--channels=${file('channels.xml')}`, `--output=${output}`,
            `--days=${config.guideDays}`, '--maxConnections=5', '--timeout=30000',
            // It prints a line per channel and day, which nobody needs.
        ], { cwd: config.epgDir, env, stdio: ['ignore', 'ignore', 'inherit'], timeout: 3 * 3600_000 });
        child.on('error', reject);
        child.on('close', (code, signal) => {
            code === 0 ? resolve() : reject(new Error(`guide download stopped: ${signal ?? code}`));
        });
    });
    return readFile(output, 'utf8');
}

const ROUNDS = 3;
const STALE_AFTER = 3;
const RETRY_STALE_AFTER = 7 * 24 * 3600_000;

export async function refreshGuide(download = grab) {
    let missing = JSON.parse(await readFile(file('guides.json'), 'utf8'));
    const wanted = missing.length;
    // Guide entries go stale all the time. When one gives nothing, use the
    // channel's next one. After a few times in a row, start with that one: once
    // could just be a website having a bad night.
    const key = (o) => `${o.site} ${o.site_id}`;
    const empty = await readFile(file('empty-guides.json'), 'utf8').then(JSON.parse, () => ({}));
    for (const [k, since] of Object.entries(empty)) if (Date.now() - since.at > RETRY_STALE_AFTER) delete empty[k];

    const tried = new Set(Object.keys(empty).filter((k) => empty[k].times >= STALE_AFTER));
    const parts = [];
    for (let round = 0; round < ROUNDS; round++) {
        const entries = missing.flatMap(({ id, name, options }) => {
            const option = options.find((o) => !tried.has(key(o)));
            return option ? [{ id, name, ...option }] : [];
        });
        if (!entries.length) break;
        log(`downloading the guide for ${entries.length} channels`);
        const text = await download(entries);
        const found = select.guideIds(text);
        // A round without a single programme is an outage, not stale entries.
        if (!found.size) break;
        parts.push(text);
        for (const e of entries) {
            if (found.has(e.id)) delete empty[key(e)];
            else {
                tried.add(key(e));
                empty[key(e)] = { times: (empty[key(e)]?.times ?? 0) + 1, at: Date.now() };
            }
        }
        missing = missing.filter((m) => !found.has(m.id));
    }
    if (!parts.length) throw new Error('the new guide is empty');
    await save('empty-guides.json', JSON.stringify(empty));
    // The last guide runs on past today, so it beats nothing.
    const last = await readFile(file('guide.xml'), 'utf8').catch(() => '');
    await save('guide.xml', select.mergeGuides([...parts, select.onlyChannels(last, new Set(missing.map((m) => m.id)))]));
    log(`guide ready for ${wanted - missing.length} of ${wanted} channels`);
}

const age = (name) => stat(file(name)).then((s) => Date.now() - s.mtimeMs, () => Infinity);

async function cycle() {
    const hour = 3600_000;
    try {
        if (await age('channels.m3u') > (config.checkHours - 0.1) * hour) await refreshChannels();
    } catch (e) { log('channels not updated:', e.message); }
    try {
        if (await age('guide.xml') > (config.guideHours - 0.1) * hour) await refreshGuide();
    } catch (e) { log('guide not updated:', e.message); }
}

const TYPES = { '/channels.m3u': 'audio/x-mpegurl', '/guide.xml': 'application/xml', '/report.txt': 'text/plain' };

export const server = http.createServer(async (req, res) => {
    const { pathname } = new URL(req.url, 'http://localhost');
    if (pathname === '/healthz') return res.end('ok');
    if (!Object.hasOwn(TYPES, pathname)) return res.writeHead(404).end();
    const info = await stat(file(pathname.slice(1))).catch(() => null);
    if (!info) return res.writeHead(503, { 'Retry-After': '600' }).end('The first check is still running.\n');
    res.writeHead(200, { 'Content-Type': `${TYPES[pathname]}; charset=utf-8`, 'Last-Modified': info.mtime.toUTCString() });
    if (req.method === 'HEAD') return res.end();
    createReadStream(file(pathname.slice(1))).on('error', () => res.destroy()).pipe(res);
});

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
    await mkdir(config.dataDir, { recursive: true });
    server.listen(config.port, () => log(`listening on ${config.port}`));
    for (const signal of ['SIGTERM', 'SIGINT']) process.on(signal, () => process.exit(0));
    for (;;) {
        await cycle();
        await new Promise((r) => setTimeout(r, 30 * 60_000));
    }
}
