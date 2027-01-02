import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { assertPublic, probe, probeAll, UNKNOWN } from '../probe.js';
import * as select from '../select.js';

// Before server.js, which reads it while loading.
const dir = process.env.DATA_DIR = mkdtempSync(path.join(tmpdir(), 'iptv-org-'));
const { refreshGuide, updateState } = await import('../server.js');

const ch = (id, name, extra = {}) => ({
    id, name, alt_names: [], country: id.split('.')[1].toUpperCase(), categories: [], is_nsfw: false,
    closed: null, replaced_by: null, ...extra,
});
const config = {
    countries: new Set(['US', 'UK']), languages: new Set(['eng']), excludeCategories: new Set(['shop']),
    excludeChannels: new Set(), includeChannels: new Set(),
};
const stream = (channel, url, extra = {}) => ({ channel, feed: null, url, quality: '720p', labels: [], user_agent: null, referrer: null, ...extra });

test('TV7 is matched by id, by successor and by name', () => {
    const channels = [
        ch('BBCOne.uk', 'BBC One'), ch('Old.uk', 'Old', { replaced_by: 'New.uk' }), ch('New.uk', 'New'),
        ch('ComedyCentral.de', 'Comedy Central'), ch('ComedyCentral.us', 'Comedy Central'),
    ];
    const tv7 = select.parseTv7([
        '#EXTM3U',
        '#EXTINF:0 tvg-logo="x" tvg-name="BBCOneHD.uk" group-title="en", BBC One HD', 'udp://@1',
        '#EXTINF:0 tvg-logo="x" tvg-name="Old.uk" group-title="en", Something', 'udp://@2',
        '#EXTINF:0 tvg-logo="x" tvg-name="ComedyCentral.de" group-title="de", Comedy Central', 'udp://@3',
    ].join('\n'));
    // The American Comedy Central is a different channel and has to stay.
    assert.deepEqual([...select.matchTv7(tv7, channels).keys()].sort(), ['BBCOne.uk', 'ComedyCentral.de', 'New.uk', 'Old.uk']);
});

test('candidates follow the settings', () => {
    const channels = [ch('A.us', 'A'), ch('Shop.us', 'S', { categories: ['shop'] }), ch('X.us', 'X', { is_nsfw: true }),
        ch('F.fr', 'F'), ch('Es.us', 'Es'), ch('Taken.uk', 'T'), ch('H.us', 'H')];
    const feeds = channels.map((c) => ({ channel: c.id, id: 'SD', is_main: true, languages: [c.id === 'Es.us' ? 'spa' : 'eng'], timezones: [] }));
    const streams = [...channels.map((c) => stream(c.id, `http://h/${c.id}.m3u8`, c.id === 'H.us' ? { referrer: 'http://r' } : {})),
        stream('A.us', 'http://h/a.mpd'), stream('A.us', 'rtmp://h/a'), stream(null, 'http://h/none.m3u8')];
    const ids = (c) => select.candidates({ channels, feeds, streams }, new Map([['Taken.uk', 'T']]), c).map((s) => s.channel.id);
    assert.deepEqual(ids(config), ['A.us']);
    assert.deepEqual(ids({ ...config, includeChannels: new Set(['F.fr', 'X.us']), excludeChannels: new Set(['A.us']) }), ['F.fr']);
});

test('a working stream is kept, even when a sharper one turns up', () => {
    const c = ch('A.us', 'A');
    const list = [{ url: 'low', channel: c, labels: [], quality: 480 }, { url: 'high', channel: c, labels: [], quality: 1080 }];
    const ok = { fails: 0, listed: true };
    const url = (state, current) => select.pickStreams(list, state, current)[0]?.url;
    assert.equal(url({ low: ok, high: ok }, {}), 'high');
    assert.equal(url({ low: ok, high: ok }, { 'A.us': 'low' }), 'low');
    assert.equal(url({ low: { fails: 1, listed: true }, high: ok }, { 'A.us': 'low' }), 'high');
    assert.equal(url({ low: { fails: 1, listed: false } }, {}), undefined);
});

