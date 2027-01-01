const $ = (s, root = document) => root.querySelector(s);
const LANGS = { en: 'English', de: 'Deutsch', fr: 'Français', it: 'Italiano' };
const CATS = { sights: 'Sights', outdoors: 'Outdoors', food: 'Food and drink', family: 'Families', trip: 'Day trips' };
const DAYS = [[1, 'Mon'], [2, 'Tue'], [3, 'Wed'], [4, 'Thu'], [5, 'Fri'], [6, 'Sat'], [0, 'Sun']];
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const PAGES = { guests: 'Guests', page: 'Guest page', places: 'Things to do', travel: 'Travel', lamp: 'Lamp', settings: 'Settings' };

// Everything from the server goes through textContent, never innerHTML.
function h(tag, props = {}, ...children) {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (value === undefined || value === false || value === null) continue;
    if (key.startsWith('on')) el.addEventListener(key.slice(2), value);
    else if (key === 'value') el.value = value;
    else el.setAttribute(key === 'cls' ? 'class' : key, value === true ? '' : value);
  }
  el.append(...children.flat(3).filter((c) => c !== null && c !== undefined && c !== false));
  return el;
}

async function api(path, body) {
  let res;
  try {
    res = await fetch(`/api${path}`, body === undefined ? {} : { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  } catch { throw new Error('The server can’t be reached. Check your connection and try again.'); }
  if (res.status === 401) { location.href = '/auth/login'; return new Promise(() => {}); }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || 'That didn’t work. Try again.');
  return data;
}

let data;
let toastTimer;
const toast = (text) => { const t = $('#toast'); t.textContent = text; clearTimeout(toastTimer); toastTimer = setTimeout(() => { t.textContent = ''; }, 5000); };
const day = (ms) => new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Zurich', weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' }).format(ms);
const moment = (ms) => new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Zurich', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }).format(ms);
const iso = (ms) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Zurich' }).format(ms);
const plus = (date, days) => { const d = new Date(`${date}T12:00:00Z`); d.setUTCDate(d.getUTCDate() + days); return d.toISOString().slice(0, 10); };
const LATER = 'Saved, but the router didn’t confirm it. It’s retried every minute.';

const current = () => (Object.hasOwn(PAGES, location.hash.slice(1)) ? location.hash.slice(1) : 'guests');
async function load() { data = await api('/'); draw(); }

function draw({ focus = false } = {}) {
  const page = current();
  $('#wifi').textContent = data.settings.wifiName;
  $('#nav').replaceChildren(...Object.entries(PAGES).map(([id, name]) => h('li', {}, h('a', { href: `#${id}`, 'aria-current': id === page && 'page' }, name))));
  const g = data.gateway;
  const banner = $('#gateway');
  // Renewal starts a month ahead, so two weeks left means it keeps failing.
  const cert = data.https && (!data.https.ok ? 'The guide’s certificate is missing or has expired, so iPhones may show a warning. Signing in still works.'
    : data.https.until - Date.now() < 14 * 86_400_000 && `The guide’s certificate runs out on ${new Date(data.https.until).toLocaleDateString('en-GB', { day: 'numeric', month: 'long' })} and isn’t being renewed.`);
  const certNote = cert && `${cert} The log of guest-cert has the reason.`;
  banner.hidden = g.ok !== false && !g.waiting && !certNote;
  banner.className = g.ok === false ? 'banner bad' : 'banner';
  banner.textContent = g.ok !== false && !g.waiting ? certNote || '' : g.ok === false ? `The router isn’t answering, so new guests can’t connect. Guests already online stay online. ${g.error}` : `Waiting for the router to disconnect ${g.waiting} ${g.waiting === 1 ? 'device' : 'devices'}.`;
  document.title = `${PAGES[page]} – ${data.settings.wifiName}`;
  $('#main').replaceChildren(...VIEWS[page]());
  if (focus) { $('#main').focus(); scrollTo(0, 0); }
}

