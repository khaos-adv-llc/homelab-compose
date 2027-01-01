import qrcode from '/vendor/qrcode.mjs';
import { appleProfile, tunnelName, wgConfig } from '/profile.js';

const $ = (sel, root = document) => root.querySelector(sel);
const DAY = 86_400_000;
const WARN_DAYS = 14;
const PLATFORMS = {
  iphone: ['iPhone or iPad', 'https://apps.apple.com/app/wireguard/id1441195209', 'the App Store'],
  android: ['Android', 'https://play.google.com/store/apps/details?id=com.wireguard.android', 'Google Play'],
  mac: ['Mac', 'https://apps.apple.com/app/wireguard/id1451685025', 'the Mac App Store'],
  windows: ['Windows', 'https://www.wireguard.com/install/', 'wireguard.com'],
  linux: ['Linux', 'https://www.wireguard.com/install/', 'wireguard.com'],
};

// Everything from the server goes through textContent, never innerHTML.
function h(tag, props = {}, ...children) {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (value === undefined || value === false || value === null) continue;
    if (key.startsWith('on')) el.addEventListener(key.slice(2), value);
    else if (key === 'class') el.className = value;
    else el.setAttribute(key, value === true ? '' : value);
  }
  el.append(...children.flat().filter((c) => c !== null && c !== undefined && c !== false));
  return el;
}

// One path per icon, on a 24 by 24 grid.
const ICONS = {
  iphone: 'M8.5 2.75h7a2 2 0 0 1 2 2v14.5a2 2 0 0 1-2 2h-7a2 2 0 0 1-2-2V4.75a2 2 0 0 1 2-2ZM10.75 5.25h2.5',
  android: 'M8.5 2.75h7a2 2 0 0 1 2 2v14.5a2 2 0 0 1-2 2h-7a2 2 0 0 1-2-2V4.75a2 2 0 0 1 2-2ZM10.5 18.5h3',
  mac: 'M5.5 5h13a1 1 0 0 1 1 1v9.5h-15V6a1 1 0 0 1 1-1ZM2.5 15.5h19v1a2 2 0 0 1-2 2h-15a2 2 0 0 1-2-2Z',
  windows: 'M4 4.5h16a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1v-10a1 1 0 0 1 1-1ZM12 16.5V20M8 20h8',
  linux: 'M4.5 4.5h15a1.5 1.5 0 0 1 1.5 1.5v12a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 18V6a1.5 1.5 0 0 1 1.5-1.5ZM7 9l3 3-3 3M12.5 15H17',
  home: 'M3.5 11 12 4l8.5 7M6 9v10.5h12V9M10 19.5v-5h4v5',
  all: 'M5 14V6.5a1 1 0 0 1 1-1h11a1 1 0 0 1 1 1V8M2.75 16.5H11.5M15 11h5a1 1 0 0 1 1 1v6.5a1 1 0 0 1-1 1h-5a1 1 0 0 1-1-1V12a1 1 0 0 1 1-1Z',
  people: 'M9 11a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7ZM2.5 19.5c0-3.3 2.9-5.5 6.5-5.5s6.5 2.2 6.5 5.5M16 4.3a3.5 3.5 0 0 1 0 6.4M18 14.4c2.1.8 3.5 2.6 3.5 5.1',
  activity: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18ZM12 7v5.2l3.5 2',
  settings: 'M4 7.5h8.5M17.5 7.5H20M15 10a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5ZM4 16.5h2.5M11.5 16.5H20M9 19a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5Z',
  person: 'M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8ZM4.5 20c0-3.5 3.3-6 7.5-6s7.5 2.5 7.5 6',
  plus: 'M12 5v14M5 12h14',
  close: 'm6.5 6.5 11 11M17.5 6.5l-11 11',
};
function s(tag, props, ...children) {
  const el = document.createElementNS('http://www.w3.org/2000/svg', tag);
  for (const [key, value] of Object.entries(props)) el.setAttribute(key, value);
  el.append(...children);
  return el;
}
const icon = (name) => s('svg', { class: 'icon', viewBox: '0 0 24 24', 'aria-hidden': 'true' }, s('path', { d: ICONS[name] }));
for (const el of document.querySelectorAll('.close')) el.append(icon('close'));

