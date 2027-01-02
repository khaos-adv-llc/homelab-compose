const $ = (s, root = document) => root.querySelector(s);
const form = $('#trip-form');
const result = $('#trip');

const swiss = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Zurich', hour: '2-digit', minute: '2-digit', hour12: false });
form.elements.time.value = swiss.format(new Date()).replace(/^24/, '00');

// Departures: every 30 seconds while someone is looking.
async function buses() {
  if (document.hidden) return;
  try {
    const res = await fetch('api/buses');
    if (res.ok) $('#buses').innerHTML = await res.text();
  } catch { /* the next try may work */ }
}
setInterval(buses, 30_000);
document.addEventListener('visibilitychange', buses);

// Stop names while typing
let typing;
let asked = '';
form.elements.stop.addEventListener('input', (e) => {
  clearTimeout(typing);
  const q = e.target.value.trim();
  if (q.length < 2 || q === asked) return;
  typing = setTimeout(async () => {
    asked = q;
    try {
      const res = await fetch(`api/stops?${new URLSearchParams({ q })}`);
      if (!res.ok || asked !== q) return;
      $('#stops').replaceChildren(...(await res.json()).map((s) => Object.assign(document.createElement('option'), { value: s.name })));
    } catch { /* typing the full name still works */ }
  }, 250);
});

const note = (text) => result.replaceChildren(Object.assign(document.createElement('p'), { className: 'empty', textContent: text }));
let latest = 0;
async function search() {
  if (!form.elements.stop.value.trim()) { form.elements.stop.focus(); return; }
  const turn = ++latest;
  const data = new FormData(form);
  note(result.dataset.busy);
  try {
    const res = await fetch(`api/trip?${new URLSearchParams(data)}`);
    const text = await res.text();
    if (turn !== latest) return;
    if (!res.ok && !res.headers.get('content-type')?.startsWith('text/html')) throw new Error();
    result.innerHTML = text;
  } catch { if (turn === latest) note(result.dataset.down); }
  if (turn === latest) result.scrollIntoView({ block: 'nearest' });
}
form.addEventListener('submit', (e) => { e.preventDefault(); document.activeElement?.blur(); search(); });
form.addEventListener('change', (e) => {
  if (e.target.name === 'way') { const s = $('[data-out]', form); s.textContent = s.dataset[e.target.value]; }
  // Once there is a result, keep it in step with the switches.
  if (['way', 'half', 'back'].includes(e.target.name) && result.childElementCount && form.elements.stop.value.trim()) search();
});

// Start with a handful of places. A category always shows all of its own.
const FEW = 6;
const places = [...document.querySelectorAll('.places > li')];
const allPlaces = $('#all-places');
let wantsAll = false;
function fewPlaces() {
  if (!allPlaces) return;
  const fold = !wantsAll && places.length > FEW + 1;
  places.forEach((li, i) => { li.hidden = fold && i >= FEW; });
  allPlaces.hidden = !fold;
}
fewPlaces();
allPlaces?.addEventListener('click', () => {
  wantsAll = true;
  fewPlaces();
  $('summary', places[FEW]).focus();
});

document.addEventListener('click', (e) => {
  const chip = e.target.closest('[data-stop]');
  const go = e.target.closest('[data-go]');
  const cat = e.target.closest('button[data-cat]');
  if (chip) { form.elements.stop.value = chip.dataset.stop; search(); }
  if (go) {
    form.elements.stop.value = go.dataset.go;
    if (form.elements.way.value !== 'out') $('[name=way][value=out]', form).click();
    $('#tickets').scrollIntoView();
    search();
  }
  if (cat) {
    for (const b of document.querySelectorAll('button[data-cat]')) b.setAttribute('aria-pressed', String(b === cat));
    for (const li of document.querySelectorAll('.places > li')) li.hidden = Boolean(cat.dataset.cat) && li.dataset.cat !== cat.dataset.cat;
    if (cat.dataset.cat) allPlaces.hidden = true; else fewPlaces();
  }
});

// The lamp. Only the latest wish is sent while one is on its way, and the page
// isn't redrawn under a finger.
const lamp = $('#lamp');
if (lamp) {
  const say = (text) => { $('#lamp-note').textContent = text; };
  let touched = 0;
  let sending = false;
  let next = null;
  const refresh = async ({ force = false } = {}) => {
    const busy = () => sending || Date.now() - touched < 4000;
    if (document.hidden || (!force && busy())) return;
    const before = touched;
    try {
      const res = await fetch('api/lamp');
      if (!res.ok) return;
      const text = await res.text();
      if (touched !== before || sending) return;
      const focused = lamp.contains(document.activeElement) && document.activeElement.dataset.lamp;
      lamp.innerHTML = text;
      if (focused) $(`[data-lamp=${focused}]`, lamp)?.focus();
    } catch { /* the next try may work */ }
  };
  const send = async (change) => {
    touched = Date.now();
    next = change;
    if (sending) return;
    sending = true;
    let ok = true;
    let redraw = false;
    while (next) {
      const now = next;
      next = null;
      redraw ||= 'on' in now;
      try {
        ok = (await fetch('api/lamp', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(now) })).ok;
      } catch { ok = false; }
    }
    sending = false;
    say(ok ? '' : lamp.dataset.down);
    // Lamps take a moment to report what they did.
    if (redraw || !ok) setTimeout(refresh, 700, { force: true });
  };
  lamp.addEventListener('click', (e) => {
    const button = e.target.closest('[role=switch]');
    if (!button) return;
    const on = button.getAttribute('aria-checked') !== 'true';
    button.setAttribute('aria-checked', String(on));
    send({ on });
  });
  lamp.addEventListener('input', () => { touched = Date.now(); });
  lamp.addEventListener('change', (e) => { if (e.target.type === 'range') send({ [e.target.dataset.lamp]: Number(e.target.value) }); });
  setInterval(refresh, 10_000);
  document.addEventListener('visibilitychange', () => refresh());
}