// Runs a change with its button held down, then shows the fresh state.
async function change(button, work, done) {
  button.disabled = true;
  try {
    const result = await work();
    $('#dialog').close();
    toast(result?.done === false ? LATER : done);
    await load();
    return result;
  } catch (err) { toast(err.message); return null; } finally { button.disabled = false; }
}

function dialog(title, body, foot, onsubmit, leave = 'Cancel') {
  const d = $('#dialog');
  const close = h('button', { type: 'button', cls: 'button quiet', onclick: () => d.close() }, leave);
  const error = h('p', { cls: 'bad', role: 'alert' });
  const form = h('form', { onsubmit: async (e) => {
    e.preventDefault();
    const button = e.submitter;
    button.disabled = true;
    error.textContent = '';
    try { await onsubmit(new FormData(form), form); } catch (err) { error.textContent = err.message; } finally { button.disabled = false; }
  } }, h('h2', { id: 'dialog-title' }, title), body, error, h('div', { cls: 'foot' }, close, foot));
  d.replaceChildren(form);
  if (!d.open) d.showModal();
  return form;
}
const confirm = (title, text, action, work, done) => dialog(title, h('p', {}, text), [h('button', { cls: 'button danger' }, action)], async () => {
  const r = await work();
  $('#dialog').close();
  toast(r?.done === false ? LATER : done);
  await load();
});
const field = (label, input, hint) => h('label', { cls: 'field' }, label, hint && h('small', {}, hint), input);

// ---- Guests ----------------------------------------------------------------

const MESSAGE = {
  en: (w, c, d) => `Our guest WiFi is called “${w}”. Join it and enter the code ${c} on the page that opens. It works until ${d}, on all your devices.`,
  de: (w, c, d) => `Unser Gäste-WLAN heisst «${w}». Verbinde dich damit und gib auf der Seite, die sich öffnet, den Code ${c} ein. Er gilt bis ${d}, für alle deine Geräte.`,
  fr: (w, c, d) => `Notre WiFi invité s’appelle « ${w} ». Connectez-vous et saisissez le code ${c} sur la page qui s’ouvre. Il est valable jusqu’au ${d}, sur tous vos appareils.`,
  it: (w, c, d) => `Il nostro WiFi per gli ospiti si chiama «${w}». Collegati e inserisci il codice ${c} nella pagina che si apre. Vale fino al ${d}, su tutti i tuoi dispositivi.`,
};
const LOCALE = { en: 'en-GB', de: 'de-CH', fr: 'fr-CH', it: 'it-CH' };

function share(pass) {
  const text = h('textarea', { readonly: true, rows: 4, 'aria-label': 'Message' });
  const write = (lang) => {
    const until = new Intl.DateTimeFormat(LOCALE[lang], { timeZone: 'Europe/Zurich', day: 'numeric', month: 'long' }).format(pass.expiresAt);
    text.value = MESSAGE[lang](data.settings.wifiName, pass.code, until);
    text.lang = lang;
  };
  write('en');
  dialog(`Guest code for ${pass.name}`, [
    h('p', { cls: 'code-big' }, pass.code),
    h('p', { cls: 'soft' }, `Works until the end of ${day(pass.expiresAt)}, on up to ${pass.maxDevices} ${pass.maxDevices === 1 ? 'device' : 'devices'}.`),
    field('Message language', h('select', { onchange: (e) => write(e.target.value) }, Object.entries(LANGS).map(([id, n]) => h('option', { value: id }, n)))), text,
  ], [h('button', { cls: 'button' }, 'Copy message')], async () => {
    try { await navigator.clipboard.writeText(text.value); } catch { text.select(); throw new Error('Copying is blocked in this browser. The text is selected, so copy it by hand.'); }
    $('#dialog').close();
    toast('Message copied');
  }, 'Close');
}

