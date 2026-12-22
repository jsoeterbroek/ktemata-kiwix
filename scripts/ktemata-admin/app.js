'use strict';

const CHUNK = 8 * 1024 * 1024;
const POLL_MS = 5000;

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));
const THEME_KEY = 'ktemata-theme';

function applyTheme(theme) {
  const next = theme === 'light' ? 'light' : 'dark';
  document.documentElement.dataset.theme = next;
  try {
    localStorage.setItem(THEME_KEY, next);
  } catch {
    // private mode or disabled storage: the theme still applies for this page.
  }
  const button = $('#theme-toggle');
  if (button) {
    const target = next === 'light' ? 'dark' : 'light';
    const label = `Switch to ${target} theme`;
    button.setAttribute('aria-label', label);
    button.title = label;
  }
}

applyTheme(document.documentElement.dataset.theme || 'dark');

const ui = {
  state: null,
  clock: null,
  queue: [],
  uploading: false,
  reindexing: false,
  busyService: false,
  brightnessTouched: 0,
  displayBusy: false,
  lastFetchError: 0,
  seq: 0,
};

/* ------------------------------------------------------------------ utils */
function fmt(bytes) {
  if (!Number.isFinite(bytes) || bytes < 0) return '–';
  if (bytes < 1024) return `${bytes} B`;
  const units = ['KiB', 'MiB', 'GiB', 'TiB'];
  let value = bytes;
  let unit = -1;
  do {
    value /= 1024;
    unit += 1;
  } while (value >= 1024 && unit < units.length - 1);
  const digits = value >= 100 || unit === 0 ? 0 : 1;
  return `${value.toFixed(digits)} ${units[unit]}`;
}

function relTime(seconds) {
  const delta = Date.now() / 1000 - seconds;
  if (delta < 60) return 'just now';
  const steps = [
    [31536000, 'y'],
    [2592000, 'mo'],
    [86400, 'd'],
    [3600, 'h'],
    [60, 'm'],
  ];
  for (const [size, label] of steps) {
    if (delta >= size) return `${Math.floor(delta / size)}${label} ago`;
  }
  return 'just now';
}

function toast(message, kind = '') {
  const box = $('#toasts');
  const el = document.createElement('div');
  el.className = `toast ${kind}`;
  el.textContent = message;
  box.append(el);
  setTimeout(() => {
    el.style.transition = 'opacity .25s, transform .25s';
    el.style.opacity = '0';
    el.style.transform = 'translateY(4px)';
    setTimeout(() => el.remove(), 300);
  }, kind === 'bad' ? 8000 : 4500);
}

async function api(path, options = {}) {
  const opts = { ...options };
  const headers = new Headers(opts.headers || {});
  headers.set('X-Ktemata', '1');
  if (opts.json !== undefined) {
    headers.set('Content-Type', 'application/json');
    opts.body = JSON.stringify(opts.json);
    delete opts.json;
  }
  const res = await fetch(path, { ...opts, headers, credentials: 'same-origin' });
  const text = await res.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = null;
  }
  if (!res.ok) {
    const err = new Error((data && data.error) || `request failed (HTTP ${res.status})`);
    err.status = res.status;
    throw err;
  }
  return data;
}

function confirmAction({ title, text, ok = 'Delete', danger = true }) {
  return new Promise((resolve) => {
    const dialog = $('#confirm');
    $('#confirm-title').textContent = title;
    $('#confirm-text').textContent = text;
    const button = $('#confirm-ok');
    button.textContent = ok;
    button.className = danger ? 'danger' : 'primary';
    const done = () => {
      dialog.removeEventListener('close', done);
      resolve(dialog.returnValue === 'ok');
    };
    if (dialog.open) dialog.close('cancel');
    dialog.addEventListener('close', done);
    dialog.returnValue = '';
    dialog.showModal();
  });
}

/* ------------------------------------------------------------------ state */
async function refresh() {
  try {
    applyState(await api('/api/state'));
  } catch (err) {
    const now = Date.now();
    if (now - ui.lastFetchError > 60000) {
      ui.lastFetchError = now;
      toast(`Cannot reach the admin service: ${err.message}`, 'bad');
    }
  }
}

