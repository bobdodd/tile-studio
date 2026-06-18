'use strict';

const api = window.tileStudio;
const $ = (sel) => document.querySelector(sel);
const statusEl = $('#status');
const setStatus = (msg) => { statusEl.textContent = msg; };

let regions = [];
let ssh = {};
let activeRegion = null; // region object

const regionOf = (id) => regions.find((r) => r.id === id) || null;

// ---------------------------------------------------------------- tabs ------
const tabs = Array.from(document.querySelectorAll('[role="tab"]'));

function selectTab(tab) {
  tabs.forEach((t) => {
    const selected = t === tab;
    t.setAttribute('aria-selected', String(selected));
    t.tabIndex = selected ? 0 : -1;
    document.getElementById(t.getAttribute('aria-controls')).hidden = !selected;
  });
  tab.focus();
}

tabs.forEach((tab, i) => {
  tab.addEventListener('click', () => selectTab(tab));
  tab.addEventListener('keydown', (e) => {
    let next = null;
    if (e.key === 'ArrowRight' || e.key === 'ArrowDown') next = tabs[(i + 1) % tabs.length];
    else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') next = tabs[(i - 1 + tabs.length) % tabs.length];
    else if (e.key === 'Home') next = tabs[0];
    else if (e.key === 'End') next = tabs[tabs.length - 1];
    if (next) { e.preventDefault(); selectTab(next); }
  });
});

// -------------------------------------------------------------- regions -----
async function loadRegions() {
  const data = await api.getRegions();
  regions = data.regions || [];
  ssh = data.ssh || {};
  const select = $('#region-select');
  select.innerHTML = regions
    .map((r) => `<option value="${r.id}">${r.label}</option>`)
    .join('');
  const initial = data.activeRegion && regionOf(data.activeRegion) ? data.activeRegion : (regions[0] && regions[0].id);
  if (initial) {
    select.value = initial;
    await setRegion(initial, false);
  }
  fillSshForm();
}

async function setRegion(id, persist = true) {
  activeRegion = regionOf(id);
  if (!activeRegion) return;
  // Region tags on each pane heading
  document.querySelectorAll('.region-tag').forEach((el) => { el.textContent = `· ${activeRegion.label}`; });
  // Publish summary
  $('#pub-ssh').textContent = ssh.host ? `${ssh.user || '?'}@${ssh.host}` : '—';
  $('#pub-path').textContent = activeRegion.remotePath || '—';
  $('#pub-url').textContent = activeRegion.baseUrl || '—';
  if (persist) await api.setActiveRegion(id);
  await refreshTiles();
}

$('#region-select').addEventListener('change', (e) => setRegion(e.target.value));

// -------------------------------------------------------------- ssh form ----
function fillSshForm() {
  $('#cfg-host').value = ssh.host || '';
  $('#cfg-user').value = ssh.user || '';
  $('#cfg-port').value = ssh.port || 22;
  $('#cfg-key').value = ssh.sshKey || '';
}

$('#settings-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  ssh = {
    host: $('#cfg-host').value.trim(),
    user: $('#cfg-user').value.trim(),
    port: Number($('#cfg-port').value) || 22,
    sshKey: $('#cfg-key').value.trim(),
  };
  await api.saveSsh(ssh);
  if (activeRegion) $('#pub-ssh').textContent = ssh.host ? `${ssh.user || '?'}@${ssh.host}` : '—';
  setStatus('SSH settings saved.');
});

// --------------------------------------------------------------- tiles ------
function badge(tile) {
  if (!tile.present) return '<span class="badge badge-missing">missing</span>';
  if (tile.stale) return '<span class="badge badge-stale">stale</span>';
  return '<span class="badge badge-ok">current</span>';
}

async function refreshTiles() {
  if (!activeRegion) return;
  setStatus(`Reading ${activeRegion.label} inventory…`);
  const data = await api.listTiles(activeRegion.id);
  $('#stat-total').textContent = data.total;
  $('#stat-present').textContent = data.present;
  $('#stat-missing').textContent = data.missing;
  $('#stat-stale').textContent = data.stale;
  $('#generator-mtime').textContent = data.generatorMtime
    ? `Generator last changed: ${new Date(data.generatorMtime).toLocaleString()}. Tiles older than this are flagged stale.`
    : '';
  $('#tiles-tbody').innerHTML = (data.tiles || []).map((t) =>
    `<tr><td class="tile-id">${t.file}</td><td>${t.lat}</td><td>${t.lng}</td><td>${badge(t)}</td></tr>`
  ).join('');
  if (data.error) setStatus(data.error);
  else if (data.empty) setStatus(data.message);
  else setStatus(`${activeRegion.label}: ${data.present} of ${data.total} tiles on disk · ${data.stale} stale · ${data.missing} missing.`);
}

$('#refresh-tiles').addEventListener('click', refreshTiles);

// ----------------------------------------------------- generate / publish ---
function appendLog(target, payload) {
  const span = document.createElement('span');
  if (payload.stream === 'err') span.className = 'err';
  else if (payload.stream === 'sys') span.className = 'sys';
  span.textContent = payload.text;
  target.appendChild(span);
  target.scrollTop = target.scrollHeight;
}

function setRunning(channel, running) {
  if (channel === 'generate') {
    $('#run-generate').disabled = running;
    $('#cancel-generate').disabled = !running;
  } else {
    $('#run-dryrun').disabled = running;
    $('#run-publish').disabled = running;
    $('#cancel-publish').disabled = !running;
  }
}

$('#run-generate').addEventListener('click', async () => {
  if (!activeRegion) return;
  $('#generate-log').textContent = '';
  setRunning('generate', true);
  setStatus(`Generating ${activeRegion.label} tiles…`);
  const res = await api.startGenerate(activeRegion.id);
  const noteEl = $('#generate-note');
  if (res.note) { noteEl.textContent = res.note; noteEl.hidden = false; } else { noteEl.hidden = true; }
  if (!res.ok) { setStatus(res.error); setRunning('generate', false); }
});

$('#cancel-generate').addEventListener('click', () => api.cancelTask());
$('#cancel-publish').addEventListener('click', () => api.cancelTask());

async function publish(dryRun) {
  if (!activeRegion) return;
  $('#publish-log').textContent = '';
  setRunning('publish', true);
  setStatus(dryRun ? `Dry run: ${activeRegion.label}…` : `Publishing ${activeRegion.label}…`);
  const res = await api.startPublish(activeRegion.id, dryRun);
  if (!res.ok) { setStatus(res.error); setRunning('publish', false); }
  else if (res.command) appendLog($('#publish-log'), { stream: 'sys', text: res.command + '\n\n' });
}

$('#run-dryrun').addEventListener('click', () => publish(true));
$('#run-publish').addEventListener('click', () => publish(false));

api.onLog((payload) => {
  const target = payload.channel === 'generate' ? $('#generate-log') : $('#publish-log');
  appendLog(target, payload);
});

api.onTaskDone(({ channel, code }) => {
  setRunning(channel, false);
  const what = channel === 'generate' ? 'Generation' : 'Publish';
  setStatus(code === 0 ? `${what} finished successfully.` : `${what} stopped (exit code ${code}).`);
  if (channel === 'generate' && code === 0) refreshTiles();
});

// --------------------------------------------------------------- startup ----
loadRegions();