function editPass(pass) {
  const s = data.settings;
  const last = pass ? iso(pass.expiresAt) : plus(data.today, s.passDays);
  dialog(pass ? `Change the pass for ${pass.name}` : 'New guest pass', [
    field('Who is it for?', h('input', { name: 'name', value: pass?.name ?? '', maxlength: 60, required: true, autocomplete: 'off', placeholder: 'Anna and Tom' })),
    h('div', { cls: 'pair' },
      field('Last day', h('input', { type: 'date', name: 'lastDay', value: last, min: data.today, required: true })),
      field('Devices allowed', h('input', { type: 'number', name: 'maxDevices', value: pass?.maxDevices ?? s.passDevices, min: 1, max: 50, required: true }))),
  ], [h('button', { cls: 'button' }, pass ? 'Save changes' : 'Create pass')], async (f) => {
    const body = { name: f.get('name'), lastDay: f.get('lastDay'), maxDevices: Number(f.get('maxDevices')) };
    const r = await api(pass ? `/passes/${pass.id}` : '/passes', body);
    await load();
    if (pass) { $('#dialog').close(); toast(r.done ? 'Pass changed' : LATER); } else share(data.passes.find((p) => p.id === r.id));
  });
}

const passRow = (p) => h('li', {},
  h('div', { cls: 'row' },
    h('div', {}, h('h3', {}, p.name), h('p', { cls: 'soft' }, p.active ? `Until the end of ${day(p.expiresAt)}` : `Ended ${day(p.expiresAt)}`, `, ${p.devices.length} of ${p.maxDevices} devices used`)),
    p.active && h('span', { cls: 'pass-code' }, p.code),
    h('div', { cls: 'acts' }, p.active && h('button', { type: 'button', cls: 'text', onclick: () => share(p) }, 'Share'),
      h('button', { type: 'button', cls: 'text', onclick: () => editPass(p) }, p.active ? 'Change' : 'Renew'),
      h('button', { type: 'button', cls: 'text', onclick: () => (p.active
        ? confirm(`End the pass for ${p.name}?`, 'Their devices are disconnected and the code stops working.', 'End pass', () => api(`/passes/${p.id}/end`, {}), 'Pass ended')
        : confirm(`Delete the pass for ${p.name}?`, 'This removes the name and the code for good.', 'Delete pass', () => api(`/passes/${p.id}/end`, {}), 'Pass deleted')) }, p.active ? 'End' : 'Delete'))),
  p.devices.length > 0 && h('ul', { cls: 'devices' }, p.devices.map((d) => h('li', {}, h('span', {}, d.name || 'Unnamed device'),
    h('span', { cls: d.here ? 'good' : 'soft' }, d.here ? 'On the WiFi now' : `Last seen ${moment(d.lastAt)}`),
    h('button', { type: 'button', cls: 'text', 'aria-label': `Remove ${d.name || 'unnamed device'}`, onclick: () => confirm(`Remove ${d.name || 'this device'}?`, 'It’s disconnected right away. Anyone who still has the code can connect it again.', 'Remove device', () => api('/devices/remove', { mac: d.mac }), 'Device removed') }, 'Remove')))));

function guests() {
  const active = data.passes.filter((p) => p.active);
  const ended = data.passes.filter((p) => !p.active);
  const add = () => h('button', { type: 'button', cls: 'button', onclick: () => editPass() }, 'New guest pass');
  return [
    h('div', { cls: 'head' }, h('div', {}, h('h1', {}, 'Guests'), h('p', { cls: 'soft' }, 'Only people with a guest pass get online.')), active.length > 0 && add()),
    active.length ? h('ul', { cls: 'rows' }, active.map(passRow))
      : h('div', { cls: 'empty' }, h('h2', {}, 'No one has a pass right now'), h('p', {}, 'Create one for your next guests. You get a code to send them, and it stops working after their last day.'), add()),
    data.others.length > 0 && h('section', { cls: 'form' }, h('div', {}, h('h2', {}, 'Let in through UniFi'), h('p', { cls: 'soft' }, 'These devices have no pass. Someone authorised them in UniFi, so they can only be removed there.')),
      h('ul', { cls: 'rows' }, data.others.map((o) => h('li', {}, `${o.name || 'Unnamed device'} (${o.mac})`)))),
    ended.length > 0 && h('details', {}, h('summary', {}, `Ended passes (${ended.length})`), h('p', { cls: 'soft' }, 'Deleted automatically 30 days after they end.'), h('ul', { cls: 'rows' }, ended.map(passRow))),
  ].filter(Boolean);
}

