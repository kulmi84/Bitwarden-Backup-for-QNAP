
'use strict';

const english = /* locale catalog */ {};
const $ = selector => document.querySelector(selector);
const folderState = { path: '/share', parent: null, generation: 0, ready: false, busy: false };
const API_ROOT = '/BitwardenBackup';
const textFields = ['name', 'server', 'targetDir', 'schedule'];
const secretFields = ['clientId', 'clientSecret', 'masterPassword', 'kdbxPassword'];
const numberFields = ['dailyRetention', 'weeklyRetention', 'monthlyRetention', 'yearlyRetention'];
let polling;
let folderOpener;
let activeProfile;
let profileLoading = false;
let language = 'de';
let currentStatus;
let currentRuns;
let folderMessage;
let folderCreateError;
const staticText = [...document.querySelectorAll('[data-i18n]')].map(node => [node, node.textContent]);
const accessibleLabels = [...document.querySelectorAll('[data-i18n-label]')]
  .map(node => [node, node.getAttribute('aria-label')]);

function t(message) {
  return language === 'en' && Object.hasOwn(english, message) ? english[message] : message;
}

function setLanguage(value) {
  language = value === 'en' ? 'en' : 'de';
  document.documentElement.lang = language;
  $('#language').value = language;
  for (const [node, message] of staticText) node.textContent = t(message);
  for (const [node, message] of accessibleLabels) node.setAttribute('aria-label', t(message));
  for (const id of secretFields) {
    const input = $('#' + id);
    input.placeholder = input.dataset.saved === 'true' ? t('Gespeichert') : '';
  }
  const draft = $('#profileSelect option[value="new"]');
  if (draft) draft.text = t('Neues Profil');
  if (folderMessage) folderMessage.node.textContent = t(folderMessage.text);
  if (folderCreateError) $('#folderCreateError').textContent = t(folderCreateError);
  if (showNotice.message) $('#notice').textContent = t(showNotice.message);
  if (currentRuns) renderRuns(currentRuns);
  if (currentStatus) renderStatus(currentStatus);
}

$('#language').addEventListener('change', event => {
  setLanguage(event.currentTarget.value);
  try { localStorage.setItem('BitwardenBackup.language', language); } catch { /* Browser storage is optional. */ }
});
try { language = localStorage.getItem('BitwardenBackup.language'); } catch { /* Use the default language. */ }
setLanguage(language);

function showNotice(message, error = false) {
  const el = $('#notice');
  showNotice.message = message;
  el.textContent = t(message);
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
    throw new Error(body.error || 'HTTP ' + response.status);
  }
  return body;
}

function formatDateTime(value) {
  return value ? new Intl.DateTimeFormat(language === 'en' ? 'en-GB' : 'de-DE', {
    dateStyle: 'short', timeStyle: 'short'
  }).format(new Date(value)) : t('Noch keine');
}

function renderHistory(current) {
  const entries = current.errors || [];
  $('#errorCount').textContent = entries.length ? `(${entries.length})` : '';
  const root = $('#errorHistory');
  root.replaceChildren();
  if (!entries.length) root.textContent = t(current.historyError || 'Noch keine Fehler protokolliert.');
  for (const item of [...entries].reverse()) {
    const entry = document.createElement('div');
    entry.className = 'history-entry';
    entry.textContent = [formatDateTime(item.at), t(item.source), item.name].filter(Boolean).join(' · ') + ': ' + t(item.error);
    root.appendChild(entry);
  }
}

function formatDuration(startedAt, finishedAt) {
  const seconds = Math.max(0, Math.round((Date.parse(finishedAt) - Date.parse(startedAt)) / 1000));
  if (!Number.isFinite(seconds)) return '';
  return seconds < 60 ? `${seconds} s` : `${Math.floor(seconds / 60)} min ${seconds % 60} s`;
}

