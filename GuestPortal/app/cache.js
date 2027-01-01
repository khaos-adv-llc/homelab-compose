// Small in-memory cache for the public services behind the guide. Simultaneous
// requests share one call, and an outage shows the last good answer for a while.
export function createCache({ max = 500, now = Date.now } = {}) {
  const entries = new Map();
  return async function cached(key, ttlMs, load, { staleMs = 0 } = {}) {
    const hit = entries.get(key);
    if (hit?.pending) return hit.pending;
    if (hit && now() - hit.at < ttlMs) return hit.value;
    const pending = Promise.resolve().then(load).then(
      (value) => {
        entries.delete(key);
        entries.set(key, { at: now(), value });
        while (entries.size > max) entries.delete(entries.keys().next().value);
        return value;
      },
      (err) => {
        if (hit && now() - hit.at < staleMs) { entries.set(key, hit); return hit.value; }
        entries.delete(key);
        throw err;
      },
    );
    entries.set(key, { ...hit, pending });
    return pending;
  };
}

export async function getJson(url, { body, timeoutMs = 8_000, fetch: get = fetch } = {}) {
  const res = await get(url, {
    signal: AbortSignal.timeout(timeoutMs),
    headers: { accept: 'application/json', ...(body ? { 'content-type': 'application/json' } : {}) },
    ...(body ? { method: 'POST', body: JSON.stringify(body) } : {}),
  });
  if (!res.ok) { await res.body?.cancel(); throw Object.assign(new Error(`${new URL(url).host} answered ${res.status}`), { status: res.status }); }
  return res.json();
}