// ---- Texts in four languages -----------------------------------------------

// fields: [key, label, max, rows, hint]
function texts(value, fields, required) {
  const draft = Object.fromEntries(fields.map(([key]) => [key, { ...value[key] }]));
  let lang = 'en';
  const hint = h('p', { cls: 'soft' });
  const inputs = fields.map(([key, label, max, rows, help]) => {
    const input = h(rows ? 'textarea' : 'input', { maxlength: max, rows, oninput: () => { draft[key][lang] = input.value; status(); } });
    return { key, input, el: field(label, input, help) };
  });
  const buttons = Object.entries(LANGS).map(([id, name]) => h('button', { type: 'button', 'data-lang': id, onclick: () => show(id) }, name));
  function status() {
    const missing = Object.keys(LANGS).filter((l) => l !== 'en' && fields.some(([key]) => draft[key].en?.trim() && !draft[key][l]?.trim()));
    hint.textContent = missing.length ? `Not fully translated: ${missing.map((l) => LANGS[l]).join(', ')}. Those guests see the English text instead.` : 'Guests see the language of their device.';
  }
  function show(id) {
    lang = id;
    for (const b of buttons) b.setAttribute('aria-pressed', String(b.dataset.lang === id));
    for (const { key, input } of inputs) { input.value = draft[key][id] ?? ''; input.lang = id; input.placeholder = id === 'en' ? '' : (draft[key].en ?? '').slice(0, 80); }
    status();
  }
  show('en');
  return { draft, el: [h('div', { cls: 'langs', role: 'group', 'aria-label': 'Language you are writing in' }, buttons), hint, inputs.map((i) => i.el)] };
}

const save = (label = 'Save changes') => h('div', {}, h('button', { cls: 'button' }, label));
const settingsForm = (form, blocks, collect, done = 'Saved') => h('form', { cls: 'form', onsubmit: (e) => {
  e.preventDefault();
  change(e.submitter, async () => api(`/settings/${form}`, await collect(new FormData(e.target))), done);
} }, blocks, save());

function guestPage() {
  const s = data.settings;
  const t = texts(s, [['title', 'Heading', 60], ['intro', 'Introduction', 240, 2], ['notice', 'Message for today', 240, 2, 'Optional. Shown under the heading, for example “Breakfast is at 9”.'],
    ['house', 'House notes', 4000, 8, 'Optional. Anything guests ask about: keys, bins, heating, checkout. Leave an empty line between topics.']]);
  return [h('div', { cls: 'head' }, h('div', {}, h('h1', {}, 'Guest page'), h('p', { cls: 'soft' }, 'The message, notes and contact only show once someone is connected.')),
    h('a', { cls: 'button quiet', href: '/preview/?state=code', target: '_blank' }, 'View sign-in page')),
  settingsForm('page', [h('div', { cls: 'block' }, t.el), h('div', { cls: 'block' },
    field('WiFi name', h('input', { name: 'wifiName', value: s.wifiName, maxlength: 32, required: true }), 'As it appears on your guests’ phones. Changing it here doesn’t rename the network in UniFi.'),
    h('div', { cls: 'pair' }, field('Your name', h('input', { name: 'hostName', value: s.hostName, maxlength: 60 })), field('Your phone number', h('input', { name: 'hostPhone', type: 'tel', value: s.hostPhone, maxlength: 30 }))))],
  (f) => ({ ...t.draft, wifiName: f.get('wifiName'), hostName: f.get('hostName'), hostPhone: f.get('hostPhone') }))];
}

// ---- Stops -----------------------------------------------------------------