function renderRuns(runs) {
  const signature = JSON.stringify([language, runs.map(run => [run.profileId, run.startedAt, run.profileName])]);
  if (signature === renderRuns.signature) return; // Geöffnete Einträge beim Abfragen nicht zuklappen.
  renderRuns.signature = signature;
  const open = new Set([...document.querySelectorAll('.run[open]')].map(item => item.dataset.key));
  const root = $('#runHistory');
  root.replaceChildren();
  $('#runCount').textContent = [t('Alle Profile'), t('Letzte 14 Tage'),
    runs.length + ' ' + t(runs.length === 1 ? 'Lauf' : 'Läufe')].join(' · ');
  if (!runs.length) {
    const empty = document.createElement('div');
    empty.className = 'empty';
    empty.textContent = t('Keine Sicherung in den letzten 14 Tagen protokolliert.');
    root.appendChild(empty);
    return;
  }
  for (const run of runs) {
    const results = run.results || [];
    const ok = results.filter(result => result.ok).length;
    const kind = results.length && ok === results.length ? 'ok' : ok ? 'partial' : 'failed';
    const item = document.createElement('details');
    item.className = `run ${kind}`;
    item.dataset.key = run.profileId + ':' + run.startedAt;
    item.open = open.has(item.dataset.key);
    const summary = document.createElement('summary');
    const dot = document.createElement('span');
    dot.className = 'run-dot';
    dot.setAttribute('aria-hidden', 'true');
    const text = document.createElement('span');
    text.className = 'run-text';
    const profile = document.createElement('strong');
    profile.textContent = run.profileName;
    const when = document.createElement('span');
    when.textContent = formatDateTime(run.finishedAt || run.startedAt);
    const meta = document.createElement('span');
    const duration = run.finishedAt ? formatDuration(run.startedAt, run.finishedAt) : '';
    meta.textContent = [t(run.trigger === 'schedule' ? 'Zeitplan' : 'Manuell'),
      ok + '/' + results.length + ' ' + t('erfolgreich'), duration].filter(Boolean).join(' · ');
    text.append(profile, when, meta);
    summary.append(dot, text);
    item.appendChild(summary);
    const list = document.createElement('ul');
    for (const result of results) {
      const line = document.createElement('li');
      line.className = result.ok ? 'ok' : 'failed';
      const name = document.createElement('strong');
      name.textContent = `${result.ok ? '✓' : '✗'} ${result.name}`;
      const detail = document.createElement('span');
      detail.textContent = result.ok ? (result.file || t('gesichert')) : t(result.error || 'Fehler');
      line.append(name, detail);
      for (const file of result.createdArchives || []) {
        const archive = document.createElement('span');
        archive.textContent = file;
        line.appendChild(archive);
      }
      for (const warning of result.warnings || []) {
        const note = document.createElement('span');
        note.className = 'run-warning';
        note.textContent = t('Warnung') + ': ' + t(warning);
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

function showFolderMessage(text) {
  const node = document.createElement('div');
  node.className = 'folder-empty';
  node.textContent = t(text);
  $('#folderList').replaceChildren(node);
  folderMessage = { node, text };
}

function updateFolderActions() {
  const ready = folderState.ready && !folderState.busy;
  const canUseFolder = ready && folderState.parent !== null;
  $('#folderUp').disabled = !canUseFolder;
  $('#chooseFolder').disabled = !canUseFolder;
  $('#newFolder').disabled = !canUseFolder;
  $('#createFolder').disabled = !canUseFolder;
  $('#newFolderName').disabled = !canUseFolder;
}

function setFolderCreateError(message) {
  folderCreateError = message;
  const error = $('#folderCreateError');
  error.textContent = t(message);
  error.classList.toggle('hidden', !message);
}

function closeFolderForm() {
  $('#createFolderForm').classList.add('hidden');
  $('#newFolder').setAttribute('aria-expanded', 'false');
  $('#createFolderForm').reset();
  setFolderCreateError('');
}

function renderFolders(result) {
  const root = $('#folderList');
  folderState.path = result.path;
  folderState.parent = result.parent;
  folderState.ready = true;
  $('#folderCurrent').textContent = result.path;
  root.replaceChildren();
  folderMessage = null;
  if (!result.folders.length) {
    showFolderMessage('Keine Unterordner vorhanden.');
    return;
  }
  for (const folderItem of result.folders) {
    const button = document.createElement('button');
    button.className = 'folder-row';
    button.type = 'button';
    button.innerHTML = folderIcon() + '<span></span>';
    button.querySelector('span').textContent = folderItem.name;
    button.addEventListener('click', () => {
      if (!folderState.busy) void loadFolders(folderItem.path);
    });
    root.appendChild(button);
  }
}

async function loadFolders(folder = '/share') {
  const generation = ++folderState.generation;
  folderState.busy = true;
  folderState.ready = false;
  closeFolderForm();
  updateFolderActions();
  showFolderMessage('Ordner werden geladen …');
  try {
    // POST vermeidet QTS-Proxy-Probleme mit kodierten /share-Pfaden in der Query.
    const result = await request('/api/folders', {
      method: 'POST',
      body: JSON.stringify({ path: folder })
    });
    if (generation === folderState.generation) renderFolders(result);
  } catch (error) {
    if (generation !== folderState.generation) return;
    if (folder !== '/share') return loadFolders('/share');
    showFolderMessage(error.message);
  } finally {
    if (generation === folderState.generation) {
      folderState.busy = false;
      updateFolderActions();
    }
  }
}



function showView(view) {
  for (const id of ['unavailable', 'app']) $('#' + id).classList.toggle('hidden', view !== id);
  if (view !== 'app') {
    clearInterval(polling);
    closeFolders();
    currentStatus = null;
    for (const id of secretFields) $('#' + id).value = '';
  }
}

function renderConfig(settings) {
  for (const id of [...textFields, ...numberFields]) $('#' + id).value = settings[id] ?? '';
  $('#enabled').checked = settings.enabled;
  $('#caUpload').value = '';
  $('#caRemove').checked = false;
  $('#caSettings').open = Boolean(settings.hasCaCertificate);
  $('#caSaved').classList.toggle('hidden', !settings.hasCaCertificate);
  $('#caRemoveOption').classList.toggle('hidden', !settings.hasCaCertificate);
  for (const id of secretFields) {
    const input = $('#' + id);
    input.value = '';
    input.dataset.saved = Boolean(settings.hasSecret[id]);
    input.placeholder = settings.hasSecret[id] ? t('Gespeichert') : '';
  }
}

async function updateStatus() {
  const profile = activeProfile;
  if (!profile || profile === 'new') return;
  const status = await request('/api/status', {}, profile);
  if (activeProfile !== profile) return;
  currentStatus = status;
  renderStatus(status);
}

async function updateRuns() {
  currentRuns = await request('/api/runs', {}, null);
  renderRuns(currentRuns);
}

function renderStatus(status) {
  const latest = status.latest;
  $('#runState').textContent = t(status.operation || (status.ready ? 'Bereit' : 'Einrichtung erforderlich'));
  $('#lastRun').textContent = latest?.counts ? formatDateTime(latest.date) : t('Noch keine bestätigte');
  $('#runNow').disabled = Boolean(status.operation) || !status.ready;
  $('#connection').textContent = t(status.connection);
  $('#nextRun').textContent = status.next ? formatDateTime(status.next) : '—';
  $('#entries').textContent = latest?.counts?.entries ?? '—';
  $('#attachments').textContent = latest?.counts?.attachments ?? '—';
  const { Taeglich, Woechentlich, Monatlich, Jaehrlich, legacy } = status.archiveCounts;
  $('#archiveCount').textContent = status.count;
  $('#archiveBreakdown').textContent = [
    Taeglich + ' ' + t('täglich'), Woechentlich + ' ' + t('wöchentlich'), Monatlich + ' ' + t('monatlich'),
    Jaehrlich + ' ' + t('jährlich'), legacy ? legacy + ' ' + t('aus 0.1.0') : ''
  ].filter(Boolean).join(' · ');
  $('#fileSize').textContent = latest ? new Intl.NumberFormat(language === 'en' ? 'en-GB' : 'de-DE', { maximumFractionDigits: 2 })
    .format(latest.bytes / 1024) + ' KiB' : '—';
  $('#integrity').textContent = t(latest?.warning || (latest?.counts ? 'KDBX geöffnet und geprüft' : 'Ausstehend'));
  $('#storageStatus').textContent = t(status.storage);
  $('#version').textContent = 'Version ' + status.version;
  $('#warningBox').classList.toggle('hidden', status.warnings.length === 0);
  $('#warnings').replaceChildren(...status.warnings.map(warning => {
    const item = document.createElement('li');
    item.textContent = t(warning);
    return item;
  }));
  renderHistory(status);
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
    currentStatus = null;
    const draft = id === 'new';
    select.querySelector('option[value="new"]')?.remove();
    if (draft) select.add(new Option(t('Neues Profil'), 'new'));
    select.value = id;
    renderConfig(settings);
    $('#testConnection').disabled = draft;
    $('#testWarning').disabled = draft;
    await updateStatus();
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
  await Promise.all([selectProfile(profiles[0].id), updateRuns()]);
  showView('app');
  $('#notice').classList.add('hidden');
  clearInterval(polling);
  polling = setInterval(() => {
    Promise.all([updateStatus(), updateRuns()]).catch(error => showNotice(error.message, true));
  }, 10000);
}

$('#profileSelect').addEventListener('change', event => {
  selectProfile(event.currentTarget.value).catch(error => showNotice(error.message, true));
});
$('#addProfile').addEventListener('click', () => {
  selectProfile('new').catch(error => showNotice(error.message, true));
});

$('#caUpload').addEventListener('change', () => {
  if ($('#caUpload').files.length) $('#caRemove').checked = false;
});
$('#caRemove').addEventListener('change', event => {
  if (event.currentTarget.checked) $('#caUpload').value = '';
});

$('#settings').addEventListener('submit', async event => {
  event.preventDefault();
  const input = {};
  for (const id of [...textFields, ...secretFields]) input[id] = $('#' + id).value;
  for (const id of numberFields) input[id] = $('#' + id).valueAsNumber;
  input.enabled = $('#enabled').checked;
  const button = $('#save');
  const profile = activeProfile;
  button.disabled = true;
  $('#profileSelect').disabled = true;
  $('#addProfile').disabled = true;
  try {
    const certificate = $('#caUpload').files[0];
    if (certificate) {
      if (certificate.size > 16384) throw new Error('Die Zertifikatsdatei darf höchstens 16 KiB groß sein.');
      const bytes = new Uint8Array(await certificate.arrayBuffer());
      input.caCertificate = btoa(String.fromCharCode(...bytes));
    } else if ($('#caRemove').checked) input.caCertificate = null;
    const saved = await request('/api/config', { method: 'PUT', body: JSON.stringify(input) }, profile);
    await loadProfiles();
    await Promise.all([selectProfile(saved.id), updateRuns()]);
    showNotice('Einstellungen gespeichert.');
  } catch (error) { showNotice(error.message, true); }
  finally {
    button.disabled = false;
    $('#profileSelect').disabled = false;
    $('#addProfile').disabled = false;
  }
});

function refreshQtsTasks() {
  if (window.parent === window) return;
  try {
    // QTS stops polling external apps after an empty task list.
    window.parent.os?.getExtraTaskStore?.('BitwardenBackup')?.load();
  } catch {
    // The QTS desktop API is optional, including when embedded on another origin.
  }
}

$('#runAll').addEventListener('click', async event => {
  const button = event.currentTarget;
  button.disabled = true;
  try {
    const { queued, busy, incomplete } = await request('/api/run-all', { method: 'POST', body: '{}' }, null);
    if (queued || busy) refreshQtsTasks();
    const counts = [
      queued && `${queued} ${t('zur Sicherung eingereiht')}`,
      busy && `${busy} ${t('bereits aktiv oder eingereiht')}`,
      incomplete && `${incomplete} ${t('nicht vollständig eingerichtet')}`
    ];
    showNotice(counts.filter(Boolean).join(' · '));
  } catch (error) { showNotice(error.message, true); }
  finally {
    button.disabled = false;
    await updateStatus().catch(() => {});
  }
});

for (const [id, endpoint, message] of [
  ['runNow', 'run', 'Sicherung wurde gestartet.'],
  ['testConnection', 'test-connection'],
  ['testWarning', 'test-warning']
]) {
  const button = $('#' + id);
  button.addEventListener('click', async () => {
    const profile = activeProfile;
    button.disabled = true;
    try {
      const result = await request('/api/' + endpoint, { method: 'POST', body: '{}' }, profile);
      if (id === 'runNow') refreshQtsTasks();
      if (activeProfile === profile) showNotice(result.message || message, result.historySaved === false);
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
  folderState.generation++;
  closeFolderForm();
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
$('#newFolder').addEventListener('click', () => {
  const form = $('#createFolderForm');
  if (!form.classList.contains('hidden')) {
    closeFolderForm();
    return;
  }
  form.classList.remove('hidden');
  $('#newFolder').setAttribute('aria-expanded', 'true');
  $('#newFolderName').focus();
});
$('#createFolderForm').addEventListener('submit', async event => {
  event.preventDefault();
  const input = $('#newFolderName');
  const generation = folderState.generation;
  const body = JSON.stringify({ path: folderState.path, name: input.value });
  folderState.busy = true;
  updateFolderActions();
  setFolderCreateError('');
  let created = false;
  try {
    const result = await request('/api/create-folder', { method: 'POST', body });
    if (generation !== folderState.generation) return;
    closeFolderForm();
    renderFolders(result);
    created = true;
  } catch (error) {
    if (generation === folderState.generation) setFolderCreateError(error.message);
  } finally {
    if (generation === folderState.generation) {
      folderState.busy = false;
      updateFolderActions();
      (created ? $('#chooseFolder') : input).focus();
    }
  }
});
for (const selector of ['#closeFolders', '#cancelFolder']) $(selector).addEventListener('click', closeFolders);
$('#folderDialog').addEventListener('click', event => { if (event.target === $('#folderDialog')) closeFolders(); });
document.addEventListener('keydown', event => {
  if (event.key !== 'Escape' || $('#folderDialog').classList.contains('hidden')) return;
  if (!folderState.busy && !$('#createFolderForm').classList.contains('hidden')) {
    closeFolderForm();
    $('#newFolder').focus();
  } else closeFolders();
});

async function loadDashboard() {
  const retry = $('#retryLoad');
  retry.disabled = true;
  try {
    await openApp();
  } catch (error) {
    showView('unavailable');
    showNotice(error.message, true);
  } finally { retry.disabled = false; }
}

$('#retryLoad').addEventListener('click', loadDashboard);
void loadDashboard();