function applyState(data) {
  ui.state = data;
  $('#library-path').textContent = data.zim_dir;

  const link = $('#library-link');
  const host = window.location.hostname || '127.0.0.1';
  const base = host.includes(':') ? `[${host}]` : host;
  link.href = `${window.location.protocol}//${base}:${data.library_port}/`;
  link.title = `Kiwix library on port ${data.library_port}`;

  $('#foot-version').textContent = `ktemata-admin ${data.version}`;
  renderStorage(data.disk);
  renderCount(data.zims);
  renderPower(data.power, data.case);
  renderBrightness(data.brightness);
  renderService(data.service);
  renderIndex(data.index, data.zims);
  renderEmpty(data.zims);
  renderParts(data.parts);
  renderCategories(data.categories);
  renderSystem(data.system);
}

function renderStorage(disk) {
  const percent = Math.max(0, Math.min(100, disk.percent || 0));
  $('#disk-value').textContent = `${percent.toFixed(percent < 10 ? 1 : 0)}%`;
  const bar = $('#disk-bar');
  bar.style.width = `${percent}%`;
  const wrap = $('#disk-progress');
  wrap.classList.toggle('hot', percent >= 80 && percent < 95);
  wrap.classList.toggle('full', percent >= 95);
  wrap.setAttribute('aria-valuenow', String(percent));
  wrap.setAttribute('aria-valuemin', '0');
  wrap.setAttribute('aria-valuemax', '100');
  $('#disk-detail').textContent = `${fmt(disk.free)} free of ${fmt(disk.total)}`;
}

function renderCount(zims) {
  const bytes = zims.reduce((sum, z) => sum + z.size, 0);
  const parts = ui.state && ui.state.parts ? ui.state.parts.length : 0;
  let detail = zims.length
    ? `${zims.length} ${zims.length === 1 ? 'archive' : 'archives'} · ${fmt(bytes)}`
    : 'no archives yet';
  if (parts) detail += ` · ${parts} interrupted`;
  $('#count-detail').textContent = detail;
}

function renderPower(power, caseState) {
  const value = $('#power-value');
  const detail = $('#power-detail');
  const caseSuffix = caseState && caseState.available && Number.isFinite(caseState.c)
    ? ` · case ${caseState.c.toFixed(1)} °C` : '';
  if (!power || power.available === false) {
    value.textContent = 'Battery unavailable';
    detail.textContent = (power?.reason === 'missing'
      ? 'No battery monitor is installed.'
      : 'The battery gauge is not responding.') + caseSuffix;
    return;
  }
  const percent = Number.isFinite(power.percent) ? Math.round(power.percent) : null;
  if (power.source === 'battery') {
    value.textContent = 'On battery';
    detail.textContent = power.runtime
      ? `About ${power.runtime} left${percent !== null ? ` · ${percent}%` : ''}`
      : percent !== null
        ? `Battery ${percent}% · runtime unavailable`
        : 'Running from the battery';
  } else if (power.source === 'charging') {
    value.textContent = 'On power';
    detail.textContent = percent !== null ? `Charging · battery ${percent}%` : 'Charging';
  } else if (power.source === 'power') {
    value.textContent = 'On power';
    detail.textContent = percent !== null
      ? `Battery ${percent}% · not draining`
      : 'Battery is not draining';
  } else {
    value.textContent = 'Battery unknown';
    detail.textContent = 'The battery gauge does not report a state.';
  }
  if (caseSuffix) detail.textContent += caseSuffix;
}

function renderBrightness(state) {
  const box = $('#brightness-box');
  const input = $('#brightness');
  const detail = $('#brightness-detail');
  if (!box || !input || !detail) return;
  box.hidden = false;
  if (!state || state.available === false) {
    input.disabled = true;
    detail.textContent = state?.reason === 'missing'
      ? 'No backlight device; check the DSI panel or KTEMATA_BACKLIGHT.'
      : 'The backlight is not readable.';
    return;
  }
  const power = $('#display-power');
  power.hidden = !state.power_control;
  if (!ui.displayBusy) power.disabled = false;
  power.textContent = state.on ? 'Turn display off' : 'Turn display on';
  power.setAttribute('aria-pressed', String(Boolean(state.on)));
  power.classList.toggle('primary', !state.on);
  input.disabled = !state.on;
  if (!state.on) {
    detail.textContent = `Display off \u00b7 level ${state.value}/${state.max} kept`;
    return;
  }
  const percent = Math.max(0, Math.min(100, Math.round(Number(state.percent) || 0)));
  // Do not snap the slider back while the user is dragging it, or just after a write.
  if (Date.now() - ui.brightnessTouched > 2500 && document.activeElement !== input) {
    input.value = String(percent);
  }
  input.setAttribute('aria-valuetext', `${percent}%`);
  detail.textContent = `Display ${percent}% \u00b7 ${state.device} (${state.value}/${state.max})`;
}