let pickers = 0;
function stopPicker(label, value, { hint, optional } = {}) {
  const id = `stops-${++pickers}`;
  const known = new Map(value ? [[value.name, value]] : []);
  const list = h('datalist', { id });
  let timer;
  const find = async (q) => { const found = await api(`/stops?${new URLSearchParams({ q })}`); for (const s of found) known.set(s.name, s); return found; };
  const input = h('input', { list: id, value: value?.name ?? '', autocomplete: 'off', maxlength: 80, required: !optional, oninput: () => {
    clearTimeout(timer);
    const q = input.value.trim();
    if (q.length < 2 || known.has(q)) return;
    timer = setTimeout(async () => { try { const found = await find(q); if (input.value.trim() === q) list.replaceChildren(...found.map((s) => h('option', { value: s.name }))); } catch { /* checked again on saving */ } }, 250);
  } });
  return { el: [field(label, input, hint), list], input, async read() {
    const q = input.value.trim();
    if (!q) return null;
    if (!known.has(q)) await find(q);
    const hit = known.get(q);
    if (!hit) { input.focus(); throw new Error(`No stop is called exactly “${q}”. Choose one from the list as you type.`); }
    return hit;
  } };
}

function travel() {
  const s = data.settings;
  const home = stopPicker('Your bus stop', s.homeStop, { hint: 'Departures and tickets start here.' });
  const hub = stopPicker('Main station', s.hub, { hint: 'Buses that go here are listed first.' });
  const list = h('div', { cls: 'pair' });
  const dests = [];
  const add = (v) => { const p = stopPicker(`Destination ${dests.length + 1}`, v, { optional: true }); dests.push(p); list.append(h('div', {}, p.el)); return p; };
  for (const d of s.destinations) add(d);
  return [h('div', { cls: 'head' }, h('h1', {}, 'Travel')), settingsForm('travel', [
    h('div', { cls: 'block' }, h('div', { cls: 'pair' }, h('div', {}, home.el), h('div', {}, hub.el))),
    h('div', { cls: 'block' }, h('h2', {}, 'Popular destinations'), h('p', { cls: 'soft' }, 'One-tap buttons in the ticket search. Empty one to remove it.'), list,
      h('div', {}, h('button', { type: 'button', cls: 'button quiet', onclick: () => { if (dests.length < 10) add(null).input.focus(); else toast('You can list up to 10 destinations.'); } }, 'Add destination'))),
    h('div', { cls: 'block' }, h('h2', {}, 'Saver Day Pass'), h('p', { cls: 'soft' }, 'SBB’s starting prices in 2nd class. The guest page suggests the pass when a trip costs more than this. SBB changes them about once a year: ', h('a', { href: 'https://www.sbb.ch/en/offers/saver-day-pass', target: '_blank', rel: 'noopener noreferrer' }, 'check the price')),
      h('div', { cls: 'pair' }, field('With Half Fare Travelcard (CHF)', h('input', { type: 'number', name: 'saverHalf', value: s.saverHalf, min: 1, max: 500, required: true })), field('Without (CHF)', h('input', { type: 'number', name: 'saverFull', value: s.saverFull, min: 1, max: 500, required: true })))),
  ], async (f) => ({ homeStop: await home.read(), hub: await hub.read(), destinations: (await Promise.all(dests.map((d) => d.read()))).filter(Boolean), saverHalf: Number(f.get('saverHalf')), saverFull: Number(f.get('saverFull')) }))];
}

// ---- Things to do ----------------------------------------------------------

const nameOf = (p) => p.title.en || Object.values(p.title).find(Boolean);

