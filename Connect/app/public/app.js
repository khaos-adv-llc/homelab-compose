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
  el.classList.add('on');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('on'), 5000);
}

const date = (ms) => new Date(ms).toLocaleDateString(undefined, { day: 'numeric', month: 'long', year: 'numeric' });
const time = (ms) => new Date(ms).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

function state(p) {
  if (p.missing) return ['Taken off the router by hand', 'bad'];
  if (p.status === 'expired' || p.expiresAt <= Date.now()) return ['Expired. Renew it to use it again', 'bad'];
  const days = Math.ceil((p.expiresAt - Date.now()) / DAY);
  return days <= WARN_DAYS ? [`Expires in ${plural(days, 'day')}`, 'warn'] : [`Works until ${date(p.expiresAt)}`, ''];
}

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
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', `-2 -2 ${n + 4} ${n + 4}`);
    svg.setAttribute('shape-rendering', 'crispEdges');
    svg.setAttribute('role', 'img');
    svg.setAttribute('aria-label', 'QR code for the WireGuard app');
    const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    path.setAttribute('d', d);
    svg.append(path);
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
  h('label', {}, h('input', { type: 'radio', name: 'platform', value, required: true }), h('span', {}, label))));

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

function deviceRow(p) {
  const [text, tone] = state(p);
  return h('li', {},
    h('h2', {}, p.name),
    h('p', { class: `state ${tone}` }, text),
    h('div', { class: 'row-actions' },
      !p.missing && h('button', { class: 'link', type: 'button', 'aria-label': `Renew ${p.name}`, onclick: (e) => busy(e.target, async () => {
        try { renewed((await api(`/profiles/${p.id}/renew`, {})).profile); await render(); } catch (err) { toast(err.message); }
      }) }, 'Renew'),
      h('button', { class: 'link', type: 'button', 'aria-label': `Replace keys for ${p.name}`, onclick: () => confirm({
        title: `Replace the keys for ${p.name}?`,
        text: 'You get a new profile to load on the device. The current one stops working straight away.',
        action: 'Replace keys',
        run: async () => {
          const keys = newKeys();
          const { profile, tunnel, removed } = await api(`/profiles/${p.id}/replace`, { publicKey: keys.publicKey });
          showResult(profile, tunnel, keys);
          if (!removed) toast('The router isn’t answering, so the old profile stops working once it does.');
          await render();
        },
      }) }, 'Replace keys'),
      h('button', { class: 'link stop', type: 'button', 'aria-label': `Remove ${p.name}`, onclick: () => confirm({
        title: `Remove ${p.name}?`,
        text: 'It can no longer reach home. You can add it again later with a new profile.',
        action: 'Remove', stop: true,
        run: async () => { const { removed } = await api(`/profiles/${p.id}/revoke`, {}); removedToast(p.name, removed); await render(); },
      }) }, 'Remove')));
}

function devicesView() {
  const working = me.profiles.filter((p) => p.status === 'active' && !p.missing && p.expiresAt > Date.now()).length;
  const full = me.profiles.length >= me.maxDevices;
  return [
    !me.gatewayOk && h('p', { class: 'banner', role: 'status' }, 'The router isn’t answering right now. Devices already set up may still work, but changes have to wait.'),
    h('section', { class: 'plate' },
      h('h1', {}, working ? `${plural(working, 'device')} can reach home` : 'No devices can reach home yet'),
      h('p', {}, full
        ? `You have used all ${me.maxDevices} of your devices. Remove one to add another.`
        : `Add a phone or computer to use the home network from anywhere. Each one works for ${plural(me.validityDays, 'day')}, then you renew it here.`),
      !full && h('button', { class: 'button on-plate', type: 'button', onclick: openAdd }, 'Add a device')),
    me.profiles.length > 0 && h('ul', { class: 'devices', 'aria-label': 'My devices' }, me.profiles.map(deviceRow)),
  ];
}

