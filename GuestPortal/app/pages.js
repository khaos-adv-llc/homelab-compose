// The guest pages, drawn on the server: they have to work inside the small
// sign-in window phones open, and before there is any internet.
import { LANGS, T, fmt, pick } from './i18n.js';
import { bestDay, isWet } from './weather.js';
import { advise, sbbLink } from './transit.js';

class Safe { constructor(s) { this.s = s; } toString() { return this.s; } }
const ENT = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
const out = (v) => {
  if (v === null || v === undefined || v === false) return '';
  if (v instanceof Safe) return v.s;
  if (Array.isArray(v)) return v.map(out).join('');
  return String(v).replace(/[&<>"']/g, (c) => ENT[c]);
};
// Every value is escaped unless it was made by html`` itself.
export const html = (strings, ...values) => new Safe(strings.reduce((a, s, i) => a + out(values[i - 1]) + s));

// ---- The gable: seven painted boards under a roof, one per day -------------

const petals = (n, d) => Array.from({ length: n }, (_, i) => html`<path d="${d}" transform="rotate(${(360 / n) * i})"/>`);
const CLOUD = 'M-31 12a13 13 0 0 1 4-25 18 18 0 0 1 33-5 15 15 0 0 1 24 10 11 11 0 0 1-1 20Z';
const MOTIF = {
  sun: html`<g class="ochre">${petals(8, 'M0-13C8-19 8-28 0-36-8-28-8-19 0-13Z')}</g><circle r="10" class="ochre"/><circle r="4.5" class="hole"/>`,
  partly: html`<g class="ochre" transform="translate(7 -10) scale(.8)">${petals(8, 'M0-13C8-19 8-28 0-36-8-28-8-19 0-13Z')}<circle r="10"/></g><path class="lime edge" transform="translate(-2 12) scale(.92)" d="${CLOUD}"/>`,
  cloud: html`<path class="lime" transform="translate(4 -9) scale(.72)" opacity=".55" d="${CLOUD}"/><path class="lime edge" transform="translate(-2 10)" d="${CLOUD}"/>`,
  fog: html`<g class="line lime-line"><path d="M-30-18q7.5-8 15 0t15 0 15 0 15 0"/><path d="M-30-3q7.5-8 15 0t15 0 15 0 15 0"/><path d="M-30 12q7.5-8 15 0t15 0 15 0 15 0"/></g>`,
  rain: html`<path class="lime" transform="translate(0 -13) scale(.8)" d="${CLOUD}"/><g class="sky">${[[-17, 8], [0, 14], [17, 8]].map(([x, y]) => html`<path transform="translate(${x} ${y})" d="M0-5C5 3 6 7 6 10A6 6 0 0 1-6 10C-6 7-5 3 0-5Z"/>`)}</g>`,
  snow: html`<g class="line lime-line">${petals(6, 'M0 0V-33M0-20-8-28M0-20 8-28')}</g><circle r="5" class="lime"/>`,
  storm: html`<path class="lime" transform="translate(0 -13) scale(.8)" d="${CLOUD}"/><path class="ochre" d="M4-2-13 20H-2L-7 38 13 13H2L9-2Z"/>`,
};

function gable(weather, L, f) {
  const top = (x) => Math.abs(x - 350) * 0.3 + 14;
  const H = 214;
  const boards = weather.days.map((day, i) => {
    const [a, b] = [i * 100, i * 100 + 100];
    const ridge = a < 350 && b > 350;
    const edge = (dy, inset) => {
      const pts = [[a + inset, top(a + inset) + dy], ...(ridge ? [[350, top(350) + dy]] : []), [b - inset, top(b - inset) + dy]];
      return pts;
    };
    const shape = (inset) => [...edge(inset, inset), ...edge(H - inset, inset).reverse()].map((p) => p.map((n) => +n.toFixed(1)).join()).join(' ');
    const mid = top(a + 50) + (ridge ? 4 : 0);
    return html`<g class="board ${day.kind}"><polygon class="wood" points="${shape(0)}"/><polygon class="trim" points="${shape(7)}"/>
<text x="${a + 50}" y="${mid + 45}" class="day">${f.short(day.date)}</text><g transform="translate(${a + 50} ${mid + 95})">${MOTIF[day.kind]}</g>
<text x="${a + 50}" y="${mid + 168}" class="high">${day.high}°</text><text x="${a + 50}" y="${mid + 193}" class="low">${day.low}°</text></g>`;
  });
  const roof = [[-6, top(-6) - 2], [350, 12], [706, top(706) - 2]].map((p) => p.join()).join(' ');
  return html`<svg class="gable" viewBox="-6 0 712 336" aria-hidden="true" focusable="false">${boards}<polyline class="roof" points="${roof}"/></svg>
<ul class="sr">${weather.days.map((d, i) => html`<li>${L.weatherDay(i ? f.weekday(d.date) : L.today, L.kinds[d.kind], d.high, d.low, d.rain)}</li>`)}</ul>`;
}

function weatherBlock(weather, L, f) {
  if (!weather) return html`<p class="sky-line">${L.noWeather}</p>`;
  const best = bestDay(weather.days);
  return html`<section class="weather" aria-label="${L.weatherTitle}">${gable(weather, L, f)}
<p class="sky-line">${L.nowIs(weather.now.temp, L.kinds[weather.now.kind])} ${best && (best === weather.days[0] ? L.bestToday : L.best(f.weekday(best.date)))}</p></section>`;
}

// ---- Buses -----------------------------------------------------------------

export function busBlock(board, { lang, settings, now = Date.now() }) {
  const L = T[lang];
  const f = fmt(lang);
  if (!board) return html`<p class="empty">${L.busDown}</p>`;
  const groups = new Map();
  for (const d of board) {
    if (d.at < now - 30_000) continue;
    const key = d.hub === null ? d.to : 'hub';
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(d);
  }
  if (!groups.size) return html`<p class="empty">${L.noBus}</p>`;
  const sorted = [...groups].sort(([a], [b]) => (b === 'hub') - (a === 'hub')).slice(0, 4);
  const mins = (d) => Math.max(0, Math.floor((d.at - now) / 60_000));
  return html`<ul class="board-list">${sorted.map(([key, [next, ...rest]]) => html`<li>
<div class="bus-to"><span class="line-no"><span class="sr">${L.bus} </span>${next.line}</span><div><strong>${L.towards(key === 'hub' ? settings.hub.name : next.to)}</strong>
${(key === 'hub' || rest.length > 0) && html`<span class="soft then">${key === 'hub' && html`<span>${L.rideTime(next.hub)}</span>`}${rest.length > 0 && html`<span>${L.then(rest.slice(0, 2).map((d) => f.clock(d.at)).join(', '))}</span>`}</span>`}</div></div>
<div class="bus-when"><strong class="count">${mins(next) < 1 ? L.nowShort : mins(next) < 60 ? html`${mins(next)} <small>${L.min}</small>` : f.clock(next.at)}</strong>
${next.late > 0 && html`<span class="soft late">${L.late(next.late)}</span>`}</div></li>`)}</ul>`;
}

// ---- The lamp --------------------------------------------------------------

export function lampBlock(light, { lang }) {
  const L = T[lang];
  if (!light) return html`<p class="empty">${L.lampDown}</p>`;
  const slide = (name, label, min, max, value, step) => html`<div class="slide"><label for="lamp-${name}">${label}</label>
<input type="range" id="lamp-${name}" data-lamp="${name}" class="${name}" min="${min}" max="${max}" step="${step}" value="${value}"></div>`;
  return html`<button type="button" class="toggle" role="switch" data-lamp="on" aria-checked="${String(light.on)}" aria-labelledby="h-lamp"><span class="knob"></span><span class="when-on">${L.lampOn}</span><span class="when-off">${L.lampOff}</span></button>
${light.on && light.brightness !== null && slide('brightness', L.brightness, 1, 100, light.brightness, 1)}
${light.on && light.kelvin !== null && slide('kelvin', L.warmth, light.min, light.max, light.kelvin, 1)}`;
}

// ---- Tickets ---------------------------------------------------------------

export const tripNote = (text) => html`<p class="empty" role="alert">${text}</p>`;

export function tripBlock({ trips, half, back, date, today, lang, settings }) {
  const L = T[lang];
  const f = fmt(lang);
  const at = (iso) => iso.slice(11, 16);
  const { from } = trips[0];
  const { to } = trips.at(-1);
  const advice = advise({ trips, half, back, date, today, saver: { half: settings.saverHalf, full: settings.saverFull } });
  const own = (t) => t.fare && (half ? t.fare.half : t.fare.full);
  return html`<h3>${L.tripHead(from.name, to.name)}</h3><p class="soft">${f.day(date)}</p>
${advice && html`<div class="advice"><p class="price-head">${L.priceHead(f.chf(advice.total), back)} ${advice.varies && L.priceVaries}</p>
${advice.supersaver || advice.dayPass ? html`<p>${L.cheaper}</p><dl>
${advice.supersaver && html`<div><dt>${L.supersaver[0]}</dt><dd>${L.supersaver[1]}</dd></div>`}
${advice.dayPass && html`<div><dt>${L.dayPass[0]}</dt><dd>${advice.dayPass.tooLate ? L.dayPassLate : html`${L.dayPass[1](f.chf(advice.total), f.chf(advice.dayPass.from))} <a href="${L.dayPassUrl}" target="_blank" rel="noopener noreferrer">${L.dayPassLink}</a>`}</dd></div>`}</dl>`
    : html`<p>${L.priceOnly}</p>`}</div>`}
<p class="soft">${L.sbbDefault(half)}</p>
<ol class="trips">${trips.map((t) => html`<li><div class="times"><strong>${at(t.departs)} – ${at(t.arrives)}</strong>
<span class="soft">${L.duration(Math.floor(t.minutes / 60), t.minutes % 60)}, ${L.changes(t.changes)}</span></div>
<ul class="legs">${t.legs.map((g) => html`<li><span class="line-no ${g.bus ? '' : 'rail'}">${g.line}</span><span class="soft">${at(g.at)} ${g.from}${!g.bus && g.platform && html`, ${L.platform(g.platform)}`}</span></li>`)}</ul>
<div class="buy"><span class="fare">${own(t) ? html`<strong>${f.chf(own(t))}</strong> <span class="soft">${L.perWay}</span>` : html`<span class="soft">${L.noFare}</span>`}</span>
<a class="button" href="${sbbLink(lang, t)}" target="_blank" rel="noopener noreferrer">${L.buy}<span class="sr">, ${at(t.departs)}</span></a></div></li>`)}</ol>`;
}

function tripForm(settings, L, today) {
  return html`<form id="trip-form" class="trip-form" novalidate>
<fieldset class="switch"><legend class="sr">${L.tripTitle}</legend>
<label><input type="radio" name="way" value="out" checked> <span>${L.there}</span></label><label><input type="radio" name="way" value="home"> <span>${L.backHere}</span></label></fieldset>
<label class="field" for="stop"><span data-out="${L.to}" data-home="${L.fromWhere}">${L.to}</span></label>
<input id="stop" name="stop" list="stops" autocomplete="off" autocapitalize="words" spellcheck="false" maxlength="80" placeholder="Zürich HB" required>
<datalist id="stops"></datalist>
${settings.destinations.length > 0 && html`<div class="chips" role="group" aria-label="${L.popular}">${settings.destinations.map((d) => html`<button type="button" class="chip" data-stop="${d.name}">${d.name}</button>`)}</div>`}
<details class="more"><summary>${L.options}</summary><div class="pair"><label class="field">${L.date}<input type="date" name="date" value="${today}" min="${today}" required></label>
<label class="field">${L.time}<input type="time" name="time" required></label></div>
<label class="check"><input type="checkbox" name="half"> <span>${L.half}</span></label>
<label class="check"><input type="checkbox" name="back"> <span>${L.both}</span></label></details>
<button class="button" type="submit">${L.search}</button></form>
<div id="trip" aria-live="polite" data-busy="${L.searching}" data-down="${L.tripDown}"></div>`;
}

// ---- Things to do ----------------------------------------------------------

export function openState(place, date) {
  const [, month] = date.split('-').map(Number);
  const day = new Date(`${date}T12:00:00Z`).getUTCDay();
  if (place.season) {
    const [a, b] = place.season;
    if (a <= b ? month < a || month > b : month < a && month > b) return 'season';
  }
  return place.closed.includes(day) ? 'closed' : 'open';
}

function placesBlock(places, { lang, L, f, today, wet }) {
  const rank = (p) => (openState(p, today) === 'open' ? 0 : 2) + (wet && !p.indoor ? 1 : 0);
  const shown = places.filter((p) => !p.hidden).map((p, i) => ({ p, i })).sort((a, b) => rank(a.p) - rank(b.p) || a.i - b.i).map((x) => x.p);
  if (!shown.length) return html`<p class="empty">${L.noPlaces}</p>`;
  const cats = Object.keys(L.cats).filter((c) => shown.some((p) => p.category === c));
  const days = (p) => {
    if (!p.closed.length) return null;
    const open = [1, 2, 3, 4, 5, 6, 0].filter((d) => !p.closed.includes(d));
    return open.length <= 2 ? L.onlyOn(f.list(open.map(f.dayName))) : L.closedOn(f.list(p.closed.toSorted((a, b) => (a || 7) - (b || 7)).map(f.dayName)));
  };
  return html`${wet && html`<p>${L.wetToday}</p>`}
${cats.length > 1 && html`<div class="chips filter" role="group" aria-label="${L.placesTitle}"><button type="button" class="chip" aria-pressed="true" data-cat="">${L.all}</button>${cats.map((c) => html`<button type="button" class="chip" aria-pressed="false" data-cat="${c}">${L.cats[c]}</button>`)}</div>`}
<ul class="places">${shown.map((p) => {
    const state = openState(p, today);
    const facts = [p.season && L.season(f.month(p.season[0]), f.month(p.season[1])), days(p), p.hours, p.price === '0' ? L.free : p.price, p.indoor ? L.indoor : L.outdoor].filter(Boolean);
    return html`<li data-cat="${p.category}"><details><summary><h3>${pick(p.title, lang)}</h3><span class="soft">${L.cats[p.category]}${state !== 'open' && html` <span class="shut">${L.closedToday}</span>`}</span></summary>
<div class="place"><p>${pick(p.text, lang)}</p><ul class="facts">${facts.map((x) => html`<li>${x}</li>`)}</ul>
<p class="links">${p.stop && html`<button type="button" class="text" data-go="${p.stop.name}">${L.go}<span class="sr">: ${pick(p.title, lang)}</span></button>`}
${p.link && html`<a href="${p.link}" target="_blank" rel="noopener noreferrer">${L.website}<span class="sr">: ${pick(p.title, lang)}</span></a>`}</p></div></details></li>`;
  })}</ul>
<button type="button" class="quiet" id="all-places" hidden>${L.showAll(shown.length)}</button>
<p class="soft">${L.checkHours} <a href="https://www.aarauinfo.ch/veranstaltungen" target="_blank" rel="noopener noreferrer">${L.events}</a></p>`;
}

// ---- Whole page ------------------------------------------------------------

const lines = (text) => text.split(/\n{2,}/).map((p) => html`<p>${p.split('\n').map((l, i) => html`${i > 0 && html`<br>`}${l}`)}</p>`);

function join(state, error, L) {
  const problem = error && html`<p class="error" role="alert" id="problem">${L.errors[error]}</p>`;
  if (state === 'known') {
    return html`<form class="join" method="post" action="connect"><h2>${L.knownTitle}</h2><p>${L.knownText}</p>${problem}
<button class="button big" data-busy="${L.connecting}">${L.connect}</button></form>`;
  }
  return html`<form class="join" method="post" action="connect"><label for="code">${L.codeLabel}</label>
<div class="code-row"><input id="code" name="code" class="code" autocomplete="off" autocapitalize="characters" autocorrect="off" spellcheck="false" enterkeyhint="go" maxlength="20" placeholder="ABCD-EFGH" required aria-describedby="${error ? 'problem ' : ''}code-hint" ${error && html`aria-invalid="true"`}>
<button class="button big" data-busy="${L.connecting}">${L.connect}</button></div>
${problem}<p class="soft" id="code-hint">${L.codeHint}</p><p class="soft">${L.privacy}</p></form>`;
}

export function page({ lang, state, error, settings, weather, board, showLamp, light, places, guestUrl, today, preview }) {
  const L = T[lang];
  const f = fmt(lang);
  const inside = state === 'online' || state === 'away';
  const title = pick(settings.title, lang);
  const notice = pick(settings.notice, lang);
  const house = pick(settings.house, lang);
  const address = guestUrl.replace(/^https?:\/\//, '');
  return String(html`<!doctype html>
<html lang="${lang}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="color-scheme" content="light dark"><meta name="theme-color" content="#e6ecea" media="(prefers-color-scheme: light)"><meta name="theme-color" content="#15212d" media="(prefers-color-scheme: dark)">
<meta name="format-detection" content="telephone=no"><title>${settings.wifiName}</title><link rel="icon" href="icon.svg">
<link rel="preload" href="fonts/display.woff2" as="font" type="font/woff2" crossorigin><link rel="stylesheet" href="guest.css">${inside && html`<script src="guest.js" defer></script>`}${!inside && html`<script src="join.js" defer></script>`}</head>
<body class="${inside ? 'inside' : 'outside'}"><a class="skip" href="#main">${L.skip}</a>
<header class="top"><p class="wifi">${settings.wifiName}</p><nav aria-label="${L.language}"><ul>${Object.entries(LANGS).map(([code, name]) => html`<li><a href="?lang=${code}" lang="${code}" hreflang="${code}" aria-label="${name}" ${code === lang && html`aria-current="true"`}>${code.toUpperCase()}</a></li>`)}</ul></nav></header>
<main id="main"><div class="hero">${weatherBlock(weather, L, f)}
<div class="hello"><h1>${title}</h1><p class="intro">${pick(settings.intro, lang)}</p>
${inside ? html`<p class="status">${preview ? L.previewNow : state === 'online' ? L.onlineNow(settings.wifiName) : L.awayNow} ${state === 'online' && !preview && html`${L.keep} <strong>${address}</strong>`}</p>
${notice && html`<div class="notice">${lines(notice)}</div>`}` : join(state, error, L)}</div></div>
${inside && html`<div class="guide">${showLamp && html`<section class="lamp" aria-labelledby="h-lamp"><h2 id="h-lamp">${pick(settings.lamp.name, lang)}</h2><div id="lamp" data-down="${L.lampFailed}">${lampBlock(light, { lang })}</div><p id="lamp-note" class="error" role="alert"></p></section>`}
<section class="buses" aria-labelledby="h-bus"><div><h2 id="h-bus">${L.busTitle(settings.homeStop.name)}</h2><div id="buses">${busBlock(board, { lang, settings })}</div></div></section>
<section class="tickets" id="tickets" aria-labelledby="h-trip"><h2 id="h-trip">${L.tripTitle}</h2>${tripForm(settings, L, today)}</section>
<section class="todo" aria-labelledby="h-todo"><h2 id="h-todo">${L.placesTitle}</h2>${placesBlock(places, { lang, L, f, today, wet: Boolean(weather && isWet(weather.days[0])) })}</section>
<section class="house" aria-labelledby="h-house"><h2 id="h-house">${L.houseTitle}</h2><div class="house-grid">${house && html`<div class="notes">${lines(house)}</div>`}
${(settings.hostName || settings.hostPhone) && html`<div><h3>${L.contact}</h3><p>${settings.hostName}${settings.hostName && settings.hostPhone && html`<br>`}${settings.hostPhone && html`<a href="tel:${settings.hostPhone.replace(/[^+\d]/g, '')}">${settings.hostPhone}</a>`}</p></div>`}
<div><h3>${L.emergency}</h3><ul class="numbers">${L.numbers.map(([n, what]) => html`<li><a href="tel:${n}">${n}</a> ${what}</li>`)}</ul></div></div></section>
<footer class="soft">${L.sources}</footer></div>`}</main></body></html>`);
}