function editPlace(place) {
  const p = place ?? { title: {}, text: {}, category: 'food', indoor: true, hidden: false, price: '', hours: '', link: '', closed: [], season: null, stop: null };
  const t = texts(p, [['title', 'Name', 80], ['text', 'Description', 500, 3]]);
  const near = stopPicker('Nearest stop', p.stop, { optional: true, hint: 'Optional. Adds a “How to get there” button.' });
  const month = (name, v) => h('select', { name }, h('option', { value: '' }, 'All year'), MONTHS.map((m, i) => h('option', { value: i + 1, selected: v === i + 1 }, m)));
  const box = (name, label, on, value = 'on') => h('label', { cls: 'check' }, h('input', { type: 'checkbox', name, value, checked: on }), label);
  dialog(place ? `Change ${nameOf(p)}` : 'Add a place', [t.el,
    h('div', { cls: 'pair' }, field('Category', h('select', { name: 'category' }, Object.entries(CATS).map(([id, n]) => h('option', { value: id, selected: id === p.category }, n)))), field('Price', h('input', { name: 'price', value: p.price, maxlength: 40, placeholder: 'CHF 12' }), 'Enter 0 for “Free”.')),
    field('Website', h('input', { name: 'link', type: 'url', value: p.link, maxlength: 300, placeholder: 'https://' })), h('div', {}, near.el),
    field('Opening times', h('input', { name: 'hours', value: p.hours, maxlength: 60, placeholder: '10:00–17:00' })),
    h('fieldset', {}, h('legend', {}, 'Closed on'), h('div', { cls: 'checks' }, DAYS.map(([d, n]) => box('closed', n, p.closed.includes(d), d)))),
    h('div', { cls: 'pair' }, field('Open from', month('from', p.season?.[0])), field('Open until the end of', month('until', p.season?.[1]))),
    h('div', { cls: 'checks' }, box('indoor', 'Indoors (comes first on wet days)', p.indoor), box('hidden', 'Hide from guests', p.hidden)),
  ], [h('button', { cls: 'button' }, place ? 'Save changes' : 'Add place')], async (f) => {
    const [from, until] = [Number(f.get('from')), Number(f.get('until'))];
    if (Boolean(from) !== Boolean(until)) throw new Error('Choose both months, or leave both on “All year”.');
    await api(place ? `/places/${place.id}` : '/places', { ...t.draft, category: f.get('category'), price: f.get('price'), hours: f.get('hours'), link: f.get('link'), closed: f.getAll('closed').map(Number), season: from ? [from, until] : null, indoor: f.has('indoor'), hidden: f.has('hidden'), stop: await near.read() });
    $('#dialog').close();
    toast(place ? 'Place changed' : 'Place added');
    await load();
  });
}

function places() {
  const move = async (p, step) => {
    try { await api(`/places/${p.id}/move`, { step }); await load(); } catch (err) { toast(err.message); return; }
    $(`[data-move="${p.id}${step}"]`)?.focus();
  };
  const last = data.places.length - 1;
  return [h('div', { cls: 'head' }, h('div', {}, h('h1', {}, 'Things to do'), h('p', { cls: 'soft' }, 'In your order. Closed places move to the end, and indoor ones come first on wet days.')), h('button', { type: 'button', cls: 'button', onclick: () => editPlace() }, 'Add a place')),
    data.places.length ? h('ul', { cls: 'rows' }, data.places.map((p, i) => h('li', {}, h('div', { cls: 'row' },
      h('div', {}, h('h3', {}, nameOf(p)), h('p', { cls: 'soft' }, p.hidden ? 'Hidden from guests' : CATS[p.category])),
      h('div', { cls: 'acts' },
        h('button', { type: 'button', cls: 'text', 'data-move': `${p.id}-1`, 'aria-label': `Move ${nameOf(p)} up`, disabled: i === 0, onclick: () => move(p, -1) }, 'Up'),
        h('button', { type: 'button', cls: 'text', 'data-move': `${p.id}1`, 'aria-label': `Move ${nameOf(p)} down`, disabled: i === last, onclick: () => move(p, 1) }, 'Down'),
        h('button', { type: 'button', cls: 'text', 'aria-label': `Change ${nameOf(p)}`, onclick: () => editPlace(p) }, 'Change'),
        h('button', { type: 'button', cls: 'text', 'aria-label': `Remove ${nameOf(p)}`, onclick: () => confirm(`Remove ${nameOf(p)}?`, 'To take it off the page for a while, choose Change and hide it instead.', 'Remove place', () => api(`/places/${p.id}/remove`, {}), 'Place removed') }, 'Remove'))))))
      : h('div', { cls: 'empty' }, h('p', {}, 'Nothing here yet. Add the places you’d send a friend to.'))];
}