async function api(path, body) {
  let res;
  try {
    res = await fetch(`/api${path}`, body === undefined ? {} : {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
    });
  } catch { throw new Error('You seem to be offline. Check your connection and try again.'); }
  if (res.status === 401) { location.href = '/auth/login'; return new Promise(() => {}); }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || 'That did not work. Try again in a minute.');
  return data;
}

let toastTimer;
function toast(text) {
  const el = $('#toast');
  el.textContent = text;
  // Reopening puts it above any panel that is open.
  el.hidePopover?.();
  el.showPopover?.();
  el.classList.add('on');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('on'), 5000);
}

const date = (ms) => new Date(ms).toLocaleDateString(undefined, { day: 'numeric', month: 'long', year: 'numeric' });
const time = (ms) => new Date(ms).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

// Whether a device may connect, not whether it is connected: Connect can't see that.
function state(p) {
  if (p.missing) return ['Removed in UniFi', 'bad'];
  if (p.status === 'expired' || p.expiresAt <= Date.now()) return ['Expired', 'bad'];
  const days = Math.ceil((p.expiresAt - Date.now()) / DAY);
  return days <= WARN_DAYS ? [`Expires in ${plural(days, 'day')}`, 'warn'] : ['Active', ''];
}
const badge = (p) => { const [text, tone] = state(p); return h('span', { class: `state ${tone}` }, h('i', { class: `dot ${tone}` }), text); };

// ---- Dialogs --------------------------------------------------------------

function fail(dialog, message) {
  const el = $('.error', dialog);
  el.textContent = message || '';
  el.hidden = !message;
}
async function busy(button, work) {
  button.disabled = true;
  try { return await work(); } finally { button.disabled = false; }
}
document.addEventListener('click', (e) => { if (e.target.closest('[data-close]')) e.target.closest('dialog').close(); });

function confirm({ title, text, action, stop, run }) {
  const dialog = $('#confirm');
  $('#confirm-title').textContent = title;
  $('#confirm-text').textContent = text;
  fail(dialog);
  const go = $('#confirm-go');
  go.textContent = action;
  go.classList.toggle('stop', Boolean(stop));
  go.onclick = () => busy(go, async () => {
    try { await run(); dialog.close(); } catch (err) { fail(dialog, err.message); }
  });
  dialog.showModal();
}

// ---- Keys and profiles ----------------------------------------------------

const base64 = (bytes) => btoa(String.fromCharCode(...bytes));
function newKeys() {
  // X25519 key pair. The private half stays in this function's caller and in
  // the profile shown to the person; it is never sent anywhere.
  const pair = nacl.box.keyPair();
  const secret = pair.secretKey;
  secret[0] &= 248; secret[31] = (secret[31] & 127) | 64;
  return { privateKey: base64(secret), publicKey: base64(pair.publicKey) };
}

let unsaved = false;
addEventListener('beforeunload', (e) => { if (unsaved) e.preventDefault(); });
$('#result').addEventListener('cancel', (e) => e.preventDefault());