// ---- Manage ---------------------------------------------------------------

let tab = 'devices';
const TABS = { devices: 'Devices', people: 'People', activity: 'Activity', settings: 'Settings' };
const act = (run) => (e) => busy(e.target, async () => { try { await run(); await render(); } catch (err) { toast(err.message); } });
const table = (heads, rows, label) => h('table', { 'aria-label': label },
  h('thead', {}, h('tr', {}, heads.map((t) => h('th', { scope: 'col' }, t)))), h('tbody', {}, rows));

const panels = {
  devices: (a) => [
    a.removing.length > 0 && h('p', { class: 'banner bad' }, `Still to be taken off the router: ${a.removing.map((r) => `${r.username} ${r.name}`).join(', ')}. Connect retries every minute.`),
    a.profiles.length ? table(['Device', 'Person', 'Address', 'Status', ''], a.profiles.map((p) => {
      const [text, tone] = state(p);
      return h('tr', {},
        h('td', {}, p.name, h('small', {}, PLATFORMS[p.platform][0])), h('td', {}, p.person), h('td', {}, p.ip), h('td', { class: tone }, text),
        h('td', {}, h('div', { class: 'row-actions' },
          h('button', { class: 'link', type: 'button', 'aria-label': `${p.missing ? 'Put back' : 'Renew'} ${p.name} of ${p.person}`, onclick: act(async () => renewed((await api(`/admin/profiles/${p.id}/renew`, {})).profile)) }, p.missing ? 'Put back' : 'Renew'),
          h('button', { class: 'link stop', type: 'button', 'aria-label': `Remove ${p.name} of ${p.person}`, onclick: () => confirm({
            title: `Remove ${p.person}’s ${p.name}?`, text: 'It can no longer reach home. They can add it again with a new profile.', action: 'Remove', stop: true,
            run: async () => { const { removed } = await api(`/admin/profiles/${p.id}/revoke`, {}); removedToast(p.name, removed); await render(); },
          }) }, 'Remove'))));
    }), 'Devices') : h('p', { class: 'empty' }, 'Nobody has added a device yet.'),
    a.others.length > 0 && h('section', { class: 'section' },
      h('h2', {}, 'Added in UniFi'),
      h('p', {}, 'These clients are on the same VPN server but were not made here. Connect leaves them alone; change them in UniFi.'),
      table(['Name', 'Address'], a.others.map((o) => h('tr', {}, h('td', {}, o.name || 'Unnamed'), h('td', {}, o.ip || ''))), 'Added in UniFi')),
  ],
  people: (a) => [
    table(['Person', 'Last sign-in', 'Devices', 'Limit', ''], a.users.map((u) => h('tr', {},
      h('td', {}, u.name, h('small', {}, u.email || u.username)),
      h('td', {}, date(u.lastLogin)),
      h('td', {}, u.blocked ? h('span', { class: 'bad' }, 'Access off') : plural(u.devices, 'device')),
      h('td', {}, h('input', { class: 'limit', type: 'number', min: 0, max: 50, value: u.maxDevices ?? '', placeholder: String(a.settings.maxDevices), 'aria-label': `Device limit for ${u.name}`,
        onchange: async (e) => {
          const raw = e.target.value.trim();
          try { await api(`/admin/users/${encodeURIComponent(u.sub)}/limit`, { maxDevices: raw === '' ? null : Number(raw) }); toast(`Limit saved for ${u.name}`); } catch (err) { toast(err.message); }
        } })),
      h('td', {}, h('div', { class: 'row-actions' }, u.self ? null : u.blocked
        ? h('button', { class: 'link', type: 'button', onclick: act(async () => { await api(`/admin/users/${encodeURIComponent(u.sub)}/unblock`, {}); toast(`Access switched on for ${u.name}`); }) }, 'Switch on access')
        : h('button', { class: 'link stop', type: 'button', onclick: () => confirm({
          title: `Switch off access for ${u.name}?`, text: 'All their devices are removed and they can’t sign in here until you switch access back on.', action: 'Switch off access', stop: true,
          run: async () => {
            const { removed } = await api(`/admin/users/${encodeURIComponent(u.sub)}/block`, {});
            toast(removed ? `Access switched off for ${u.name}` : 'Access switched off. The router isn’t answering, so their devices drop once it does.');
            await render();
          },
        }) }, 'Switch off access'))))), 'People'),
  ],
  activity: (a) => [a.activity.length
    ? table(['When', 'What happened'], a.activity.map((x) => h('tr', {}, h('td', {}, time(x.at)), h('td', {}, `${x.actor} ${x.action} ${x.target}`))), 'Activity')
    : h('p', { class: 'empty' }, 'Changes to devices and people appear here.')],
  settings: (a) => [h('form', { class: 'settings', onsubmit: (e) => {
    e.preventDefault();
    const f = new FormData(e.target);
    busy($('button', e.target), async () => {
      try { await api('/admin/settings', { validityDays: Number(f.get('days')), maxDevices: Number(f.get('devices')) }); toast('Settings saved'); await render(); } catch (err) { toast(err.message); }
    });
  } },
  h('label', { class: 'field' }, 'Days until a device expires', h('input', { name: 'days', type: 'number', min: 1, max: 730, required: true, value: a.settings.validityDays }), h('small', {}, 'Applies from the next time a device is added or renewed.')),
  h('label', { class: 'field' }, 'Devices per person', h('input', { name: 'devices', type: 'number', min: 0, max: 50, required: true, value: a.settings.maxDevices }), h('small', {}, 'You can set a different limit for someone under People.')),
  h('button', { class: 'button', type: 'submit' }, 'Save settings'))],
};