test('guides match the stream, the region and the time zone', () => {
    const channel = ch('A.us', 'A');
    const feeds = [['East', 'America/New_York'], ['West', 'America/Los_Angeles']].map(([id, z]) => ({ channel: 'A.us', id, timezones: [z] }));
    const guide = (site, site_id, feed) => ({ channel: 'A.us', feed, site, site_id, lang: 'en' });
    const chosen = (url, feed, guides) => select.pickGuides([{ url, channel, feed }], guides, feeds)[0]?.options[0].site_id;
    const gb = guide('i.mjh.nz', 'PlutoTV/gb#aaaaaaaaaaaaaaaa', 'East');
    const us = guide('i.mjh.nz', 'PlutoTV/us#bbbbbbbbbbbbbbbb', 'East');
    assert.equal(chosen('http://x/1', feeds[0], [gb, us]), us.site_id);
    assert.equal(chosen('http://x/plu-aaaaaaaaaaaaaaaa.m3u8', feeds[0], [gb, us]), gb.site_id);
    assert.equal(chosen('http://x/1', feeds[1], [us]), undefined);
    assert.equal(chosen('http://x/1', feeds[0], [guide('tvtv.us', '1', 'East')]), undefined);
});

test('names cannot break out of the playlist or the channel list', () => {
    const c = ch('A.us', 'A "b"\nhttp://evil/<&>');
    const m3u = select.renderM3u([{ url: 'http://h/1', channel: c }], [], []);
    assert.equal(m3u.trim().split('\n').length, 3);
    assert.match(select.renderChannelsXml([{ id: 'A.us', name: c.name, site: 's', site_id: 'a&b"', lang: 'en' }]), /site_id="a&#38;b&#34;"/);
});

test('streams go only after repeated failures, and not when the line is down', () => {
    let state = updateState({}, new Map([['a', null], ['b', null], ['c', null], ['new', 'HTTP 404']]), 3);
    assert.equal(state.new.listed, false);
    const aFails = new Map([['a', 'HTTP 500'], ['b', null], ['c', null]]);
    state = updateState(updateState(state, aFails, 3), aFails, 3);
    assert.equal(state.a.listed, true);
    assert.deepEqual(updateState(state, new Map([['a', UNKNOWN], ['b', null], ['c', null]]), 3).a, state.a);
    assert.equal(updateState(state, aFails, 3).a.listed, false);
    assert.throws(() => updateState(state, new Map([['a', 'x'], ['b', 'x'], ['c', 'x']]), 3));
});

test('a stream has to deliver video', async (t) => {
    const ts = Buffer.alloc(4096, 0x47);
    const playlist = (...lines) => ['#EXTM3U', ...lines].join('\n');
    const pages = {
        '/good.m3u8': playlist('#EXT-X-STREAM-INF:BANDWIDTH=1', 'v/media.m3u8'),
        '/v/media.m3u8': playlist('#EXTINF:6,', 'seg.ts'), '/v/seg.ts': ts,
        '/direct': ts,
        '/gone.m3u8': playlist('#EXTINF:6,', 'missing.ts'),
        '/drm.m3u8': playlist('#EXT-X-KEY:METHOD=SAMPLE-AES,URI="skd://x"', '#EXTINF:6,', 'v/seg.ts'),
        '/vod.m3u8': playlist('#EXTINF:6,', 'v/seg.ts', '#EXT-X-ENDLIST'),
        '/page': `<html>${' '.repeat(500)}</html>`,
    };
    const server = http.createServer((req, res) => {
        if (req.url === '/moved') return res.writeHead(302, { Location: '/good.m3u8' }).end();
        if (req.url === '/busy') return res.writeHead(429, { 'Retry-After': '7' }).end();
        if (!pages[req.url]) return res.writeHead(404).end();
        res.end(pages[req.url]);
    });
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    t.after(() => { server.closeAllConnections(); server.close(); });
    const check = (p) => probe(`http://127.0.0.1:${server.address().port}${p}`, { userAgent: 'x', allow: () => {} });
    for (const p of ['/good.m3u8', '/direct', '/moved']) await check(p);
    await assert.rejects(check('/gone.m3u8'), /404/);
    await assert.rejects(check('/drm.m3u8'), /DRM/);
    await assert.rejects(check('/vod.m3u8'), /recording/);
    await assert.rejects(check('/page'), /web page/);
    await assert.rejects(check('/busy'), (e) => e.retryAfter === 7);
});