function showResult(profile, tunnel, keys) {
  const dialog = $('#result');
  const [, url, store] = PLATFORMS[profile.platform];
  const phone = ['iphone', 'android'].includes(profile.platform);
  $('#result-title').textContent = `${profile.name} is ready to connect`;
  $('#step-app').replaceChildren('Install WireGuard from ', h('a', { href: url, target: '_blank', rel: 'noreferrer' }, store), '.');
  // Only Apple's own profile format can carry on-demand rules, and it is too
  // long for a QR code, so it has to be opened on the device itself.
  const apple = ['iphone', 'mac'].includes(profile.platform) && tunnel.homeSsids.length > 0;
  const onPhone = /iPhone|iPad/.test(navigator.userAgent) || (navigator.userAgent.includes('Macintosh') && navigator.maxTouchPoints > 1);
  $('#step-auto').hidden = !apple;
  $('#auto-note').textContent = `Automatic turns it on when you leave ${tunnel.homeSsids.join(' or ')} Wi-Fi and off when you’re back.`;
  const pick = (name) => $(`[name=${name}]:checked`, dialog).value;
  const auto = () => apple && pick('auto') === 'yes';
  const text = () => wgConfig(keys.privateKey, tunnel, pick('route'));
  const draw = () => {
    const scan = phone && !auto();
    $('#step-load').textContent = auto()
      ? profile.platform === 'iphone'
        ? 'On the iPhone or iPad itself, download the profile and open it from Files. Then go to Settings, tap Profile Downloaded and install it. Open WireGuard once to finish. On another device now? Choose “When I turn it on” to get a code to scan.'
        : 'On the Mac itself, download the profile and open it. Then install it in System Settings, under General, Device Management. Open WireGuard once to finish.'
      : phone
        ? 'In WireGuard, tap +, then scan this code. Already on that device? Download the profile and open it in WireGuard.'
        : profile.platform === 'linux'
          ? 'Download the profile, then import it into your network settings or use wg-quick.'
          : 'Download the profile, then choose Import tunnel from file in WireGuard.';
    $('#qr').hidden = !scan;
    $('#download').className = scan ? 'button quiet' : 'button';
    $('#result-done').className = scan ? 'button' : 'button quiet';
    if (!scan) { $('#qr').replaceChildren(); return; }
    const code = qrcode(0, 'M');
    code.addData(text(), 'Byte');
    code.make();
    const n = code.getModuleCount();
    let d = '';
    for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) if (code.isDark(y, x)) d += `M${x} ${y}h1v1h-1z`;
    const svg = s('svg', { viewBox: `-2 -2 ${n + 4} ${n + 4}`, 'shape-rendering': 'crispEdges', role: 'img', 'aria-label': 'QR code for the WireGuard app' }, s('path', { d }));
    $('#qr').replaceChildren(svg);
  };
  $('[name=route][value=home]', dialog).checked = true;
  $(`[name=auto][value=${profile.platform === 'mac' || onPhone ? 'yes' : 'no'}]`, dialog).checked = true;
  for (const radio of dialog.querySelectorAll('[type=radio]')) radio.onchange = draw;
  $('#download').onclick = () => {
    const file = auto()
      ? { ext: 'mobileconfig', type: 'application/x-apple-aspen-config', body: appleProfile({ name: profile.name, platform: profile.platform, config: text(), endpoint: tunnel.endpoint, homeSsids: tunnel.homeSsids }) }
      : { ext: 'conf', type: 'application/octet-stream', body: text() };
    const href = URL.createObjectURL(new Blob([file.body], { type: file.type }));
    // WireGuard names a .conf tunnel after its file.
    h('a', { href, download: `${tunnelName(profile.name)}.${file.ext}` }).click();
    setTimeout(() => URL.revokeObjectURL(href), 10_000);
  };
  $('#result-done').onclick = () => {
    unsaved = false;
    keys.privateKey = '';
    $('#qr').replaceChildren();
    $('#download').onclick = null;
    dialog.close();
  };
  unsaved = true;
  draw();
  dialog.showModal();
  $('#result-title').focus();
}

// ---- My devices -----------------------------------------------------------

let me;

$('#platforms').append(...Object.entries(PLATFORMS).map(([value, [label]]) =>
  h('label', {}, h('input', { type: 'radio', name: 'platform', value, required: true }), h('span', {}, icon(value), label))));

function openAdd() {
  $('#add-form').reset();
  fail($('#add'));
  $('#add').showModal();
}
$('#add-form').addEventListener('submit', (e) => {
  e.preventDefault();
  const form = new FormData(e.target);
  busy($('[type=submit]', e.target), async () => {
    const keys = newKeys();
    try {
      const { profile, tunnel } = await api('/profiles', { name: form.get('name'), platform: form.get('platform'), publicKey: keys.publicKey });
      $('#add').close();
      showResult(profile, tunnel, keys);
      await render();
    } catch (err) { fail($('#add'), err.message); }
  });
});

const renewed = (p) => toast(`${p.name} renewed until ${date(p.expiresAt)}`);
const removedToast = (name, removed) => toast(removed ? `${name} removed` : `${name} removed here. The router isn’t answering, so its access ends once it does.`);

const offline = 'The router isn’t answering, so the old profile stops working once it does.';
const fact = (name, value) => value && h('div', {}, h('dt', {}, name), h('dd', {}, value));

