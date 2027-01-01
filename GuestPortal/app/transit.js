// Departures, connections and fares from transport.opendata.ch: free, no
// account. Fares come from the national fare service and are the normal price of
// a single ticket. Nobody publishes the saver prices; only SBB's shop shows them.
import { getJson } from './cache.js';

const BASE = 'https://transport.opendata.ch/v1';
const DAY = 86_400_000;

// "2027-01-04T09:25:00+0100", which Date doesn't accept without the colon.
const time = (text) => (text ? Date.parse(text.replace(/([+-]\d\d)(\d\d)$/, '$1:$2')) : null);
const isStation = (s) => /^\d{7}$/.test(s?.id ?? '');

// Opens SBB's shop on exactly this connection, ready to buy.
export function sbbLink(lang, { from, to, departs }) {
  const stop = (s) => `${encodeURIComponent(s.name).replace(/%20/g, '+')}_I${s.id}`;
  const day = departs.slice(0, 10);
  const clock = departs.slice(11, 16).replace(':', '_');
  return `https://www.sbb.ch/${lang}?stops=${stop(from)}%7E${stop(to)}&day=${day}&time=${clock}&moment=dep&selected_trip=0&trip=0_0`;
}

export function createTransit({ cached, fetch }) {
  const ask = (path, query) => getJson(`${BASE}/${path}?${new URLSearchParams(query)}`, { fetch });

  const stops = (query) => cached(`stops ${query.toLowerCase()}`, DAY, async () => {
    const answer = await ask('locations', { query, type: 'station' });
    return answer.stations.filter((s) => isStation(s) && s.name).slice(0, 8).map((s) => ({ id: s.id, name: s.name }));
  });

  const departures = (stop, hub) => cached(`board ${stop.id} ${hub.id}`, 30_000, async () => {
    const answer = await ask('stationboard', { id: stop.id, limit: 24 });
    return answer.stationboard.map((j) => {
      const ahead = hub.id !== stop.id && j.passList.slice(1).find((p) => p.station?.id === hub.id);
      const planned = time(j.stop.departure);
      const expected = time(j.stop.prognosis?.departure) ?? planned;
      return {
        line: j.number || j.category,
        to: j.to,
        at: expected,
        late: Math.max(0, Math.round((expected - planned) / 60_000)),
        // Minutes to the hub, or null when this one goes the other way.
        hub: ahead ? Math.round((time(ahead.arrival ?? ahead.departure) - planned) / 60_000) : null,
      };
    });
  }, { staleMs: 5 * 60_000 });

  function fare(connection) {
    const rides = connection.sections.filter((s) => s.journey);
    // The stops on the way are part of the key: Aarau to Zürich costs more via
    // Baden than via Lenzburg.
    const key = rides.map((s) => [s.journey.category, s.journey.number, s.journey.operator, ...s.journey.passList.map((p) => p.station?.id)].join()).join(' ');
    return cached(`fare ${key}`, 7 * DAY, async () => {
      const { fares } = await getJson(`${BASE}/fare`, { body: connection, fetch });
      const second = fares?.['2nd'];
      return Number.isFinite(second?.full) && Number.isFinite(second?.halfFare) ? { full: second.full, half: second.halfFare } : null;
    }).catch(() => null); // no price is better than no connection
  }

  async function trips({ from, to, date, clock }) {
    const connections = await cached(`trip ${from.id} ${to.id} ${date} ${clock}`, 60_000, async () =>
      (await ask('connections', { from: from.id, to: to.id, date, time: clock, limit: 4 })).connections);
    return Promise.all(connections.filter((c) => c.sections.some((s) => s.journey)).slice(0, 4).map(async (c) => ({
      departs: c.from.departure,
      arrives: c.to.arrival,
      minutes: Math.round((time(c.to.arrival) - time(c.from.departure)) / 60_000),
      changes: c.transfers,
      late: c.from.delay || 0,
      from: { id: c.from.station.id, name: c.from.station.name },
      to: { id: c.to.station.id, name: c.to.station.name },
      legs: c.sections.filter((s) => s.journey).map((s) => ({
        line: s.journey.category === 'B' || s.journey.category === 'T' ? s.journey.number : `${s.journey.category}${s.journey.category === 'S' ? '' : ' '}${/^\d{1,3}$/.test(s.journey.number ?? '') ? s.journey.number.replace(/^0+/, '') : ''}`.trim(),
        bus: s.journey.category === 'B' || s.journey.category === 'T',
        from: s.departure.station.name,
        at: s.departure.departure,
        platform: s.departure.platform || null,
      })),
      fare: await fare(c),
    })));
  }

  return { stops, departures, trips };
}

// What to tell someone about the price. Only the normal fare is a known number;
// the saver offers are named with the price they have to beat.
export function advise({ trips, half, back, date, today, saver }) {
  const prices = trips.map((t) => t.fare && (half ? t.fare.half : t.fare.full)).filter((p) => p !== null && p !== undefined);
  if (!prices.length) return null;
  const single = Math.min(...prices);
  const total = single * (back ? 2 : 1);
  const from = half ? saver.half : saver.full;
  return {
    single,
    total,
    varies: Math.max(...prices) > single,
    // On a short hop there is little to save, so don't send people looking.
    supersaver: single >= 8,
    dayPass: total > from ? { from, tooLate: date <= today } : null,
  };
}