async function manageView() {
  const a = await api('/admin');
  const g = a.gateway;
  return [h('div', { class: 'manage' },
    h('h1', {}, 'Manage'),
    h('p', { class: `gateway ${g.ok === false ? 'bad' : ''}` },
      g.ok === null ? 'Checking the router…' : g.ok ? `Router connected, checked ${new Date(g.checkedAt).toLocaleTimeString(undefined, { timeStyle: 'short' })}` : g.error,
      h('button', { class: 'link', type: 'button', onclick: act(() => api('/admin/refresh', {})) }, 'Check now')),
    h('div', { class: 'tabs', role: 'tablist', 'aria-label': 'Manage', onkeydown: (e) => {
      const step = { ArrowRight: 1, ArrowLeft: -1 }[e.key];
      if (!step) return;
      const keys = Object.keys(TABS);
      tab = keys[(keys.indexOf(tab) + step + keys.length) % keys.length];
      render().then(() => $('[role=tab][aria-selected=true]').focus());
    } }, Object.entries(TABS).map(([id, label]) => h('button', {
      type: 'button', role: 'tab', id: `tab-${id}`, 'aria-selected': String(tab === id), 'aria-controls': 'panel', tabindex: tab === id ? '0' : '-1',
      onclick: () => { tab = id; render().then(() => $(`#tab-${id}`)?.focus({ preventScroll: true })); },
    }, label))),
    h('div', { id: 'panel', role: 'tabpanel', 'aria-labelledby': `tab-${tab}` }, panels[tab](a)))];
}

// ---- Shell ----------------------------------------------------------------

let turn = 0;
async function render() {
  const mine = ++turn;
  const main = $('#main');
  try {
    me = await api('/me');
    const manage = me.user.admin && location.hash === '#manage';
    const view = manage ? await manageView() : devicesView();
    if (mine !== turn) return; // a newer render has started
    $('#who').textContent = me.user.name;
    $('#nav').hidden = !me.user.admin;
    for (const a of document.querySelectorAll('#nav a')) {
      if ((a.hash === '#manage') === manage) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current');
    }
    document.title = manage ? 'Manage – Connect' : 'Connect';
    main.classList.toggle('wide', manage);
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