// The side panel for one device. `person` is set when an administrator looks at
// someone's device; their own devices get the option to replace keys instead.
function openDevice(p, person) {
  const base = person ? '/admin/profiles' : '/profiles';
  const whose = person ? `${person}’s ${p.name}` : p.name;
  const gone = p.missing && !person;
  $('#detail-title').textContent = p.name;
  $('#detail-body').replaceChildren(
    h('div', { class: 'subject' }, h('div', { class: 'tile' }, icon(p.platform)), h('div', {}, h('p', {}, badge(p)), h('p', {}, PLATFORMS[p.platform][0]))),
    h('dl', { class: 'facts' }, ...[
      fact('Person', person), fact('VPN address', p.ip), fact('Added', date(p.createdAt)),
      fact(p.expiresAt <= Date.now() ? 'Expired' : 'Works until', date(p.expiresAt)),
    ].filter(Boolean)),
    gone ? h('p', { class: 'callout' }, 'This device was taken off the router by hand. Ask your administrator to put it back.') : '',
    person ? '' : h('div', { class: 'also' },
      h('h2', {}, 'Lost the profile?'),
      h('p', {}, 'Get a new one for this device. The current one stops working straight away.'),
      h('button', { class: 'button quiet', type: 'button', onclick: () => confirm({
        title: `Replace the keys for ${p.name}?`,
        text: 'You get a new profile to load on the device. The current one stops working straight away.',
        action: 'Replace keys',
        run: async () => {
          const keys = newKeys();
          const { profile, tunnel, removed } = await api(`/profiles/${p.id}/replace`, { publicKey: keys.publicKey });
          $('#detail').close();
          showResult(profile, tunnel, keys);
          if (!removed) toast(offline);
          await render();
        },
      }) }, 'Replace keys')));
  $('#detail-actions').replaceChildren(
    h('button', { class: 'button stop-quiet', type: 'button', onclick: () => confirm({
      title: `Remove ${whose}?`,
      text: person ? 'It can no longer reach home. They can add it again with a new profile.' : 'It can no longer reach home. You can add it again later with a new profile.',
      action: 'Remove', stop: true,
      run: async () => { const { removed } = await api(`${base}/${p.id}/revoke`, {}); $('#detail').close(); removedToast(p.name, removed); await render(); },
    }) }, 'Remove'),
    gone ? '' : h('button', { class: 'button', type: 'button', onclick: (e) => busy(e.target, async () => {
      try {
        const { profile } = await api(`${base}/${p.id}/renew`, {});
        renewed(profile);
        $('#detail').close();
        await render();
      } catch (err) { fail($('#detail'), err.message); }
    }) }, p.missing ? 'Put back' : 'Renew'));
  fail($('#detail'));
  $('#detail').showModal();
  $('#detail-title').focus();
}

// A table row that opens the side panel. The button covers the whole row.
const opener = (image, name, sub, open) => h('td', {}, h('div', { class: 'row' }, icon(image),
  h('div', {}, h('button', { type: 'button', onclick: open }, h('b', {}, name)), sub && h('small', {}, sub))));
const table = (heads, rows, label, kind = '') => h('div', { class: `card ${kind}` }, h('table', { 'aria-label': label },
  h('thead', {}, h('tr', {}, heads.map(([t, cls]) => h('th', { scope: 'col', class: cls }, t)))), h('tbody', {}, rows)));
const head = (title, sub, action) => h('div', { class: 'head' }, h('div', {}, h('h1', {}, title), sub && h('p', {}, sub)), action);
const unanswered = () => h('p', { class: 'banner', role: 'status' }, 'The router isn’t answering right now. Devices already set up may still work, but changes have to wait.');

