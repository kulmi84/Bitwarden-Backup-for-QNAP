
'use strict';

const $ = selector => document.querySelector(selector);
const folderState = { path: '/share', parent: null };
const API_ROOT = '/BitwardenBackup';
const textFields = ['name', 'server', 'targetDir', 'schedule', 'smtpMode', 'smtpHost', 'smtpUser', 'smtpFrom', 'smtpTo'];
const secretFields = ['clientId', 'clientSecret', 'masterPassword', 'kdbxPassword', 'smtpPassword'];
const numberFields = ['dailyRetention', 'weeklyRetention', 'monthlyRetention', 'yearlyRetention', 'smtpPort'];
const flags = ['enabled', 'smtpEnabled', 'notifySuccess'];
let polling;
let folderOpener;
let activeProfile;
let profileLoading = false;

function showNotice(message, error = false) {
  const el = $('#notice');
  el.textContent = message;
  el.classList.toggle('error', error);
  el.classList.remove('hidden');
  clearTimeout(showNotice.timer);
  showNotice.timer = setTimeout(() => el.classList.add('hidden'), 7000);
}

async function request(url, options = {}, profile = activeProfile) {
  const response = await fetch(API_ROOT + url, {
    ...options,
    headers: {
      'Content-Type': 'application/json', 'X-Bitwarden-Backup': '1',
      ...(profile ? { 'X-BWB-Profile': profile } : {})
    }
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) {
    if (response.status === 401 && !['/api/login', '/api/setup'].includes(url)) showView('login');
    throw new Error(body.error || 'HTTP ' + response.status);
  }
  return body;
}

function formatDateTime(value) {
  return value ? new Intl.DateTimeFormat('de-DE', { dateStyle: 'short', timeStyle: 'short' }).format(new Date(value)) : 'Noch keine';
}

function renderHistory(current) {
  const entries = current.errors || [];
  $('#errorCount').textContent = entries.length ? `(${entries.length})` : '';
  const root = $('#errorHistory');
  root.replaceChildren();
  if (!entries.length) root.textContent = current.historyError || 'Noch keine Fehler protokolliert.';
  for (const item of [...entries].reverse()) {
    const entry = document.createElement('div');
    entry.className = 'history-entry';
    entry.textContent = `${formatDateTime(item.at)} · ${item.source}${item.name ? ` · ${item.name}` : ''}: ${item.error}`;
    root.appendChild(entry);
  }
}

function formatDuration(startedAt, finishedAt) {
  const seconds = Math.max(0, Math.round((Date.parse(finishedAt) - Date.parse(startedAt)) / 1000));
  if (!Number.isFinite(seconds)) return '';
  return seconds < 60 ? `${seconds} s` : `${Math.floor(seconds / 60)} min ${seconds % 60} s`;
}

function renderRuns(current) {
  const runs = current.runs || [];
  const signature = runs.map(run => run.startedAt).join('|');
  if (signature === renderRuns.signature) return; // Geöffnete Einträge beim Abfragen nicht zuklappen.
  renderRuns.signature = signature;
  const open = new Set([...document.querySelectorAll('.run[open]')].map(item => item.dataset.key));
  const root = $('#runHistory');
  root.replaceChildren();
  $('#runCount').textContent = `Letzte 14 Tage · ${runs.length} ${runs.length === 1 ? 'Lauf' : 'Läufe'}`;
  if (!runs.length) {
    const empty = document.createElement('div');
    empty.className = 'empty';
    empty.textContent = 'Keine Sicherung in den letzten 14 Tagen protokolliert.';
    root.appendChild(empty);
    return;
  }
  for (const run of runs) {
    const results = run.results || [];
    const ok = results.filter(result => result.ok).length;
    const kind = results.length && ok === results.length ? 'ok' : ok ? 'partial' : 'failed';
    const item = document.createElement('details');
    item.className = `run ${kind}`;
    item.dataset.key = run.startedAt;
    item.open = open.has(run.startedAt);
    const summary = document.createElement('summary');
    const dot = document.createElement('span');
    dot.className = 'run-dot';
    dot.setAttribute('aria-hidden', 'true');
    const text = document.createElement('span');
    text.className = 'run-text';
    const when = document.createElement('strong');
    when.textContent = formatDateTime(run.finishedAt || run.startedAt);
    const meta = document.createElement('span');
    const duration = run.finishedAt ? formatDuration(run.startedAt, run.finishedAt) : '';
    meta.textContent = [run.trigger === 'schedule' ? 'Zeitplan' : 'Manuell', `${ok}/${results.length} erfolgreich`, duration].filter(Boolean).join(' · ');
    text.append(when, meta);
    summary.append(dot, text);
    item.appendChild(summary);
    const list = document.createElement('ul');
    for (const result of results) {
      const line = document.createElement('li');
      line.className = result.ok ? 'ok' : 'failed';
      const name = document.createElement('strong');
      name.textContent = `${result.ok ? '✓' : '✗'} ${result.name}`;
      const detail = document.createElement('span');
      detail.textContent = result.ok ? (result.file || 'gesichert') : (result.error || 'Fehler');
      line.append(name, detail);
      for (const file of result.createdArchives || []) {
        const archive = document.createElement('span');
        archive.textContent = file;
        line.appendChild(archive);
      }
      for (const warning of result.warnings || []) {
        const note = document.createElement('span');
        note.className = 'run-warning';
        note.textContent = `Warnung: ${warning}`;
        line.appendChild(note);
      }
      list.appendChild(line);
    }
    item.appendChild(list);
    root.appendChild(item);
  }
}

function folderIcon() {
  return '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 6h7l2 2h9v10H3V6Z"/></svg>';
}

async function loadFolders(folder = '/share') {
  const root = $('#folderList');
  root.innerHTML = '<div class="folder-empty">Ordner werden geladen …</div>';
  try {
    // POST vermeidet QTS-Proxy-Probleme mit kodierten /share-Pfaden in der Query.
    const result = await request('/api/folders', {
      method: 'POST',
      body: JSON.stringify({ path: folder })
    });
    folderState.path = result.path;
    folderState.parent = result.parent;
    $('#folderCurrent').textContent = result.path;
    $('#folderUp').disabled = !result.parent;
    $('#chooseFolder').disabled = result.path === '/share';
    root.innerHTML = '';

    if (!result.folders.length) {
      root.innerHTML = '<div class="folder-empty">Keine Unterordner vorhanden.</div>';
      return;
    }

    for (const folderItem of result.folders) {
      const button = document.createElement('button');
      button.className = 'folder-row';
      button.type = 'button';
      button.innerHTML = `${folderIcon()}<span></span>`;
      button.querySelector('span').textContent = folderItem.name;
      button.addEventListener('click', () => loadFolders(folderItem.path));
      root.appendChild(button);
    }
  } catch (error) {
    if (folder !== '/share') return loadFolders('/share');
    root.innerHTML = '';
    const message = document.createElement('div');
    message.className = 'folder-empty';
    message.textContent = error.message;
    root.appendChild(message);
  }
}



function showView(view) {
  for (const id of ['setup', 'login', 'app']) $('#' + id).classList.toggle('hidden', view !== id);
  if (view !== 'app') {
    clearInterval(polling);
    closeFolders();
    for (const id of secretFields) $('#' + id).value = '';
  }
}

function renderConfig(settings) {
  for (const id of [...textFields, ...numberFields]) $('#' + id).value = settings[id] ?? '';
  for (const id of flags) $('#' + id).checked = settings[id];
  for (const id of secretFields) {
    const input = $('#' + id);
    input.value = '';
    input.placeholder = settings.hasSecret[id] ? 'Gespeichert' : '';
  }
}

async function updateStatus() {
  const profile = activeProfile;
  if (!profile || profile === 'new') return;
  const status = await request('/api/status', {}, profile);
  if (activeProfile !== profile) return;
  const latest = status.latest;
  $('#runState').textContent = status.operation || (status.ready ? 'Bereit' : 'Einrichtung erforderlich');
  $('#lastRun').textContent = latest?.counts ? formatDateTime(latest.date) : 'Noch keine bestätigte';
  $('#runNow').disabled = Boolean(status.operation) || !status.ready;
  $('#connection').textContent = status.connection;
  $('#nextRun').textContent = status.next ? formatDateTime(status.next) : '—';
  $('#entries').textContent = latest?.counts?.entries ?? '—';
  $('#attachments').textContent = latest?.counts?.attachments ?? '—';
  const { Taeglich, Woechentlich, Monatlich, Jaehrlich, legacy } = status.archiveCounts;
  $('#archiveCount').textContent = status.count;
  $('#archiveBreakdown').textContent = [
    Taeglich + ' täglich', Woechentlich + ' wöchentlich', Monatlich + ' monatlich', Jaehrlich + ' jährlich',
    legacy ? legacy + ' aus 0.1.0' : ''
  ].filter(Boolean).join(' · ');
  $('#fileSize').textContent = latest ? new Intl.NumberFormat('de-DE', { maximumFractionDigits: 2 })
    .format(latest.bytes / 1024) + ' KiB' : '—';
  $('#integrity').textContent = latest?.warning || (latest?.counts ? 'KDBX geöffnet und geprüft' : 'Ausstehend');
  $('#storageStatus').textContent = status.storage;
  $('#version').textContent = 'Version ' + status.version;
  $('#warningBox').classList.toggle('hidden', status.warnings.length === 0);
  $('#warnings').replaceChildren(...status.warnings.map(warning => {
    const item = document.createElement('li');
    item.textContent = warning;
    return item;
  }));
  renderHistory(status);
  renderRuns(status);
}

async function loadProfiles() {
  const profiles = await request('/api/profiles');
  const select = $('#profileSelect');
  select.replaceChildren(...profiles.map(profile => new Option(profile.name, profile.id)));
  return profiles;
}

async function selectProfile(id) {
  if (profileLoading) return;
  profileLoading = true;
  const previous = activeProfile;
  const select = $('#profileSelect');
  select.disabled = true;
  $('#addProfile').disabled = true;
  $('#settings').classList.add('hidden');
  closeFolders();
  for (const element of document.querySelectorAll('[data-profile-status]')) element.classList.add('hidden');
  try {
    const settings = await request('/api/config', {}, id);
    activeProfile = id;
    const draft = id === 'new';
    select.querySelector('option[value="new"]')?.remove();
    if (draft) select.add(new Option('Neues Profil', 'new'));
    select.value = id;
    renderConfig(settings);
    renderRuns.signature = undefined;
    $('#testConnection').disabled = draft;
    $('#testMail').disabled = draft;
    await updateStatus().catch(error => showNotice(error.message, true));
  } catch (error) {
    select.value = previous || '';
    throw error;
  } finally {
    for (const element of document.querySelectorAll('[data-profile-status]')) {
      element.classList.toggle('hidden', !activeProfile || activeProfile === 'new');
    }
    $('#settings').classList.toggle('hidden', !activeProfile);
    select.disabled = false;
    $('#addProfile').disabled = false;
    profileLoading = false;
  }
}

async function openApp() {
  const profiles = await loadProfiles();
  await selectProfile(profiles[0].id);
  showView('app');
  clearInterval(polling);
  polling = setInterval(() => updateStatus().catch(error => showNotice(error.message, true)), 10000);
}

$('#profileSelect').addEventListener('change', event => {
  selectProfile(event.currentTarget.value).catch(error => showNotice(error.message, true));
});
$('#addProfile').addEventListener('click', () => {
  selectProfile('new').catch(error => showNotice(error.message, true));
});

for (const type of ['setup', 'login']) {
  $('#' + type + 'Form').addEventListener('submit', async event => {
    event.preventDefault();
    const password = $('#' + type + 'Password').value;
    if (type === 'setup' && password !== $('#setupPassword2').value) {
      return showNotice('Die Passwörter stimmen nicht überein.', true);
    }
    try {
      await request('/api/' + type, {
        method: 'POST', body: JSON.stringify({ password, token: $('#setupToken').value.trim() })
      });
      $('#' + type + 'Form').reset();
      await openApp();
    } catch (error) { showNotice(error.message, true); }
  });
}

$('#settings').addEventListener('submit', async event => {
  event.preventDefault();
  const input = {};
  for (const id of [...textFields, ...secretFields]) input[id] = $('#' + id).value;
  for (const id of numberFields) input[id] = $('#' + id).valueAsNumber;
  for (const id of flags) input[id] = $('#' + id).checked;
  const button = $('#save');
  const profile = activeProfile;
  button.disabled = true;
  $('#profileSelect').disabled = true;
  $('#addProfile').disabled = true;
  try {
    const saved = await request('/api/config', { method: 'PUT', body: JSON.stringify(input) }, profile);
    await loadProfiles();
    await selectProfile(saved.id);
    showNotice('Einstellungen gespeichert.');
  } catch (error) { showNotice(error.message, true); }
  finally {
    button.disabled = false;
    $('#profileSelect').disabled = false;
    $('#addProfile').disabled = false;
  }
});

for (const [id, endpoint, message] of [
  ['runNow', 'run', 'Sicherung wurde gestartet.'],
  ['testConnection', 'test-connection'],
  ['testMail', 'test-mail']
]) {
  const button = $('#' + id);
  button.addEventListener('click', async () => {
    const profile = activeProfile;
    button.disabled = true;
    try {
      const result = await request('/api/' + endpoint, { method: 'POST', body: '{}' }, profile);
      if (activeProfile === profile) showNotice(result.message || message);
    } catch (error) { if (activeProfile === profile) showNotice(error.message, true); }
    finally {
      if (activeProfile === profile) {
        button.disabled = false;
        await updateStatus().catch(() => {});
      }
    }
  });
}

function closeFolders() {
  $('#folderDialog').classList.add('hidden');
  folderOpener?.focus();
  folderOpener = null;
}

$('#browseTarget').addEventListener('click', event => {
  folderOpener = event.currentTarget;
  const current = $('#targetDir').value.trim();
  $('#folderDialog').classList.remove('hidden');
  $('#closeFolders').focus();
  loadFolders(current === '/share' || current.startsWith('/share/') ? current : '/share');
});

$('#folderUp').addEventListener('click', () => {
  if (folderState.parent) loadFolders(folderState.parent);
});
$('#chooseFolder').addEventListener('click', () => {
  $('#targetDir').value = folderState.path;
  closeFolders();
});
for (const selector of ['#closeFolders', '#cancelFolder']) $(selector).addEventListener('click', closeFolders);
$('#folderDialog').addEventListener('click', event => { if (event.target === $('#folderDialog')) closeFolders(); });
document.addEventListener('keydown', event => { if (event.key === 'Escape') closeFolders(); });

$('#logout').addEventListener('click', async () => {
  try {
    await request('/api/logout', { method: 'POST', body: '{}' });
    showView('login');
  } catch (error) { showNotice(error.message, true); }
});

request('/api/session').then(session => {
  if (session.signedIn) return openApp();
  showView(session.configured ? 'login' : 'setup');
}).catch(error => showNotice(error.message, true));
