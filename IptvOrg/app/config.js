const list = (name, fallback = '') =>
    (process.env[name] ?? fallback).split(',').map((s) => s.trim()).filter(Boolean);
const number = (name, fallback) => {
    const n = Number(process.env[name] ?? fallback);
    if (!(n > 0)) throw new Error(`${name} must be a positive number`);
    return n;
};

export default {
    port: number('PORT', 8080),
    dataDir: process.env.DATA_DIR ?? '/data',
    epgDir: process.env.EPG_DIR ?? '/epg',
    api: 'https://iptv-org.github.io/api',
    tv7Url: process.env.TV7_URL ?? 'https://api.init7.net/tvchannels.m3u',

    countries: new Set(list('COUNTRIES', 'US,UK,IE')),
    languages: new Set(list('LANGUAGES', 'eng')), // empty means any
    excludeCategories: new Set(list('EXCLUDE_CATEGORIES', 'religious,shop,legislative')),
    excludeChannels: new Set(list('EXCLUDE_CHANNELS')),
    includeChannels: new Set(list('INCLUDE_CHANNELS')),

    // Must match what Dispatcharr sends, or the check proves nothing.
    userAgent: process.env.USER_AGENT ?? 'TiviMate/5.1.6 (Android 12)',
    checkHours: number('CHECK_HOURS', 6),
    guideHours: number('GUIDE_HOURS', 12),
    guideDays: number('GUIDE_DAYS', 2),
    maxFails: number('MAX_FAILS', 3),
    concurrency: number('CONCURRENCY', 40),
    perHost: number('PER_HOST', 4),
};