const narrow = matchMedia('(max-width: 44rem)');
narrow.addEventListener('change', () => { if (me) render(); });
let drawn = false;
function mapView(full) {
  const room = narrow.matches ? 5 : 7;
  // Keep a place for "Add device", and for "more" when not everything fits.
  const spare = full ? 0 : 1;
  const fits = me.profiles.length + spare <= room;
  const shown = me.profiles.slice(0, fits ? room : room - spare - 1);
  const nodes = shown.map((p) => {
    const [text, tone] = state(p);
    return [tone !== 'bad', h('button', { class: 'node', type: 'button', 'aria-label': `${p.name}: ${text}`, onclick: () => openDevice(p) },
      h('span', { class: 'tile' }, icon(p.platform), h('i', { class: `dot ${tone}` })), h('span', { class: 'label' }, p.name))];
  });
  if (!fits) nodes.push([true, h('button', { class: 'node', type: 'button', onclick: () => $('#list').scrollIntoView({ behavior: 'smooth' }) }, h('span', { class: 'tile' }, `+${me.profiles.length - shown.length}`), h('span', { class: 'label' }, 'More'))]);
  if (spare) nodes.push([false, h('button', { class: 'node ghost', type: 'button', onclick: openAdd }, h('span', { class: 'tile' }, icon('plus')), h('span', { class: 'label' }, 'Add device'))]);

  const n = nodes.length;
  const wires = s('svg', { class: drawn ? 'wires' : 'wires draw', viewBox: `0 0 ${n * 100} 100`, preserveAspectRatio: 'none', 'aria-hidden': 'true' }, ...nodes.map(([on], i) => {
    const from = n * 50;
    const to = i * 100 + 50;
    return s('path', { class: on ? 'on' : 'off', d: `M${from} 0C${from} 70 ${to} 30 ${to} 100`, 'vector-effect': 'non-scaling-stroke'});
  }));
  drawn = true;
  return h('section', { class: 'card map', 'aria-label': 'Devices with access to home' },
    h('div', { class: 'root' }, h('img', { src: '/gateway.svg', alt: '', width: 240, height: 64 }), h('p', {}, 'Home')),
    wires, h('ul', { class: 'nodes' }, nodes.map(([, el]) => h('li', {}, el))),
    !me.profiles.length && h('p', { class: 'invite' }, 'Add a phone or computer to use the home network from anywhere.'));
}

function devicesView() {
  const full = me.profiles.length >= me.maxDevices;
  return [
    head('My devices', full
      ? me.maxDevices ? `You’ve used all ${me.maxDevices}. Remove one to add another.` : 'You can’t add devices at the moment.'
      : `${me.profiles.length} of ${me.maxDevices} used. Each one works for ${plural(me.validityDays, 'day')}, then you renew it here.`,
    !full && h('button', { class: 'button', type: 'button', onclick: openAdd }, icon('plus'), 'Add device')),
    !me.gatewayOk && unanswered(),
    mapView(full),
    me.profiles.length > 0 && h('div', { id: 'list' }, table([['Name'], ['Status'], ['Works until', 'opt'], ['VPN address', 'opt']], me.profiles.map((p) => h('tr', { class: 'open', 'data-id': p.id },
      opener(p.platform, p.name, PLATFORMS[p.platform][0], () => openDevice(p)),
      h('td', {}, badge(p)), h('td', { class: 'opt' }, date(p.expiresAt)), h('td', { class: 'opt' }, p.ip))), 'My devices')),
  ];
}

// ---- Administration -------------------------------------------------------

const act = (run) => (e) => busy(e.currentTarget, async () => { try { await run(); await render(); } catch (err) { toast(err.message); } });

function openPerson(u, a) {
  const url = `/admin/users/${encodeURIComponent(u.sub)}`;
  const owned = a.profiles.filter((p) => p.username === u.username);
  $('#detail-title').textContent = u.name;
  $('#detail-body').replaceChildren(
    h('div', { class: 'subject' }, h('div', { class: 'tile' }, icon('person')), h('div', {}, h('p', {}, access(u)), h('p', {}, u.email || u.username))),
    h('dl', { class: 'facts' }, fact('Username', u.username), fact('Last sign-in', date(u.lastLogin)),
      fact('Devices', owned.length ? owned.map((p) => p.name).join(', ') : 'None')),
    h('form', { class: 'also', onsubmit: (e) => {
      e.preventDefault();
      const raw = new FormData(e.target).get('limit').trim();
      busy($('button', e.target), async () => {
        try { await api(`${url}/limit`, { maxDevices: raw === '' ? null : Number(raw) }); toast(`Limit saved for ${u.name}`); $('#detail').close(); await render(); } catch (err) { fail($('#detail'), err.message); }
      });
    } },
    h('label', { class: 'field' }, 'Device limit', h('input', { name: 'limit', type: 'number', inputmode: 'numeric', min: 0, max: 50, value: u.maxDevices ?? '', placeholder: `${a.settings.maxDevices}, like everyone` })),
    h('p', { class: 'note' }, 'Leave it empty to use the limit in Settings.'),
    h('button', { class: 'button quiet', type: 'submit' }, 'Save limit')));
  $('#detail-actions').replaceChildren(u.self ? h('button', { class: 'button quiet', type: 'button', 'data-close': true }, 'Close')
    : u.blocked
      ? h('button', { class: 'button', type: 'button', onclick: act(async () => { await api(`${url}/unblock`, {}); $('#detail').close(); toast(`Access switched on for ${u.name}`); }) }, 'Switch on access')
      : h('button', { class: 'button stop-quiet', type: 'button', onclick: () => confirm({
        title: `Switch off access for ${u.name}?`, text: 'All their devices are removed and they can’t sign in here until you switch access back on.', action: 'Switch off access', stop: true,
        run: async () => {
          const { removed } = await api(`${url}/block`, {});
          $('#detail').close();
          toast(removed ? `Access switched off for ${u.name}` : 'Access switched off. The router isn’t answering, so their devices drop once it does.');
          await render();
        },
      }) }, 'Switch off access'));
  fail($('#detail'));
  $('#detail').showModal();
  $('#detail-title').focus();
}
const access = (u) => h('span', { class: `state ${u.blocked ? 'bad' : ''}` }, h('i', { class: `dot ${u.blocked ? 'bad' : ''}` }), u.blocked ? 'Access off' : 'Access on');

