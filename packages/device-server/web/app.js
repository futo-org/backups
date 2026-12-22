'use strict';
const $ = (id) => document.getElementById(id);
const dialog = $('dialog'),
  main = $('main');
const esc = (value) =>
  String(value ?? '').replace(
    /[<>&"']/g,
    (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&#39;' })[c],
  );
const paths = {
  devices: 'M3 3h13v18H3z M10 18H9 M16 8h5v13h-5',
  cloud: 'M6 18a4.5 4.5 0 1 1 0-9 6.5 6.5 0 0 1 12.5 1A4 4 0 0 1 18 18H6Z',
  refresh: 'M20 10a8 8 0 0 0-14-4L3 9m0-5v5h5m-4 5a8 8 0 0 0 14 4l3-3m0 5v-5h-5',
  activity: 'M3 12h4l3-8 4 16 3-8h4',
  history: 'M3 11a9 9 0 1 1 2 7M3 5v6h6m3-4v5l3 2',
  arrow: 'M5 12h14m-5-5 5 5-5 5',
  down: 'm6 9 6 6 6-6',
  right: 'm9 6 6 6-6 6',
  lock: 'M5 10h14v11H5zM8 10V7a4 4 0 0 1 8 0v3m-4 4v3',
  close: 'M6 6l12 12M6 18 18 6',
  plus: 'M5 12h14M12 5v14',
  ok: 'm5 12 4 4L19 6',
  upload: 'M12 16V3m-5 5 5-5 5 5M4 15v5h16v-5',
  usb: 'M8 7h8v5a4 4 0 0 1-8 0zM10 7V3m4 4V3m-2 13v5',
  wifi: 'M2 9c6-6 14-6 20 0M5 13c4-4 10-4 14 0m-11 4c2-2 6-2 8 0m-4 3h.01',
  settings: 'M4 6h8m4 0h4M4 18h4m4 0h8M14 4a2 2 0 1 0 .01 0M10 16a2 2 0 1 0 .01 0',
  alert: 'M12 3 2 20h20ZM12 9v4m0 3v.5',
  download: 'M12 3v12m5-5-5 5-5-5M4 16v4h16v-4',
  more: 'M5 12h.01M12 12h.01M19 12h.01',
  copy: 'M8 8h12v13H8zM4 16V3h12',
};
const icon = (n) =>
  `<svg aria-hidden="true" class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="${n === 'more' ? 3.4 : 1.8}" stroke-linecap="round" stroke-linejoin="round"><path d="${paths[n]}"/></svg>`;
const tile = (n) => `<div class="tile">${icon(n)}</div>`;
const screen = (phone = false) => `<div class="screen ${phone ? 'phone' : ''}" aria-hidden="true"><i></i></div>`;
const bytes = (n) => {
  if (!n) return '0 B';
  let i = Math.min(4, Math.floor(Math.log(n) / Math.log(1024)));
  return (
    (n / 1024 ** i).toLocaleString(undefined, { maximumFractionDigits: 1 }) + ' ' + ['B', 'KiB', 'MiB', 'GiB', 'TiB'][i]
  );
};
const when = (v) =>
  !v || v.startsWith('0001')
    ? 'Never'
    : new Date(v).toLocaleString(undefined, {
        month: 'short',
        day: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
        year: new Date(v).getFullYear() !== new Date().getFullYear() ? 'numeric' : undefined,
      });
const btn = (a, label, svg = '', cls = '', id = '', disabled = false) =>
  `<button type="button" class="${cls}" data-act="${a}" data-id="${esc(id)}" ${disabled ? 'disabled' : ''} aria-label="${esc(label)}" title="${esc(label)}">${svg ? icon(svg) : ''}${cls.includes('icononly') ? '' : esc(label)}</button>`;
const primary = (a, l, i = '', id = '') => btn(a, l, i, 'primary', id);
const tag = (label, cls = '', svg = '') => `<span class="chip ${cls}">${svg ? icon(svg) : ''}${esc(label)}</span>`;
const cell = (key, val, cls = '') => `<div class="cell ${cls}"><small>${esc(key)}</small><b>${esc(val)}</b></div>`;
const empty = (svg, title, desc) =>
  `<div class="empty">${tile(svg)}<div><h3>${esc(title)}</h3><p class="muted">${esc(desc)}</p></div></div>`;
const embedded = location.pathname === '/api/device-backups/';
let desktop = false;
if (embedded) {
  document.querySelector('.brand').textContent = 'iPhone & iPad';
  document.documentElement.classList.add('embedded');
  const host = window.parent.document.documentElement;
  const syncTheme = () => document.documentElement.classList.toggle('dark', host.classList.contains('dark'));
  new MutationObserver(syncTheme).observe(host, { attributes: true, attributeFilter: ['class'] });
  syncTheme();
} else {
  const theme = matchMedia('(prefers-color-scheme: dark)');
  const syncTheme = () => document.documentElement.classList.toggle('dark', theme.matches);
  theme.addEventListener('change', syncTheme);
  syncTheme();
}
let session = embedded ? 'host' : sessionStorage.getItem('session'),
  page = 'Devices',
  state,
  polling = false,
  submit,
  opener,
  toastTimer,
  lastRender = '',
  previous;
const repo = () => state.account.Selected.ID;
const assigned = (id) => state.destinations?.[id];
const ready = (id) => state.signedIn && Boolean(state.unlocked?.[id]);
const destinationFor = (id) => (ready(assigned(id)?.ID) ? assigned(id).ID : '');
const labelFor = (r) => state.devices.find((d) => assigned(d.ID)?.ID === r.ID)?.Name || r.Name;
const known = (id) => state.devices.find((d) => d.ID === id);
function toast(message) {
  $('feedback').textContent = message;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => ($('feedback').textContent = ''), 4600);
}
async function api(route, body = {}) {
  const res = await fetch('api/' + route, {
    method: 'POST',
    headers: {
      'X-Futo-Devices': '1',
      'Content-Type': 'application/json',
      ...(embedded ? {} : { Authorization: 'Bearer ' + (session || '') }),
    },
    body: JSON.stringify(body),
  });
  if (res.status === 401) {
    locked();
    throw Error(
      embedded ? 'Sign in to FUTO Backups again.' : 'This link or session expired. Open a fresh dashboard link.',
    );
  }
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw Error(data.error || 'The server could not complete this request.');
  }
  return res.json();
}
function locked() {
  session = '';
  if (!embedded) sessionStorage.removeItem('session');
  dialog.close();
  state = null;
  lastRender = '';
  previous = null;
  $('nav').replaceChildren();
  $('account').replaceChildren();
  if (embedded) {
    main.textContent = 'Sign in to FUTO Backups and reopen Devices.';
    return;
  }
  if (desktop) {
    main.textContent = 'Reopen iPhone & iPad Backups from the FUTO Backups menu to continue.';
    return;
  }
  main.innerHTML = `<div class="box locked">${tile('lock')}<h2>Unlock FUTO Devices</h2><p class="muted">Open a one-use link from your Linux server. In the Compose directory, generate one with</p><code>docker compose exec dashboard devices link</code><p class="muted">Open the link in this browser or paste it below within five minutes.</p><form id="unlock"><input required aria-label="Dashboard link" type="password" autocomplete="off" placeholder="Dashboard link"><button class="primary">Unlock</button></form></div>`;
  $('unlock').onsubmit = (e) => {
    e.preventDefault();
    const el = e.target.querySelector('input');
    const code = el.value.trim().split('#').pop();
    el.value = '';
    unlock(code).catch((err) => toast(err.message));
  };
}
async function unlock(code) {
  session = (await api('unlock', { key: code })).session;
  sessionStorage.setItem('session', session);
  await refresh();
}
async function refresh() {
  if (!session || polling) return;
  polling = true;
  const current = session;
  try {
    const data = await api('state');
    if (current !== session) return;
    if (state && state.account.ID !== data.account.ID) dialog.close();
    state = data;
    desktop = Boolean(data.desktop);
    if (previous?.Action === 'login' && !state.active && state.signedIn) cloudDialog();
    previous = state.active;
    render();
  } catch (err) {
    toast(err.message || 'Server offline. Reconnecting…');
  } finally {
    polling = false;
  }
}
async function act(action, body = {}) {
  await api('action', { action, ...body });
  dialog.close();
  await refresh();
}
function intro() {
  const connected = state.devices.filter((d) => d.Transport).length;
  const subtitle =
    page === 'Devices'
      ? `${connected} connected · ${state.devices.filter((d) => d.Paired).length} paired`
      : page === 'Activity'
        ? 'The last 100 backup attempts on this server.'
        : repo()
          ? labelFor(state.account.Selected)
          : 'Choose a device repository to view saved backups.';
  let controls = '';
  if (page === 'Devices')
    controls = btn('scan', 'Refresh devices', 'refresh', 'icononly') + primary('guide', 'Add device', 'plus');
  if (page === 'Recovery points' && state.signedIn)
    controls = btn('cloud', 'Choose repository', 'cloud') + btn('refresh', 'Refresh', 'refresh');
  return `<div class="heading"><div><h1>${page === 'Devices' ? 'Your devices' : page}</h1><p>${esc(subtitle)}</p></div><div class="actions">${controls}</div></div>`;
}
function cloudPrompt() {
  if (state.signedIn) {
    if (page !== 'Recovery points' || repo()) return '';
    return `<div class="prompt">${tile('cloud')}<div><h3>Choose a device to recover</h3><p class="muted">Open a repository to see its backups. Other devices keep their own destinations.</p></div>${btn('cloud', 'Open repository')}</div>`;
  }
  return `<div class="prompt">${tile('cloud')}<div><h3>${state.managed ? 'Sign in through FUTO Backups' : 'Connect FUTO Cloud'}</h3><p class="muted">${state.managed ? 'This dashboard uses the account in the main app and reconnects automatically.' : 'Sign in to manage encrypted backups and recovery points.'}</p></div>${state.managed ? '' : btn('login', 'Sign in')}</div>`;
}
function setupButton(d) {
  if (!state.signedIn) return btn('cloud', 'Set up cloud', 'cloud');
  if (state.conflicts?.[d.ID]) return tag('Multiple repositories', 'bad');
  const target = assigned(d.ID);
  return target
    ? btn('open', 'Unlock repository', 'lock', '', target.ID)
    : btn('create', 'New repository', 'plus', '', d.ID);
}
function deviceCard(d) {
  const connected = !!d.Transport;
  const queued = state.uploads?.some((u) => u.Device === d.ID);
  const action = queued
    ? tag('Upload pending', '', 'cloud')
    : !d.Paired
      ? d.Transport === 'usb'
        ? primary('pair', 'Pair device', 'usb', d.ID)
        : btn('guide', 'Connect USB', 'usb')
      : d.Encryption === 0
        ? btn('encrypt', 'Enable encryption', 'lock', 'primary', d.ID, d.Transport !== 'usb')
        : !destinationFor(d.ID)
          ? setupButton(d)
          : btn('backup', 'Back up now', 'upload', 'primary', d.ID, !connected);
  const schedule = d.Schedule
    ? d.Destination === destinationFor(d.ID)
      ? `Daily at ${d.Schedule}`
      : 'Paused'
    : 'Manual';
  return `<article class="device"><div class="picture">${screen(/phone/i.test(d.Name))}</div>
 <div class="identity"><h3>${esc(d.Name)}</h3><div class="meta">${tag(connected ? (d.Transport === 'wifi' ? 'Wi-Fi' : 'USB') : 'Offline', connected ? 'good' : '', d.Transport)}${d.Paired ? (d.Encryption === 1 ? icon('lock') + 'Encrypted' : d.Encryption === 0 ? 'Encryption off' : 'Check encryption') : 'Trust required'}</div></div>
 ${cell('Last backup', when(d.LastSuccess), 'date')}
 <div class="cell schedule"><small>Schedule</small>${d.Paired ? btn('schedule', schedule, 'down', 'textbtn', d.ID) : '<b>Not paired</b>'}</div>
 <div class="actions">${action}${btn('options', 'Device settings', 'more', 'plain tiny icononly', d.ID)}</div></article>`;
}
function welcome() {
  return `<section class="box welcome"><div><h2>Back up your iPhone or iPad</h2><p>Connect your unlocked device by USB and approve Trust. Leave the cable connected until your backup finishes.</p><div class="actions">${primary('guide', 'Pair a device', 'usb')}${btn('scan', 'Scan again', 'refresh')}</div></div><div class="art">${screen()}${screen(true)}</div></section>`;
}
function activity(all = false) {
  const rows = (state.history || []).slice(0, all ? 100 : 4);
  return `<div class="box">${rows.length ? rows.map((e) => `<div class="listrow ${e.Status === 'Completed' ? 'good' : ''}"><div class="row">${tile(e.Status === 'Completed' ? 'ok' : 'alert')}<div class="cell"><b>${esc(e.Name)}</b><small>${esc(when(e.Ended))}</small></div></div>${cell('Connection', e.Transport === 'wifi' ? 'Wi-Fi' : 'USB')}${cell('Backup size', e.Bytes ? bytes(e.Bytes) : '—')}${cell('Added', e.Snapshot ? bytes(e.Added) : '—')}${tag(e.Status, e.Status === 'Completed' ? 'good' : e.Status === 'Cancelled' ? '' : 'bad')}${e.Message ? `<p class="detail">${esc(e.Message)}</p>` : ''}</div>`).join('') : empty('history', 'No backups yet', 'Completed and interrupted runs will appear here.')}</div>`;
}
function points() {
  return (
    cloudPrompt() +
    `<div class="box">${state.snapshots?.length ? state.snapshots.map((p) => `<div class="listrow"><div class="row">${tile('devices')}<div class="cell"><b>${esc(p.Hostname)}</b><small>${esc(when(p.Time))}</small></div></div>${cell('Snapshot', p.ID.slice(0, 8))}${cell('Backup size', bytes(p.Summary.total_bytes_processed))}${cell('Added', bytes(p.Summary.data_added))}<div>${state.exports[p.ID] ? btn('saved', 'Export ready', 'ok', 'tiny', p.ID) : btn('export', 'Export', 'download', 'tiny', p.ID)}</div></div>`).join('') : empty('cloud', 'No recovery points', 'Backups saved to the selected repository will appear here.')}</div>`
  );
}
function storageLine() {
  const c = state.cache;
  const label = !c.Enabled ? 'Cache off' : c.Available ? 'Automatic cache' : 'Low space · streaming';
  return `<div class="cacheline"><span>${label} · ${bytes(c.Free)} free on server</span>${btn('storage', 'Cache settings', 'settings', 'textbtn')}</div>`;
}
function uploads() {
  return (state.uploads || [])
    .filter((u) => !(state.active?.Uploading && state.active.Device === u.Device))
    .map((u) => {
      const current = ready(u.Repository);
      const retry = !current
        ? `Open repository ${esc(u.Repository.slice(0, 8))} to continue.`
        : u.Paused
          ? 'Automatic retries are paused.'
          : u.RetryAt?.startsWith('0001')
            ? 'Retrying shortly.'
            : `Next retry ${esc(when(u.RetryAt))}.`;
      return `<section class="prompt queued" role="status">${tile('cloud')}<div><h3>${esc(u.Name)} · ${u.Paused ? 'Upload paused' : 'Waiting for FUTO Cloud'}</h3><p class="muted">Device backup finished. You can disconnect it. ${bytes(u.Cached)} saved on this server.${u.Uploaded != null ? ` ${bytes(u.Uploaded)} of ${bytes(u.Cached + (u.Streamed || 0))} uploaded to FUTO Cloud.` : ''}</p><p class="muted">${current && !u.Paused && u.Message ? esc(u.Message) + ' ' : ''}${retry}</p></div>${current ? btn('upload', u.Paused ? 'Resume upload' : 'Retry now', 'upload', '', u.Cache) : btn('cloud', 'Cloud settings')}</section>`;
    })
    .join('');
}
function transferDetails(a) {
  if (a.Action !== 'backup' && a.Action !== 'upload') return '';
  const total = a.Uploading && a.Cached ? a.Cached + (a.Streamed || 0) : 0;
  const sent = a.Uploaded || 0;
  const cloud = total
    ? `${bytes(sent)} of ${bytes(total)} · ${Math.min(100, Math.floor((100 * sent) / total))}%`
    : bytes(sent);
  return `<div class="transfer-stats">
    ${a.Action === 'backup' ? cell('Received from device', bytes(a.Received)) : ''}
    ${a.Caching || a.Cached ? cell('Cached on server', bytes(a.Cached)) : ''}
    ${cell('Uploaded to FUTO Cloud', cloud, 'cloud-total')}
  </div>
  ${a.Uploading ? '<p class="captured">Device backup finished. You can disconnect it.</p>' : ''}
  <progress aria-label="${total ? 'FUTO Cloud upload' : 'Device backup in progress'}" ${total ? `value="${sent}" max="${total}"` : ''}></progress>`;
}
function progress() {
  const a = state.active;
  if (!a || a.Action === 'scan') return '';
  return `<section class="box progress"><div class="heading"><div class="row">${tile(a.Action === 'backup' ? 'upload' : 'activity')}<div><h3>${esc(a.Name || 'FUTO Devices')}</h3><p>${esc(a.Phase)}</p></div></div>${btn('cancel', a.Uploading ? 'Pause upload' : 'Cancel')}</div>
 ${a.Code ? `<div class="row"><strong class="mono">${esc(a.Code)}</strong><a class="button primary" target="_blank" rel="noopener noreferrer" href="${esc(a.URL)}">Continue sign-in ${icon('arrow')}</a></div>` : ''}
 ${transferDetails(a) || '<progress aria-label="Task in progress"></progress>'}</section>`;
}
function render() {
  const key = JSON.stringify([state, page], (key, val) => (key === 'Free' ? bytes(val) : val));
  if (key === lastRender) return;
  lastRender = key;
  const focused = document.activeElement;
  const focusKey = focused?.dataset.act,
    focusID = focused?.dataset.id;
  $('nav').innerHTML = ['Devices', 'Recovery points', 'Activity']
    .map(
      (title) =>
        `<button data-act="page" data-id="${title}" ${title === page ? 'aria-current="page"' : ''}>${title}</button>`,
    )
    .join('');
  $('account').innerHTML =
    `<button data-act="cloud" aria-label="FUTO Cloud settings">${icon('cloud')}<span>${esc(state.account.Email || 'FUTO Cloud')}</span>${icon('down')}</button>`;
  const warning = state.warning || state.scanError;
  const body =
    page === 'Devices'
      ? cloudPrompt() +
        (state.devices.length
          ? `<section class="devices">${state.devices.map(deviceCard).join('')}</section>`
          : welcome()) +
        storageLine() +
        `<div class="section-title"><h2>Recent activity</h2>${btn('page', 'View all', 'right', 'textbtn', 'Activity')}</div>` +
        activity()
      : page === 'Activity'
        ? activity(true)
        : points();
  main.innerHTML =
    intro() +
    (warning ? `<div class="prompt error" role="alert">${tile('alert')}<div>${esc(warning)}</div></div>` : '') +
    progress() +
    uploads() +
    body;
  if (state.active && state.active.Action !== 'scan') {
    for (const b of main.querySelectorAll('button[data-act]'))
      if (!['cancel', 'page', 'saved'].includes(b.dataset.act)) b.disabled = true;
  }
  if (state.message && state.message !== render.last) toast(state.message);
  render.last = state.message;
  if (!dialog.open && focusKey)
    Array.from(document.querySelectorAll('[data-act]'))
      .find((n) => n.dataset.act === focusKey && n.dataset.id === focusID)
      ?.focus({ preventScroll: true });
}
function modal(title, body, ok = '', handler = null) {
  submit = handler;
  dialog.innerHTML = `<div class="heading"><h2 id="heading">${esc(title)}</h2>${btn('close', 'Close', 'close', 'plain tiny icononly')}</div><form>${body}<p class="formerror" role="alert"></p>${ok ? `<footer>${btn('close', 'Cancel')}<button class="primary" type="submit">${esc(ok)}</button></footer>` : ''}</form>`;
  if (!dialog.open) {
    const { act, id } = document.activeElement?.dataset || {};
    opener = act ? { act, id } : null;
    dialog.showModal();
  }
  const input = dialog.querySelector('input,textarea');
  if (input) input.focus();
}
function cloudDialog() {
  const a = state.account;
  const setup = state.devices
    .filter((d) => d.Paired && !assigned(d.ID))
    .map(
      (d) =>
        `<div class="accountrow"><div class="cell"><b>${esc(d.Name)}</b><small>Dedicated device repository</small></div>${setupButton(d)}</div>`,
    )
    .join('');
  const content = state.signedIn
    ? `<p>Signed in as <b>${esc(a.Email)}</b>${state.managed ? ' through FUTO Backups' : ''}</p><div class="section-title"><h3>Device repositories</h3>${btn('refresh', 'Refresh repositories', 'refresh', 'tiny icononly')}</div>
 ${setup}${a.Repositories?.map((r) => `<div class="accountrow"><div class="cell"><b>${esc(labelFor(r))}</b><small>${esc(r.ID.slice(0, 8))}</small></div>${r.ID === repo() ? tag('Viewing', 'good', 'ok') : btn('open', ready(r.ID) ? 'View' : 'Open', '', 'tiny', r.ID)}</div>`).join('') || (setup ? '' : '<p>Pair a device to create its repository.</p>')}
 ${state.managed ? '' : btn('logout', 'Sign out', '', 'plain warn')}`
    : state.managed
      ? '<p>Sign in through FUTO Backups. This dashboard will reconnect automatically.</p>'
      : `<p>Sign in using a one-time FUTO code. Each paired device gets its own repository.</p><footer>${primary('login', 'Sign in to FUTO Cloud', 'cloud')}</footer>`;
  modal(
    'FUTO Cloud',
    embedded
      ? content
      : content + `<div class="section-title"><h3>Dashboard</h3>${btn('lock', 'Lock this tab', 'lock', 'tiny')}</div>`,
  );
}
function options(d) {
  const row = (title, note, control) =>
    `<div class="accountrow"><div class="cell"><b>${title}</b><small>${note}</small></div>${control}</div>`;
  const usb = d.Transport === 'usb';
  modal(
    d.Name,
    `<p>${esc(d.ID.slice(-8))} · ${d.Transport === 'usb' ? 'Connected by USB' : d.Transport ? 'Connected by Wi-Fi' : 'Offline'}</p>
 ${row('Trust', d.Paired ? 'Paired with this server' : 'Requires a USB cable', d.Paired ? btn('inspect', 'Check', 'refresh', 'tiny', d.ID, !d.Transport) : btn('pair', 'Pair', '', 'tiny', d.ID, !usb))}
 ${
   d.Paired
     ? row(
         'Wi-Fi sync',
         d.Wireless === 1 ? 'Enabled' : 'Connect by USB to enable',
         d.Wireless === 1 ? tag('On', 'good') : btn('wifi', 'Enable', '', 'tiny', d.ID, !usb),
       ) +
       row(
         'Apple encryption',
         d.Encryption === 1 ? 'Enabled' : 'Required before backup',
         d.Encryption === 1 ? tag('On', 'good') : btn('encrypt', 'Enable', '', 'tiny', d.ID, !usb),
       ) +
       row(
         'Daily backup',
         d.Schedule ? esc(d.Schedule + ' · ' + state.zone) : 'Manual',
         btn('schedule', 'Edit', '', 'tiny', d.ID),
       ) +
       row(
         'Last backup',
         esc(when(d.LastSuccess)),
         btn(
           'forget',
           'Forget',
           '',
           'tiny warn',
           d.ID,
           state.uploads?.some((u) => u.Device === d.ID),
         ),
       )
     : ''
 }`,
  );
}
async function copyRecoveryKey() {
  const key = dialog.querySelector('.recovery');
  const status = dialog.querySelector('[data-copy-status]');
  if (!key || !status) return;
  status.textContent = '';
  let copied = false;
  try {
    if (typeof navigator.clipboard?.writeText === 'function') {
      await navigator.clipboard.writeText(key.textContent);
      copied = true;
    }
  } catch {}
  if (!key.isConnected || !dialog.open) return;
  if (!copied) {
    const selection = window.getSelection();
    key.focus({ preventScroll: true });
    selection?.selectAllChildren(key);
    try {
      copied = selection?.toString() === key.textContent && document.execCommand('copy');
    } catch {}
    if (copied) selection.removeAllRanges();
  }
  status.textContent = copied
    ? 'Copied'
    : 'Use ⌘C on Mac or Ctrl+C to copy the selected key. You can also select and copy all four lines manually.';
}
function handle(a, id) {
  const d = known(id);
  switch (a) {
    case 'page':
      page = id;
      render();
      return;
    case 'close':
      dialog.close();
      return;
    case 'upload':
      return act('upload', { job: id, repo: state.uploads.find((u) => u.Cache === id).Repository });
    case 'storage': {
      const c = state.cache;
      modal(
        'Server cache',
        `<p>There’s ${bytes(c.Free)} free on this server. Backups keep ${bytes(c.Reserve)} in reserve${c.Limit ? ' and use up to ' + bytes(c.Limit) + ' per backup' : ''}.</p>
      <label class="check"><input type="checkbox" name="enabled" ${c.Enabled ? 'checked' : ''}>Cache encrypted backups automatically</label>
      <p>Encrypted data uploads to FUTO Cloud as it is cached. If space runs low, new data streams directly. Once the device finishes, the server can retry the upload without reconnecting it.</p>
      <p>Turning this off streams future backups directly. Pending uploads stay on the server until they finish.</p>`,
        'Save changes',
        (v) => act('cache', { disabled: v.enabled !== 'on' }),
      );
      return;
    }
    case 'cloud':
      cloudDialog();
      return;
    case 'lock':
      return api('lock').then(locked);
    case 'guide':
      modal(
        'Add a device',
        `<ol><li>Plug your unlocked iPhone or iPad into the computer running FUTO Backups with a USB data cable.</li><li>Choose <b>Pair device</b> and approve Trust on the device. If prompted, enter the passcode there.</li><li>Open the device settings to enable Apple backup encryption. Keep the password safe.</li></ol><p>USB takes priority. Keep the cable connected during a USB backup.</p>`,
        'Scan for devices',
        () => act('scan'),
      );
      return;
    case 'options':
      options(d);
      return;
    case 'create': {
      const key = Array.from(crypto.getRandomValues(new Uint8Array(32)), (v) => v.toString(16).padStart(2, '0')).join(
        '',
      );
      modal(
        'Save your recovery key',
        `<p>Save this key for <b>${esc(d.Name)}</b> in your password manager. It opens your FUTO repository and is separate from the Apple backup password. You need both to recover a device.</p><pre tabindex="-1" class="recovery">${key
          .match(/.{16}/g)
          .map((v) => v.match(/.{4}/g).join(' '))
          .join(
            '\n',
          )}</pre>${btn('copy', 'Copy key', 'copy', 'tiny')}<span class="copy-status" role="status" data-copy-status></span><label>Confirm your saved key<textarea name="confirm" rows="3" required autocomplete="off" spellcheck="false"></textarea></label>`,
        'Create repository',
        (v) => {
          if (v.confirm.toLowerCase().replace(/[-\s]/g, '') !== key) throw Error('The keys do not match.');
          return act('create', { device: id, key, confirm: v.confirm });
        },
      );
      return;
    }
    case 'copy':
      return copyRecoveryKey();
    case 'open':
      if (ready(id)) return act('open', { repo: id });
      modal(
        'Open repository',
        '<p>Use the FUTO recovery key saved when you created this repository. Opening it does not change where other devices back up.</p><label>Recovery key<textarea rows="4" name="key" required autocomplete="off" spellcheck="false"></textarea></label>',
        'Open repository',
        (v) => act('open', { repo: id, key: v.key }),
      );
      return;
    case 'logout':
      modal(
        'Sign out of FUTO Cloud?',
        '<p>This removes the saved cloud connection and clears daily schedules on this server. Cloud backups stay in place. Pending uploads will wait until you reopen their repository. Keep your recovery key.</p>',
        'Sign out',
        () => act('logout'),
      );
      return;
    case 'schedule': {
      const destination = destinationFor(id),
        time = d.Schedule || '02:00';
      modal(
        'Backup schedule',
        `<p>${esc(d.Name)} · ${esc(destination ? assigned(id).Name : 'Set up this device’s repository to enable scheduling.')}</p><label>Daily time (${esc(state.zone)})<input type="time" name="time" value="${esc(time)}" required></label><p>Runs once when the device is available after this time. You may need to approve the backup on the device.</p>${d.Schedule ? btn('manual', 'Switch to manual', '', 'warn tiny', id) : ''}`,
        destination ? 'Save schedule' : '',
        destination ? (v) => act('schedule', { device: id, repo: destination, time: v.time }) : null,
      );
      return;
    }
    case 'manual':
      return act('schedule', { device: id });
    case 'backup': {
      const destination = destinationFor(id);
      modal(
        'Back up ' + d.Name + '?',
        `<p>Back up over ${d.Transport === 'wifi' ? 'Wi-Fi' : 'USB'} to <b>${esc(assigned(id).Name)}</b>. ${state.cache.Enabled && state.cache.Available ? 'This server will cache encrypted data while uploading to FUTO Cloud. If space runs low, new data streams directly.' : 'This backup will stream directly to FUTO Cloud.'} Approve any prompt and keep the device connected until the dashboard says you can disconnect.</p><label class="check"><input type="checkbox" name="full">Request a full backup</label><p>Incremental by default after the first successful backup.</p>`,
        'Start backup',
        (v) => act('backup', { device: id, repo: destination, full: v.full === 'on' }),
      );
      return;
    }
    case 'wifi':
      modal(
        'Enable Wi-Fi sync?',
        `<p>Allow ${esc(d.Name)} to connect to paired computers on this network. Keep USB connected until the device confirms the change.</p>`,
        'Enable Wi-Fi sync',
        () => act('wifi', { device: id }),
      );
      return;
    case 'encrypt':
      modal(
        'Enable Apple backup encryption',
        `<p>This changes the device’s local backup settings. Save the password before continuing. It is required for restores and won’t be kept by this server.</p><label>New Apple backup password<input type="password" name="key" autocomplete="new-password" required></label><label>Confirm password<input type="password" name="confirm" autocomplete="new-password" required></label>`,
        'Enable encryption',
        (v) => {
          if (v.key !== v.confirm) throw Error('Passwords must match.');
          return act('encrypt', { device: id, ...v });
        },
      );
      return;
    case 'forget':
      modal(
        'Forget this device?',
        `<p>Remove ${esc(d.Name)} and its schedule from this dashboard. Existing backups and the device’s trust settings stay intact.</p>`,
        'Forget device',
        () => act('forget', { device: id }),
      );
      return;
    case 'export': {
      const destination = repo();
      modal(
        'Export Apple backup?',
        `<p>Restore and verify recovery point <b>${esc(id.slice(0, 8))}</b> into the server’s exports volume. Allow enough disk space for the entire backup. This won’t change the device.</p>`,
        'Restore and verify',
        () => act('export', { repo: destination, snapshot: id }),
      );
      return;
    }
    case 'download': {
      const form = document.createElement('form');
      form.method = 'POST';
      form.action = 'download';
      for (const [name, value] of Object.entries({ session, snapshot: id })) {
        const input = document.createElement('input');
        input.type = 'hidden';
        input.name = name;
        input.value = value;
        form.append(input);
      }
      document.body.append(form);
      form.submit();
      form.remove();
      return;
    }
    case 'saved':
      modal(
        'Verified export',
        `<p>Apple’s encrypted backup is ready on the server. Copy the device folder from the export into the MobileSync backup directory on a Mac or PC.</p><p class="mono">${esc((state.exportPath || '/exports') + '/' + id + '/MobileSync/Backup/')}</p><footer>${primary('download', 'Download ZIP', 'download', id)}</footer>`,
      );
      return;
    case 'cancel': {
      const job = state.active?.ID;
      if (state.active?.Uploading) {
        modal(
          'Pause upload?',
          '<p>The server will keep the encrypted data. You can resume without the device.</p>',
          'Pause upload',
          () => act('cancel', { job }),
        );
        return;
      }
      modal(
        'Stop the current task?',
        '<p>A stopped device backup needs a new connection. Completed recovery points stay available.</p>',
        'Stop task',
        () => act('cancel', { job }),
      );
      return;
    }
    default:
      return act(a, { device: id });
  }
}
function report(err) {
  if (dialog.open) dialog.querySelector('.formerror').textContent = err.message;
  else toast(err.message);
}
document.addEventListener('click', async (e) => {
  const button = e.target.closest('[data-act]');
  if (!button) return;
  if (!dialog.open) button.focus({ preventScroll: true });
  try {
    await handle(button.dataset.act, button.dataset.id);
  } catch (err) {
    report(err);
  }
});
dialog.addEventListener('submit', async (e) => {
  e.preventDefault();
  if (!submit) return;
  const button = e.submitter;
  if (button) button.disabled = true;
  try {
    await submit(Object.fromEntries(new FormData(e.target)));
  } catch (err) {
    report(err);
  } finally {
    if (button) button.disabled = false;
  }
});
dialog.addEventListener('close', () => {
  if (dialog.open) return;
  dialog.replaceChildren();
  submit = null;
  if (!opener) return;
  const target = Array.from(document.querySelectorAll('[data-act]:enabled')).find(
    (el) => el.dataset.act === opener.act && el.dataset.id === opener.id,
  );
  opener = null;
  (target ?? document.querySelector('nav [aria-current], #unlock input'))?.focus({ preventScroll: true });
});
const invite = location.hash.slice(1);
history.replaceState(null, '', location.pathname);
if (!embedded && invite)
  unlock(invite).catch((error) => {
    locked();
    report(error);
  });
else if (session) refresh();
else locked();
setInterval(refresh, 1800);