let brightnessTimer = 0;

function setupBrightness() {
  const input = $('#brightness');
  if (!input) return;
  input.addEventListener('input', () => {
    ui.brightnessTouched = Date.now();
    $('#brightness-detail').textContent = `Display ${input.value}%`;
    clearTimeout(brightnessTimer);
    brightnessTimer = setTimeout(async () => {
      try {
        const state = await api('/api/brightness', {
          method: 'POST',
          json: { percent: Number(input.value) },
        });
        ui.brightnessTouched = Date.now();
        renderBrightness(state);
      } catch (err) {
        toast(`Brightness: ${err.message}`, 'bad');
        refresh();
      }
    }, 250);
  });
}

async function toggleDisplay() {
  const button = $('#display-power');
  const on = button.getAttribute('aria-pressed') !== 'true';
  ui.displayBusy = true;
  button.disabled = true;
  try {
    renderBrightness(await api('/api/display', { method: 'POST', json: { on } }));
    toast(on ? 'Display on' : 'Display off — the touchscreen still takes touches', on ? 'good' : '');
  } catch (err) {
    toast(`Display: ${err.message}`, 'bad');
  } finally {
    ui.displayBusy = false;
    button.disabled = false;
    refresh();
  }
}

const SERVICE_WORDS = {
  active: 'Running',
  inactive: 'Stopped',
  failed: 'Failed',
  activating: 'Starting',
  deactivating: 'Stopping',
  unknown: 'Unknown',
};

function renderService(service) {
  const pill = $('#svc-pill');
  const pillText = $('#svc-pill-text');
  pill.classList.remove('ok', 'warn', 'bad');

  let word = SERVICE_WORDS[service.active] || service.active || 'Unknown';
  let tone = '';
  if (!service.available) {
    word = 'Unavailable';
    tone = 'bad';
  } else if (service.load === 'not-found') {
    word = 'Not installed';
    tone = 'bad';
  } else if (service.active === 'active') {
    tone = 'ok';
  } else if (service.active === 'failed') {
    tone = 'bad';
  } else {
    tone = 'warn';
  }
  if (tone) pill.classList.add(tone);
  pillText.textContent = `Kiwix ${word.toLowerCase()}`;

  $('#service-value').textContent = word;
  let detail = `port ${service.port}`;
  if (service.active === 'active' && service.since) {
    detail = `since ${service.since.replace(/\s+\S+$/, '')} · port ${service.port}`;
  } else if (service.enabled) {
    detail = `${service.enabled} at boot · port ${service.port}`;
  }
  $('#service-detail').textContent = detail;

  const unavailable = !service.available || service.load === 'not-found';
  $$('#service-actions button').forEach((button) => {
    const action = button.dataset.service;
    let disabled = unavailable || ui.busyService;
    if (action === 'start' && service.active === 'active') disabled = true;
    if (action === 'stop' && service.active !== 'active' && service.active !== 'activating') disabled = true;
    button.disabled = disabled;
  });
}

function renderIndex(index, zims) {
  let value = 'Up to date';
  let tone = 'ok';
  let detail = `${index.archives} ${index.archives === 1 ? 'archive' : 'archives'}`;
  if (index.error) {
    value = 'Unreadable';
    tone = 'bad';
    detail = index.error;
  } else if (!index.exists) {
    value = zims.length ? 'Not built' : 'Empty';
    tone = zims.length ? 'warn' : '';
    detail = zims.length ? 'kiwix-serve has no index to load' : 'add an archive to begin';
  } else {
    if (index.mtime) detail += ` · ${relTime(index.mtime)}`;
    if (index.stale) {
      value = 'Out of date';
      tone = 'warn';
      const bits = [];
      if (index.missing.length) bits.push(`${index.missing.length} new`);
      if (index.gone.length) bits.push(`${index.gone.length} removed`);
      detail = `${bits.join(' · ')} since the last build`;
    }
  }
  const el = $('#index-value');
  el.textContent = value;
  el.style.color = tone === 'warn' ? 'var(--warn)' : tone === 'bad' ? 'var(--bad)' : '';
  $('#index-detail').textContent = detail;
  $('#reindex').disabled = ui.reindexing;
  $('#reindex').textContent = ui.reindexing ? 'Rebuilding…' : 'Rebuild index';

  const banner = $('#banner');
  const showBanner = index.stale || (!index.exists && zims.length > 0);
  banner.hidden = !showBanner;
  if (showBanner) {
    if (!index.exists) {
      $('#banner-text').textContent =
        'The library index does not exist yet, so kiwix-serve has nothing to serve.';
    } else {
      const bits = [];
      if (index.missing.length) bits.push(`${index.missing.length} new`);
      if (index.gone.length) bits.push(`${index.gone.length} removed`);
      $('#banner-text').textContent = `The index is out of date (${bits.join(', ')}).`;
    }
    $('#banner-action').disabled = ui.reindexing;
  }
}