test('local addresses are refused', async () => {
    for (const u of ['http://127.0.0.1/', 'http://10.210.40.2/', 'http://[::1]/', 'http://[::ffff:192.168.1.1]/', 'http://localhost/']) {
        await assert.rejects(assertPublic(u), /local address/, u);
    }
    await assertPublic('http://1.1.1.1/');
});

test('a host that says slow down is waited for, then given up on', async () => {
    const limited = () => Object.assign(new Error('HTTP 429'), { retryAfter: 1 });
    let calls = 0;
    const urls = ['http://a/1', 'http://a/2', 'http://a/3', 'http://b/1'];
    const settings = { concurrency: 9, perHost: 2 };
    const slow = new Set();
    const ok = await probeAll(urls, settings, async () => { if (++calls === 2) throw limited(); }, slow, 5);
    assert.deepEqual([...slow], ['a']);
    assert.deepEqual([...ok.values()], [null, null, null, null]);
    const never = await probeAll(urls, settings, async (u) => { if (u.includes('//a/')) throw limited(); }, new Set(), 5);
    assert.equal(never.get('http://a/3'), UNKNOWN);
    assert.equal(never.get('http://b/1'), null);
});

test('a stale guide entry is replaced by the next one, and remembered', async () => {
    const o = (site) => ({ site, site_id: '1', lang: 'en' });
    writeFileSync(path.join(dir, 'guides.json'), JSON.stringify([
        { id: 'A.us', name: 'A', options: [o('good')] },
        { id: 'B.us', name: 'B', options: [o('stale'), o('good')] },
        { id: 'C.us', name: 'C', options: [{ ...o('stale'), site_id: '2' }] },
    ]));
    const rounds = [];
    const download = async (entries) => {
        rounds.push(entries.map((e) => `${e.id} ${e.site}`));
        return `<?xml version="1.0"?><tv date="1">\n${entries.map((e) => `<channel id="${e.id}"><display-name>x</display-name></channel>`).join('\n')}\n`
            + entries.filter((e) => e.site === 'good').map((e) => `<programme start="1" channel="${e.id}"><title>t</title></programme>`).join('\n') + '</tv>';
    };
    await refreshGuide(download);
    assert.deepEqual(rounds, [['A.us good', 'B.us stale', 'C.us stale'], ['B.us good']]);
    const guide = readFileSync(path.join(dir, 'guide.xml'), 'utf8');
    assert.deepEqual([...guide.matchAll(/<(channel id|programme [^>]*channel)="([^"]*)"/g)].map((m) => m[2]), ['A.us', 'B.us', 'A.us', 'B.us']);
    // One failure isn't held against a source; three in a row are.
    for (const first of ['B.us stale', 'B.us stale', 'B.us good']) {
        rounds.length = 0;
        await refreshGuide(download);
        assert.equal(rounds[0][1], first);
    }
    // A channel whose source is down for a night keeps its last programmes.
    await refreshGuide((entries) => download(entries.filter((e) => e.id !== 'B.us')));
    assert.match(readFileSync(path.join(dir, 'guide.xml'), 'utf8'), /<programme start="1" channel="B.us">/);
    await assert.rejects(refreshGuide(async () => '<tv></tv>'), /empty/);
});