const admin = {
  all: (a) => [
    head('All devices', `${plural(a.profiles.length, 'device')} added through Connect`),
    a.removing.length > 0 && h('p', { class: 'banner bad' }, `Still to be taken off the router: ${a.removing.map((r) => `${r.username} ${r.name}`).join(', ')}. Connect retries every minute.`),
    a.profiles.length ? table([['Name'], ['Person', 'opt'], ['Status'], ['Works until', 'opt'], ['VPN address', 'opt']], a.profiles.map((p) => h('tr', { class: 'open', 'data-id': p.id },
      opener(p.platform, p.name, narrow.matches ? p.person : PLATFORMS[p.platform][0], () => openDevice(p, p.person)),
      h('td', { class: 'opt' }, p.person), h('td', {}, badge(p)), h('td', { class: 'opt' }, date(p.expiresAt)), h('td', { class: 'opt' }, p.ip))), 'All devices')
      : h('p', { class: 'card empty' }, 'Nobody has added a device yet.'),
    a.others.length > 0 && h('div', { class: 'sub' }, h('h2', {}, 'Added in UniFi'), h('p', {}, 'On the same VPN server, but not made here. Connect leaves them alone; change them in UniFi.')),
    a.others.length > 0 && table([['Name'], ['VPN address']], a.others.map((o) => h('tr', {}, h('td', {}, o.name || 'Unnamed'), h('td', {}, o.ip || ''))), 'Added in UniFi'),
  ],
  people: (a) => [
    head('People', 'Anyone who has signed in. Add people in Authentik.'),
    table([['Name'], ['Access'], ['Devices', 'opt'], ['Last sign-in', 'opt']], a.users.map((u) => h('tr', { class: 'open', 'data-id': u.sub },
      opener('person', u.name, u.email || u.username, () => openPerson(u, a)),
      h('td', {}, access(u)), h('td', { class: 'opt' }, `${u.devices} of ${u.maxDevices ?? a.settings.maxDevices}`), h('td', { class: 'opt' }, date(u.lastLogin)))), 'People'),
  ],
  activity: (a) => [
    head('Activity', 'The last 200 changes'),
    a.activity.length
      ? table([['What happened'], ['When', 'end']], a.activity.map((x) => h('tr', {}, h('td', {}, h('b', {}, x.actor), ` ${x.action} ${x.target}`), h('td', { class: 'end' }, time(x.at)))), 'Activity', 'log')
      : h('p', { class: 'card empty' }, 'Changes to devices and people appear here.'),
  ],
  settings: (a) => [
    head('Settings'),
    h('form', { class: 'card', onsubmit: (e) => {
      e.preventDefault();
      const f = new FormData(e.target);
      busy($('button', e.target), async () => {
        try { await api('/admin/settings', { validityDays: Number(f.get('days')), maxDevices: Number(f.get('devices')) }); toast('Settings saved'); await render(); } catch (err) { toast(err.message); }
      });
    } },
    h('label', { class: 'setting' }, h('span', {}, h('b', {}, 'Days until a device expires'), h('small', {}, 'Applies from the next time a device is added or renewed.')),
      h('input', { name: 'days', type: 'number', inputmode: 'numeric', min: 1, max: 730, required: true, value: a.settings.validityDays })),
    h('label', { class: 'setting' }, h('span', {}, h('b', {}, 'Devices per person'), h('small', {}, 'You can set a different limit for someone under People.')),
      h('input', { name: 'devices', type: 'number', inputmode: 'numeric', min: 0, max: 50, required: true, value: a.settings.maxDevices })),
    h('div', { class: 'save' }, h('button', { class: 'button', type: 'submit' }, 'Save'))),
    h('div', { class: 'card' }, h('div', { class: 'setting' },
      h('span', {}, h('b', {}, 'Router'), h('small', { class: a.gateway.ok === false ? 'state bad' : '' },
        a.gateway.ok === null ? 'Checking…' : a.gateway.ok ? `Connected, checked ${new Date(a.gateway.checkedAt).toLocaleTimeString(undefined, { timeStyle: 'short' })}` : a.gateway.error)),
      h('button', { class: 'button quiet', type: 'button', onclick: act(() => api('/admin/refresh', {})) }, 'Check now'))),
  ],
};