function renderEmpty(zims) {
  $('#zims-empty').hidden = zims.length !== 0;
}

/* ------------------------------------------------------------------ categories */
function renderCategories(state) {
  const list = $('#cat-list');
  const summary = $('#cat-summary');
  list.replaceChildren();
  if (!state || !state.available) {
    summary.textContent = state && state.error
      ? `no categories: ${state.error}`
      : 'no categories yet — rebuild the index';
    return;
  }
  const cats = state.categories;
  const titles = state.titles;
  summary.textContent = `${titles} ${titles === 1 ? 'title' : 'titles'} in ${cats.length} `
    + `${cats.length === 1 ? 'category' : 'categories'}`;
  const max = Math.max(1, ...cats.map((c) => c.titles));
  for (const cat of cats) {
    const li = document.createElement('li');
    const name = document.createElement('span');
    name.className = 'cat-name';
    name.textContent = cat.name;
    const count = document.createElement('span');
    count.className = 'cat-count';
    count.textContent = String(cat.titles);
    const bar = document.createElement('span');
    bar.className = 'cat-bar';
    bar.style.width = `${(cat.titles / max) * 100}%`;
    bar.setAttribute('aria-hidden', 'true');
    li.append(name, count, bar);
    list.append(li);
  }
}

/* ------------------------------------------------------------------ system */
const DAY_S = 86400;

function utcOffset(seconds) {
  const sign = seconds < 0 ? '−' : '+';
  const abs = Math.abs(seconds);
  const h = String(Math.floor(abs / 3600)).padStart(2, '0');
  const m = String(Math.floor((abs % 3600) / 60)).padStart(2, '0');
  return `UTC${sign}${h}:${m}`;
}

function duration(seconds) {
  const s = Math.max(0, Math.floor(seconds));
  const d = Math.floor(s / DAY_S);
  const h = Math.floor((s % DAY_S) / 3600);
  const m = Math.floor((s % 3600) / 60);
  if (d) return `${d} d ${h} h ${m} min`;
  if (h) return `${h} h ${m} min`;
  return `${m} min`;
}

// The device's wall clock, not the browser's: the admin is usually opened from a laptop.
// The server sends its epoch and UTC offset; shifting by the offset and formatting in UTC
// shows device-local time without trusting the browser to know the zone.
function deviceDate(epochSeconds, offset) {
  return new Date((epochSeconds + offset) * 1000);
}

const FMT_DATE = new Intl.DateTimeFormat('en-GB', {
  weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC',
});
const FMT_TIME = new Intl.DateTimeFormat('en-GB', {
  hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false, timeZone: 'UTC',
});
const FMT_SINCE = new Intl.DateTimeFormat('en-GB', {
  weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit',
  hour12: false, timeZone: 'UTC',
});

function renderSystem(sys) {
  if (!sys) return;
  ui.clock = { ...sys, receivedAt: Date.now() };
  $('#sys-host').textContent = [sys.hostname, sys.release].filter(Boolean).join(' · ') || '–';
  const zone = [sys.timezone, sys.tz_abbr, utcOffset(sys.utc_offset)].filter(Boolean);
  $('#sys-tz').textContent = zone.join(' · ');
  let clock = sys.ntp_synced === true ? 'synchronised (NTP)'
    : sys.ntp_synced === false ? 'not synchronised' : 'sync unknown';
  if (sys.ntp_synced !== true) clock += sys.rtc ? ' · running on the RTC' : ' · no RTC';
  $('#sys-clock').textContent = clock;
  $('#sys-os').textContent = sys.os || '–';
  $('#sys-load').textContent = sys.load ? sys.load.map((x) => x.toFixed(2)).join('  ') : '–';
  tickClock();
}