// ---- The lamp --------------------------------------------------------------

function lamp() {
  const s = data.settings.lamp;
  const head = h('div', { cls: 'head' }, h('div', {}, h('h1', {}, 'Lamp'), h('p', { cls: 'soft' }, 'One lamp your guests can switch, dim and make warmer or cooler. Only devices with internet access on the guest WiFi see it.')));
  const body = h('div', {}, h('p', { cls: 'soft' }, 'Asking Home Assistant…'));
  api('/lamps').then((found) => {
    if (!found.connected) { body.replaceChildren(h('div', { cls: 'empty' }, h('h2', {}, 'Home Assistant isn’t connected'), h('p', {}, 'Add GUEST_PORTAL_HA_TOKEN in Infisical and redeploy. The setup notes of GuestPortal explain how.'))); return; }
    const t = texts(s, [['name', 'Name guests see', 40]]);
    // Keep a choice Home Assistant no longer lists, rather than changing it silently.
    const options = (list, value, none) => [h('option', { value: '' }, none), value && !list.some((x) => x.id === value) && h('option', { value, selected: true }, `${value} (not found)`),
      list.map((x) => h('option', { value: x.id, selected: x.id === value }, x.name))];
    body.replaceChildren(settingsForm('lamp', [
      h('div', { cls: 'block' }, h('label', { cls: 'check' }, h('input', { type: 'checkbox', name: 'show', checked: s.show }), 'Show the lamp to guests'),
        field('Lamp', h('select', { name: 'entity' }, options(found.lamps, s.entity, 'Choose a lamp'))),
        field('Manual override', h('select', { name: 'hold' }, options(found.holds, s.hold, 'None')), 'Optional. A Home Assistant toggle that’s turned on whenever a guest uses the lamp, so your automation leaves it alone.')),
      h('div', { cls: 'block' }, t.el),
    ], (f) => ({ lamp: { show: f.has('show'), entity: f.get('entity'), hold: f.get('hold'), name: t.draft.name } })));
  }).catch((err) => { body.replaceChildren(h('p', { cls: 'bad' }, err.message)); });
  return [head, body];
}

function settings() {
  const s = data.settings;
  const number = (name, label, max, hint, min = 0) => field(label, h('input', { type: 'number', name, value: s[name], min, max, required: true }), hint);
  return [h('div', { cls: 'head' }, h('h1', {}, 'Settings')), settingsForm('access', [
    h('div', { cls: 'block' }, h('h2', {}, 'New guest passes'), h('p', { cls: 'soft' }, 'What a new pass starts with. You can change it for each guest.'), h('div', { cls: 'pair' }, number('passDays', 'Nights', 365), number('passDevices', 'Devices', 50, null, 1))),
    h('div', { cls: 'block' }, h('h2', {}, 'Speed limit per device'), h('p', { cls: 'soft' }, 'In Mbit/s. 0 means no limit. Applies the next time a device connects.'), h('div', { cls: 'pair' }, number('downMbps', 'Download', 10000), number('upMbps', 'Upload', 10000))),
  ], (f) => Object.fromEntries([...f].map(([k, v]) => [k, Number(v)]))),
  h('details', {}, h('summary', {}, 'Recent changes'), h('ul', { cls: 'log' }, data.activity.map((a) => h('li', {}, h('time', {}, moment(a.at)), `${a.actor} ${a.action}`))))];
}

const VIEWS = { guests, page: guestPage, places, travel, lamp, settings };
addEventListener('hashchange', () => { if (data) draw({ focus: true }); });
$('#logout').addEventListener('click', async () => { try { await api('/logout', {}); location.href = '/signed-out'; } catch (err) { toast(err.message); } });
// Keep "on the WiFi now" current, without disturbing anyone who is typing.
setInterval(() => { if (!document.hidden && data && current() === 'guests' && !$('#dialog').open && !$('details[open]')) load().catch(() => {}); }, 30_000);
load().catch((err) => { $('#main').replaceChildren(h('p', { cls: 'bad' }, err.message)); });
