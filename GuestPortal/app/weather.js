// Seven days of weather from Open-Meteo: free for private use, no account.
import { getJson } from './cache.js';

// WMO weather codes, down to what fits on a painted board.
export function kind(code) {
  if (code <= 1) return 'sun';
  if (code === 2) return 'partly';
  if (code === 3) return 'cloud';
  if (code === 45 || code === 48) return 'fog';
  if ((code >= 71 && code <= 77) || code === 85 || code === 86) return 'snow';
  if (code >= 95) return 'storm';
  return 'rain';
}

const ROUGH = { sun: 0, partly: 0, cloud: 1, fog: 1, rain: 3, snow: 3, storm: 4 };

export function createWeather({ cached, place, fetch }) {
  const url = `https://api.open-meteo.com/v1/forecast?${new URLSearchParams({
    latitude: place.lat, longitude: place.lon, timezone: 'Europe/Zurich', forecast_days: '7',
    current: 'temperature_2m,weather_code',
    daily: 'weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max',
  })}`;
  return () => cached('weather', 20 * 60_000, async () => {
    const w = await getJson(url, { fetch });
    const days = w.daily.time.map((date, i) => ({
      date,
      kind: kind(w.daily.weather_code[i]),
      high: Math.round(w.daily.temperature_2m_max[i]),
      low: Math.round(w.daily.temperature_2m_min[i]),
      rain: w.daily.precipitation_probability_max[i] ?? 0,
    }));
    if (days.length !== 7) throw new Error('Unexpected forecast');
    return { now: { temp: Math.round(w.current.temperature_2m), kind: kind(w.current.weather_code) }, days };
  }, { staleMs: 6 * 3_600_000 });
}

export const isWet = (day) => ['rain', 'snow', 'storm'].includes(day.kind);

// The day to be outside, or null when no day stands out.
export function bestDay(days) {
  const score = (d) => ROUGH[d.kind] * 25 + d.rain;
  const sorted = days.toSorted((a, b) => score(a) - score(b));
  return score(sorted[0]) <= 45 && score(sorted.at(-1)) - score(sorted[0]) >= 25 ? sorted[0] : null;
}