function tickClock() {
  const c = ui.clock;
  if (!c) return;
  const now = c.epoch + (Date.now() - c.receivedAt) / 1000;
  const local = deviceDate(now, c.utc_offset);
  $('#sys-date').textContent = FMT_DATE.format(local);
  $('#sys-time').textContent = FMT_TIME.format(local);
  if (c.uptime == null) {
    $('#sys-uptime').textContent = '–';
  } else {
    const up = c.uptime + (now - c.epoch);
    $('#sys-uptime').textContent =
      `${duration(up)} · since ${FMT_SINCE.format(deviceDate(c.boot, c.utc_offset))}`;
  }
}

function renderParts(parts) {
  const block = $('#parts-block');
  const list = $('#parts');
  block.hidden = !parts.length;
  list.replaceChildren();
  for (const part of parts) {
    const li = document.createElement('li');
    const name = document.createElement('span');
    name.className = 'pname';
    name.textContent = part.name;
    name.title = part.name;
    const meta = document.createElement('span');
    meta.textContent = `${fmt(part.size)} · ${relTime(part.mtime)}`;
    const discard = document.createElement('button');
    discard.type = 'button';
    discard.className = 'mini';
    discard.textContent = 'Discard';
    discard.addEventListener('click', () => discardPart(part.name, part.size));
    li.append(name, meta, discard);
    list.append(li);
  }
}

async function discardPart(name, size) {
  const ok = await confirmAction({
    title: 'Discard interrupted upload?',
    text: `${name}\n\n${fmt(size)} already uploaded will be thrown away.`,
    ok: 'Discard',
  });
  if (!ok) return;
  try {
    await api(`/api/upload?name=${encodeURIComponent(name)}`, { method: 'DELETE' });
    toast(`Discarded ${name}`, 'good');
    await refresh();
  } catch (err) {
    toast(`Discard failed: ${err.message}`, 'bad');
  }
}

async function serviceAction(action) {
  if (action === 'stop') {
    const ok = await confirmAction({
      title: 'Stop kiwix-serve?',
      text: 'Readers on the device and on the network lose the library until it is started again.',
      ok: 'Stop service',
      danger: true,
    });
    if (!ok) return;
  }
  ui.busyService = true;
  if (ui.state) renderService(ui.state.service);
  try {
    const result = await api('/api/service', { method: 'POST', json: { action } });
    const words = { start: 'started', stop: 'stopped', restart: 'restarted' };
    toast(`Kiwix ${words[action]}${result.output ? ` — ${result.output}` : ''}`, 'good');
    if (ui.state) ui.state.service = result.service;
    renderService(result.service);
  } catch (err) {
    toast(`Kiwix ${action} failed: ${err.message}`, 'bad');
  } finally {
    ui.busyService = false;
    await refresh();
  }
}

async function reindex() {
  if (ui.reindexing) return;
  ui.reindexing = true;
  if (ui.state) renderIndex(ui.state.index, ui.state.zims);
  try {
    const result = await api('/api/reindex', { method: 'POST', json: { restart: true } });
    const line = (result.output || '')
      .split('\n')
      .map((s) => s.trim())
      .filter(Boolean)
      .pop();
    toast(line || 'Index rebuilt', 'good');
    if (result.restart) {
      toast(result.restart.split('\n').filter(Boolean).pop() || 'Kiwix restarted', 'good');
    }
    if (result.state) applyState(result.state);
  } catch (err) {
    toast(`Index rebuild failed: ${err.message}`, 'bad');
  } finally {
    ui.reindexing = false;
    await refresh();
  }
}

/* ------------------------------------------------------------------ uploads */
function enqueueFiles(files) {
  let added = 0;
  for (const file of files) {
    if (!file.name.endsWith('.zim')) {
      toast(`${file.name}: only .zim archives can be uploaded`, 'bad');
      continue;
    }
    addQueueItem(file);
    added += 1;
  }
  if (added) {
    $('#queue-panel').hidden = false;
    pump();
  }
}