// ---- Shell ----------------------------------------------------------------

const PAGES = { devices: ['My devices', 'home'], all: ['All devices', 'all'], people: ['People', 'people'], activity: ['Activity', 'activity'], settings: ['Settings', 'settings'] };
$('#nav').append(...Object.entries(PAGES).map(([id, [label, image]]) => h('a', { href: `#${id}` }, icon(image), h('span', {}, label))));

// Redrawing replaces the row a panel was opened from, so put focus back on it.
let origin;
for (const dialog of document.querySelectorAll('dialog')) dialog.addEventListener('close', () => { if (origin && !document.querySelector('dialog[open]')) $(`tr[data-id="${CSS.escape(origin)}"] button`)?.focus({ preventScroll: true }); });
document.addEventListener('click', (e) => { const row = e.target.closest('tr[data-id]'); if (row) origin = row.dataset.id; else if (!e.target.closest('dialog')) origin = null; }, true);
// A click on the dimmed page closes a side panel, except the one-time profile.
for (const id of ['#detail', '#add']) $(id).addEventListener('mousedown', (e) => { if (e.target === e.currentTarget && e.clientX < e.currentTarget.getBoundingClientRect().left) e.currentTarget.close(); });

let turn = 0;
async function render() {
  const mine = ++turn;
  const main = $('#main');
  try {
    me = await api('/me');
    const wanted = location.hash.slice(1);
    const page = me.user.admin && admin[wanted] ? wanted : 'devices';
    let view;
    if (page === 'devices') view = devicesView();
    else {
      const a = await api('/admin');
      view = admin[page](a);
      if (a.gateway.ok === false) view.splice(1, 0, h('p', { class: 'banner bad', role: 'status' }, a.gateway.error));
    }
    if (mine !== turn) return; // a newer render has started
    $('#who').textContent = me.user.name;
    $('#nav').hidden = !me.user.admin;
    $('#gateway').hidden = false;
    $('#gateway').replaceChildren(h('i', { class: `dot ${me.gatewayOk ? '' : 'bad'}` }), h('span', {}, me.gatewayOk ? 'Router connected' : 'Router not answering'));
    for (const a of document.querySelectorAll('#nav a')) {
      if (a.hash === `#${page}`) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current');
    }
    document.title = page === 'devices' ? 'Connect' : `${PAGES[page][0]} – Connect`;
    main.replaceChildren(...view.filter(Boolean));
  } catch (err) {
    if (mine !== turn) return;
    main.replaceChildren(h('p', { class: 'banner bad', role: 'alert' }, err.message), h('button', { class: 'button quiet', type: 'button', onclick: render }, 'Try again'));
  }
}
addEventListener('hashchange', async () => { await render(); scrollTo(0, 0); $('#main').focus({ preventScroll: true }); });
$('#logout').addEventListener('click', async () => {
  try { await api('/logout', {}); location.href = '/signed-out'; } catch (err) { toast(err.message); }
});
render();