function addQueueItem(file) {
  const item = {
    id: ++ui.seq,
    file,
    name: file.name,
    total: file.size,
    received: 0,
    state: 'queued',
    message: '',
    controller: new AbortController(),
    speed: 0,
  };
  const li = document.createElement('li');
  li.className = 'qitem';
  const name = document.createElement('span');
  name.className = 'qname';
  name.textContent = file.name;
  name.title = file.name;
  const meta = document.createElement('span');
  meta.className = 'qmeta';
  const actions = document.createElement('span');
  actions.className = 'qactions';
  const cancel = document.createElement('button');
  cancel.type = 'button';
  cancel.textContent = 'Cancel';
  cancel.addEventListener('click', () => cancelUpload(item));
  actions.append(cancel);
  const bar = document.createElement('span');
  bar.className = 'qbar';
  const fill = document.createElement('span');
  bar.append(fill);
  const msg = document.createElement('span');
  msg.className = 'qmsg';
  li.append(name, meta, actions, bar, msg);
  $('#queue').append(li);

  Object.assign(item, { el: li, bar: fill, meta, msg, cancel });
  item.bar.style.width = '0%';
  item.meta.textContent = `queued · ${fmt(item.total)}`;
  ui.queue.push(item);
}

function setQueueState(item, state, message = '') {
  item.state = state;
  item.el.classList.remove('queued', 'uploading', 'done', 'error', 'cancelled');
  item.el.classList.add(state);
  item.message = message;
  item.msg.textContent = message;
  item.msg.classList.toggle('err', state === 'error');
  item.cancel.hidden = state !== 'queued' && state !== 'uploading';
  if (state === 'done') {
    item.bar.style.width = '100%';
  }
}

function updateProgress(item) {
  const pct = item.total ? Math.min(100, (item.received / item.total) * 100) : 0;
  item.bar.style.width = `${pct.toFixed(2)}%`;
  item.meta.textContent =
    `${fmt(item.received)} / ${fmt(item.total)}` + (item.speed ? ` · ${fmt(item.speed)}/s` : '');
}

function cancelUpload(item) {
  if (item.state === 'uploading') {
    item.cancel.hidden = true;
    item.controller.abort();
  } else if (item.state === 'queued') {
    setQueueState(item, 'cancelled', 'cancelled');
  }
}

async function pump() {
  if (ui.uploading) return;
  const item = ui.queue.find((entry) => entry.state === 'queued');
  if (!item) return;
  ui.uploading = true;
  try {
    await runUpload(item);
  } catch (err) {
    if (err.name === 'AbortError') {
      setQueueState(item, 'cancelled', 'cancelled — drop the same file to resume');
    } else {
      setQueueState(item, 'error', err.message);
      toast(`${item.name}: ${err.message}`, 'bad');
    }
  } finally {
    ui.uploading = false;
    await refresh();
    pump();
  }
}

async function runUpload(item) {
  setQueueState(item, 'uploading', '');
  item.received = 0;
  updateProgress(item);

  let status = { received: 0, complete: false };
  try {
    status = await api(`/api/upload?name=${encodeURIComponent(item.name)}`);
  } catch (err) {
    throw new Error(`cannot check upload state: ${err.message}`);
  }

  let overwrite = false;
  if (status.complete) {
    overwrite = await confirmAction({
      title: 'Replace archive?',
      text: `${item.name} is already in the library. The uploaded copy replaces it once the transfer finishes.`,
      ok: 'Replace',
      danger: false,
    });
    if (!overwrite) {
      setQueueState(item, 'cancelled', 'already in the library');
      return;
    }
    await api(`/api/upload?name=${encodeURIComponent(item.name)}`, { method: 'DELETE' }).catch(() => {});
    status.received = 0;
  } else if (ui.state && ui.state.zims.some((z) => z.name === item.name)) {
    overwrite = await confirmAction({
      title: 'Replace archive?',
      text: `${item.name} is already in the library. The uploaded copy replaces it once the transfer finishes.`,
      ok: 'Replace',
      danger: false,
    });
    if (!overwrite) {
      setQueueState(item, 'cancelled', 'already in the library');
      return;
    }
  }

  let offset = status.received;
  if (offset > item.total || offset === item.total) {
    await api(`/api/upload?name=${encodeURIComponent(item.name)}`, { method: 'DELETE' }).catch(() => {});
    offset = 0;
  }
  if (offset > 0) {
    item.received = offset;
    updateProgress(item);
    toast(`${item.name}: resuming at ${fmt(offset)}`, '');
  }

  let reset = false;
  let lastTime = performance.now();
  let lastBytes = offset;
  let restarted = false;

  while (offset < item.total) {
    const end = Math.min(offset + CHUNK, item.total);
    const headers = new Headers({
      'X-Ktemata': '1',
      'X-Zim-Offset': String(offset),
      'X-Zim-Total': String(item.total),
      'X-Zim-Mtime': String(item.file.lastModified),
    });
    if (overwrite) headers.set('X-Zim-Overwrite', '1');
    if (reset) headers.set('X-Zim-Reset', '1');

    const res = await fetch(`/api/upload?name=${encodeURIComponent(item.name)}`, {
      method: 'POST',
      headers,
      body: item.file.slice(offset, end),
      credentials: 'same-origin',
      signal: item.controller.signal,
    });
    const data = await res.json().catch(() => null);

    if (!res.ok) {
      const message = (data && data.error) || `HTTP ${res.status}`;
      if (res.status === 409 && /expected offset|different copy/.test(message) && !restarted) {
        // A partial chunk from an earlier run, or another writer: discard and start clean.
        restarted = true;
        setQueueState(item, 'uploading', 'restarting from the beginning');
        await api(`/api/upload?name=${encodeURIComponent(item.name)}`, { method: 'DELETE' }).catch(() => {});
        offset = 0;
        reset = true;
        continue;
      }
      if (res.status === 409 && /already exists/.test(message) && !overwrite) {
        overwrite = await confirmAction({
          title: 'Replace archive?',
          text: `${item.name} appeared in the library during the upload. Replace it with this copy?`,
          ok: 'Replace',
          danger: false,
        });
        if (!overwrite) throw new Error('already in the library');
        continue;
      }
      throw new Error(message);
    }

    reset = false;
    offset = data.done ? item.total : data.received;
    item.received = offset;
    const now = performance.now();
    if (now - lastTime > 400) {
      const rate = ((offset - lastBytes) * 1000) / (now - lastTime);
      item.speed = item.speed ? item.speed * 0.6 + rate * 0.4 : rate;
      lastTime = now;
      lastBytes = offset;
    }
    updateProgress(item);
  }

  setQueueState(item, 'done', '');
  item.meta.textContent = `done · ${fmt(item.total)}`;
  toast(`Uploaded ${item.name} — rebuild the index to publish it`, 'good');
}

/* ------------------------------------------------------------------ wiring */
$('#pick').addEventListener('click', () => $('#file').click());
$('#file').addEventListener('change', (event) => {
  enqueueFiles(event.target.files);
  event.target.value = '';
});
$('#reindex').addEventListener('click', reindex);
$('#banner-action').addEventListener('click', reindex);
$('#theme-toggle').addEventListener('click', () => {
  applyTheme(document.documentElement.dataset.theme === 'light' ? 'dark' : 'light');
});
$$('#service-actions button').forEach((button) => {
  button.addEventListener('click', () => serviceAction(button.dataset.service));
});
$('#clear-done').addEventListener('click', () => {
  ui.queue = ui.queue.filter((item) => {
    if (item.state === 'done' || item.state === 'error' || item.state === 'cancelled') {
      item.el.remove();
      return false;
    }
    return true;
  });
  $('#queue-panel').hidden = ui.queue.length === 0;
});
setupBrightness();
$('#display-power').addEventListener('click', toggleDisplay);

// Drag and drop anywhere on the page.
let dragDepth = 0;
const hasFiles = (event) => Array.from(event.dataTransfer?.types || []).includes('Files');
window.addEventListener('dragenter', (event) => {
  if (!hasFiles(event)) return;
  event.preventDefault();
  dragDepth += 1;
  $('#drop').hidden = false;
});
window.addEventListener('dragover', (event) => {
  if (hasFiles(event)) event.preventDefault();
});
window.addEventListener('dragleave', (event) => {
  if (!hasFiles(event)) return;
  dragDepth = Math.max(0, dragDepth - 1);
  if (!dragDepth) $('#drop').hidden = true;
});
window.addEventListener('drop', (event) => {
  if (!hasFiles(event)) return;
  event.preventDefault();
  dragDepth = 0;
  $('#drop').hidden = true;
  enqueueFiles(event.dataTransfer.files);
});

window.addEventListener('beforeunload', (event) => {
  if (ui.uploading || ui.queue.some((item) => item.state === 'queued')) {
    event.preventDefault();
    event.returnValue = '';
  }
});

setInterval(() => {
  if (!document.hidden) refresh();
}, POLL_MS);
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) refresh();
});

setInterval(() => {
  if (!document.hidden) tickClock();
}, 1000);

refresh();
