
'use strict';

const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { randomBytes, randomUUID, X509Certificate } = require('node:crypto');
const { DEFAULT_PROFILE, loadConfig, newProfile, profileDirectory, saveConfig, qnapMode, secretNames,
  readJson, atomicJson } = require('./config');
const { archiveIndex, archives, periods, validRetention } = require('./archives');
const { runBackup } = require('./backup');
const { assertDistinctTarget, checkOwner, LATEST, targetPath } = require('./targets');
const { localDay, nextRun, ready, scheduledToday } = require('./schedule');
const { withVault } = require('./bitwarden');
const { createSubfolder, listFolders } = require('./folders');
const { loadHistory, recordError } = require('./history');
const { loadRuns, recordRun, recentRuns } = require('./runs');
const { sendTestWarning, qulog } = require('./notifications');
const { english } = require('./i18n');
const { stateFile } = require('./watchdog');
const { version } = require('../package.json');

const host = '127.0.0.1';
const port = Number(process.env.BWB_PORT || 19885);
const prefix = '/BitwardenBackup';
const publicDir = path.join(__dirname, '../public');
const html = fs.readFileSync(path.join(publicDir, 'index.html'), 'utf8');
const css = fs.readFileSync(path.join(publicDir, 'styles.css'), 'utf8');
const script = fs.readFileSync(path.join(publicDir, 'app.js'), 'utf8')
  .replace('/* locale catalog */ {}', () => JSON.stringify(english).replace(/</g, '\\u003c'));
const scheduledFile = id => path.join(profileDirectory(id), 'scheduled.json');
const verifiedFile = id => path.join(profileDirectory(id), 'verified.json');
let { profiles } = loadConfig({ migrate: true });
let operation = null;
let nextTaskId = 0;
const queue = new Map();
const connections = new Map();

function json(res, status, payload) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(payload));
}

async function readBody(req) {
  if (!/^application\/json(?:;|$)/i.test(req.headers['content-type'] || '')) throw new Error('JSON erforderlich.');
  const chunks = [];
  let length = 0;
  for await (const chunk of req) {
    length += chunk.length;
    if (length > 32 * 1024) throw new Error('Anfrage zu groß.');
    chunks.push(chunk);
  }
  const data = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('Ungültige Eingabe.');
  return data;
}

function publicConfig(profile) {
  const { secrets, caCertificate, configuredAt, passwordVersion, legacyTarget, legacySource, ...settings } = profile;
  return { ...settings, hasCaCertificate: Boolean(caCertificate),
    hasSecret: Object.fromEntries(secretNames.map(key => [key, Boolean(secrets[key])])) };
}

function readCaCertificate(upload) {
  try {
    if (typeof upload !== 'string' || upload.length > 21848) throw new Error();
    const file = Buffer.from(upload, 'base64');
    if (file.length > 16384 || file.toString('base64') !== upload) throw new Error();
    const pem = /^-----BEGIN CERTIFICATE-----\s+([A-Za-z0-9+/=\r\n]+)\s+-----END CERTIFICATE-----$/
      .exec(file.toString('utf8').trim());
    const der = pem ? Buffer.from(pem[1].replace(/\s/g, ''), 'base64') : file;
    const certificate = new X509Certificate(der);
    if (!certificate.ca || !certificate.raw.equals(der)) throw new Error();
    return certificate.toString();
  } catch {
    throw new Error('Wähle ein einzelnes öffentliches CA-Zertifikat im PEM- oder DER-Format (maximal 16 KiB).');
  }
}

function validatedSettings(input, config) {
  const next = { ...config, secrets: { ...config.secrets } };
  if (typeof input.name !== 'string' || !input.name.trim() || input.name.trim().length > 80 ||
      /[\x00-\x1f\x7f]/.test(input.name)) throw new Error('Gib einen Profilnamen mit maximal 80 Zeichen ein.');
  next.name = input.name.trim();
  for (const key of ['server', 'targetDir', 'schedule']) {
    const value = input[key];
    if (typeof value !== 'string' || value.length > 512 || /[\x00-\x1f\x7f]/.test(value)) {
      throw new Error('Ungültige Einstellungen.');
    }
    next[key] = value.trim();
  }
  let server;
  try { server = new URL(next.server); } catch { throw new Error('Ungültige Bitwarden-Serveradresse.'); }
  if (server.protocol !== 'https:' || server.username || server.password || server.search || server.hash) {
    throw new Error('Bitwarden benötigt eine HTTPS-Adresse ohne Anmeldedaten oder URL-Zusätze.');
  }
  next.server = server.href.replace(/\/$/, '');
  if (input.caCertificate === null) delete next.caCertificate;
  else if (input.caCertificate !== undefined) next.caCertificate = readCaCertificate(input.caCertificate);
  else if (next.caCertificate && next.server !== config.server) {
    throw new Error('Wähle beim Ändern der Serveradresse ein CA-Zertifikat aus oder entferne das gespeicherte Zertifikat.');
  }
  if (!path.isAbsolute(next.targetDir) || /^\\\\/.test(next.targetDir)) throw new Error('Absoluter lokaler Zielpfad erforderlich.');
  next.targetDir = path.resolve(next.targetDir);
  try { targetPath(next.targetDir, true); }
  catch { throw new Error('Zielordner muss in einer verfügbaren QNAP-Freigabe liegen.'); }
  assertDistinctTarget(next, profiles);
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(next.schedule)) throw new Error('Ungültige Sicherungszeit.');
  for (const { setting } of periods) {
    if (!validRetention(input[setting])) throw new Error('Je Archivstufe sind 1 bis 3650 Stände zulässig.');
    next[setting] = input[setting];
  }
  next.enabled = input.enabled === true;
  for (const key of secretNames) {
    if (input[key] === '' || input[key] === undefined) continue;
    if (typeof input[key] !== 'string' || input[key].length > 1024 || /[\x00\r\n]/.test(input[key])) {
      throw new Error('Ungültiger Wert für ein Zugangsdatenfeld.');
    }
    next.secrets[key] = input[key];
  }
  if (next.secrets.kdbxPassword && (next.secrets.kdbxPassword.length < 14 ||
      next.secrets.kdbxPassword === next.secrets.masterPassword)) {
    throw new Error('Das separate KeePass-Masterpasswort benötigt mindestens 14 Zeichen und muss sich vom Bitwarden-Masterpasswort unterscheiden.');
  }
  if (next.secrets.kdbxPassword !== config.secrets.kdbxPassword) {
    next.passwordVersion = randomBytes(16).toString('hex');
  }
  checkOwner(next.targetDir, next);
  if (next.targetDir !== config.targetDir || !next.configuredAt) next.configuredAt = Date.now();
  return next;
}

async function status(config) {
  const dirForProfile = profileDirectory(config.id);
  let latest = null;
  let index = archiveIndex();
  let storage = 'Zielordner verfügbar';
  try {
    const dir = targetPath(config.targetDir);
    assertDistinctTarget(config, profiles);
    checkOwner(dir, config);
    index = await archives(dir);
    const stat = await fs.promises.lstat(path.join(dir, LATEST));
    if (!stat.isFile()) throw new Error();
    const watch = readJson(stateFile(config.id), {});
    const verified = readJson(verifiedFile(config.id));
    const manual = verified?.mtime === stat.mtimeMs && verified.bytes === stat.size &&
      verified.targetDir === config.targetDir && verified.passwordVersion === config.passwordVersion ? verified : null;
    const watched = watch.mtime === stat.mtimeMs && watch.targetDir === config.targetDir &&
      watch.passwordVersion === config.passwordVersion ? watch : null;
    latest = { date: stat.mtime.toISOString(), bytes: stat.size, counts: watched ? watched.verified || null : manual,
      warning: watched?.warning };
  } catch (error) {
    if (error.code === 'ENOENT' && Object.values(index).some(entries => entries.length)) storage = 'Aktuelle Sicherung fehlt.';
    else if (!fs.existsSync(config.targetDir)) storage = 'Zielordner fehlt oder ist nicht verfügbar.';
    else if (error.code !== 'ENOENT') storage = 'Zielordner oder aktuelle Sicherung nicht lesbar.';
  }
  let warnings = [];
  let runs = [];
  try { runs = loadRuns(dirForProfile); } catch { /* Die übrige Statusanzeige bleibt verfügbar. */ }
  for (let index = runs.length - 1; index >= 0; index--) {
    if (runs[index].complete) { warnings = runs[index].results[0].warnings; break; }
  }
  let errors = [];
  try { errors = loadHistory(dirForProfile); } catch { /* Die übrige Statusanzeige bleibt verfügbar. */ }
  const archiveCounts = Object.fromEntries(Object.entries(index).map(([key, entries]) => [key, entries.length]));
  const count = Object.values(archiveCounts).reduce((total, current) => total + current, 0);
  return { operation: operation?.id === config.id ? operation.label : queue.has(config.id) ? 'Sicherung wartet' : null,
    connection: connections.get(config.id) || 'Nicht geprüft', latest, count, archiveCounts, storage, warnings, errors,
    next: nextRun(config), runs: recentRuns(runs), ready: ready(config), version };
}

function note(id, source, error) {
  try { recordError(profileDirectory(id), { source, error }); }
  catch { console.error('Ein Eintrag konnte nicht in der Fehlerhistorie gespeichert werden.'); }
}

async function executeBackup(current, trigger) {
  const startedAt = new Date().toISOString();
  let item = { name: current.name, ok: false };
  try {
    const result = await runBackup(current, { profiles, reportTask: (status, progress) => {
      operation.taskStatus = status;
      operation.taskProgress = progress;
    } });
    item = { ...item, ...result, ok: true };
    connections.set(current.id, 'Verbunden');
    try {
      const stat = await fs.promises.stat(path.join(current.targetDir, LATEST));
      atomicJson(verifiedFile(current.id), {
        targetDir: current.targetDir, passwordVersion: current.passwordVersion, mtime: stat.mtimeMs, bytes: stat.size,
        entries: result.entries, attachments: result.attachments
      });
    } catch { note(current.id, 'Sicherung', 'Prüfstatus konnte nicht gespeichert werden.'); }
    qulog(0, current.name + ': Sicherung erstellt und geöffnet.');
  } catch (error) {
    item.error = /^(Bitwarden: |Bitwarden-Zugangsdaten|Separates KeePass|(?:Der )?Zielordner|KDBX-)/.test(error.message) ?
      error.message : 'Sicherung fehlgeschlagen.';
    if (item.error.startsWith('Bitwarden')) connections.set(current.id, 'Verbindung oder Abruf fehlgeschlagen');
    note(current.id, 'Sicherung', item.error);
    qulog(2, current.name + ': Sicherung fehlgeschlagen.');
  }
  try {
    recordRun(profileDirectory(current.id), { startedAt, finishedAt: new Date().toISOString(), results: [item] }, trigger);
  } catch { note(current.id, 'Sicherung', 'Sicherungsverlauf konnte nicht gespeichert werden.'); }
}

async function drainQueue() {
  if (operation || !queue.size) return;
  const [id, job] = queue.entries().next().value;
  queue.delete(id);
  operation = { id, label: 'Sicherung läuft', backup: true, taskId: ++nextTaskId };
  try {
    if (job.day) atomicJson(scheduledFile(id), { day: job.day });
    await executeBackup(job.profile, job.day ? 'schedule' : 'manual');
  } catch {
    note(id, 'Sicherung', 'Sicherungsauftrag konnte nicht verarbeitet werden.');
  } finally {
    operation = null;
    void drainQueue();
  }
}

function desktopTasks() {
  const tasks = [];
  if (operation?.backup) {
    const task = {
      task_id: operation.taskId,
      task_name: 'Tresorsicherung',
      type_name: 'Bitwarden Backup',
      status: 3,
      status_msg: operation.taskStatus || operation.label
    };
    if (Number.isFinite(operation.taskProgress)) task.progress = operation.taskProgress;
    tasks.push(task);
  }
  return { datas: { tasks } };
}

function servePage(res) {
  const nonce = randomBytes(18).toString('base64');
  res.setHeader('Content-Security-Policy', "default-src 'none'; script-src 'nonce-" + nonce +
    "'; style-src 'nonce-" + nonce + "'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'self'; base-uri 'none'; form-action 'self'");
  res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
  res.end(html.replace('<!-- styles -->', () => '<style nonce="' + nonce + '">' + css + '</style>')
    .replace('<!-- script -->', () => '<script nonce="' + nonce + '">' + script + '</script>'));
}

const routes = new Set(['/profiles', '/config', '/status', '/runs', '/folders', '/create-folder', '/run', '/run-all',
  '/test-connection', '/test-warning']);

async function api(req, res, route) {
  if (req.headers['x-bitwarden-backup'] !== '1' || req.headers['sec-fetch-site'] === 'cross-site') {
    return json(res, 403, { error: 'Anfrage abgewiesen.' });
  }
  const endpoint = req.method + ' ' + route;
  if (req.method !== 'GET' && qnapMode && !/^https:\/\//.test(req.headers.origin || '')) {
    return json(res, 403, { error: 'Öffne die App über eine HTTPS-Verbindung zu QTS.' });
  }
  // In QTS the loopback listener is reached through the QTS desktop proxy,
  // as in Google Calendar Backup. The local development server accepts local hosts.
  if (!qnapMode && !/^(?:127\.0\.0\.1|localhost)(?::\d+)?$/i.test(req.headers.host || '')) {
    return json(res, 403, { error: 'Anfrage abgewiesen.' });
  }
  if (endpoint === 'GET /profiles') {
    return json(res, 200, profiles.map(({ id, name }) => ({ id, name })));
  }
  if (endpoint === 'POST /run-all') {
    const result = { queued: 0, busy: 0, incomplete: 0 };
    for (const profile of profiles) {
      if (!ready(profile)) {
        result.incomplete++;
      } else if (queue.has(profile.id) || (operation?.backup && operation.id === profile.id)) {
        result.busy++;
      } else {
        queue.set(profile.id, { profile });
        result.queued++;
      }
    }
    if (!result.queued && !result.busy) {
      return json(res, 400, { error: 'Richte mindestens ein Sicherungsprofil vollständig ein.' });
    }
    json(res, result.queued ? 202 : 200, result);
    void drainQueue();
    return;
  }
  if (endpoint === 'GET /runs') {
    const now = Date.now();
    const runs = profiles.flatMap(({ id, name }) => {
      try {
        return recentRuns(loadRuns(profileDirectory(id)), now).map(run => ({ ...run, profileId: id, profileName: name }));
      } catch {
        return [];
      }
    });
    runs.sort((a, b) => Date.parse(b.startedAt) - Date.parse(a.startedAt));
    return json(res, 200, runs);
  }
  if (endpoint === 'POST /folders') {
    const { path: folder } = await readBody(req);
    try { return json(res, 200, listFolders(typeof folder === 'string' ? folder : '/share')); }
    catch { return json(res, 400, { error: 'Freigabe oder Ordner nicht verfügbar.' }); }
  }
  if (endpoint === 'POST /create-folder') {
    const { path: folder, name } = await readBody(req);
    try { return json(res, 201, createSubfolder(folder, name)); }
    catch (error) { return json(res, 400, { error: error.message }); }
  }
  const id = req.headers['x-bwb-profile'] || DEFAULT_PROFILE;
  const creating = id === 'new';
  const config = creating && route === '/config' ? newProfile('new') : profiles.find(profile => profile.id === id);
  if (!config) return json(res, 404, { error: 'Sicherungsprofil nicht gefunden.' });
  switch (endpoint) {
    case 'GET /config':
      return json(res, 200, publicConfig(config));
    case 'GET /status':
      return json(res, 200, await status(config));
    case 'PUT /config': {
      const input = await readBody(req);
      if (operation?.id === id || queue.has(id)) return json(res, 409, { error: 'Für dieses Profil läuft oder wartet ein Vorgang.' });
      // Das Einlesen des Request-Bodys gibt anderen Anfragen Gelegenheit, das Profil zu speichern.
      const current = creating ? newProfile(randomUUID()) : profiles.find(profile => profile.id === id);
      let next;
      try { next = validatedSettings(input, current); }
      catch (error) { return json(res, 400, { error: error.message }); }
      const updated = creating ? [...profiles, next] : profiles.map(profile => profile.id === id ? next : profile);
      saveConfig({ profiles: updated });
      profiles = updated;
      connections.delete(next.id);
      return json(res, 200, publicConfig(next));
    }
    case 'POST /test-connection':
      if (operation) return json(res, 409, { error: 'Ein Vorgang läuft bereits.' });
      operation = { id, label: 'Verbindung wird geprüft' };
      try {
        await withVault(config, async () => {});
        connections.set(id, 'Verbunden');
        return json(res, 200, { message: 'Anmeldung, Entsperren und Synchronisierung erfolgreich.' });
      } catch (error) {
        connections.set(id, 'Verbindung fehlgeschlagen');
        const message = error.message?.startsWith('Bitwarden:') ? error.message : 'Bitwarden-Verbindung fehlgeschlagen. Zugangsdaten und RAM-Speicher prüfen.';
        note(id, 'Bitwarden', message);
        return json(res, 502, { error: message });
      } finally { operation = null; void drainQueue(); }
    case 'POST /run':
      if (operation?.id === id || queue.has(id)) return json(res, 409, { error: 'Dieses Profil läuft oder wartet bereits.' });
      if (!ready(config)) return json(res, 400, { error: 'Speichere zuerst die Zugangsdaten und das KeePass-Masterpasswort.' });
      queue.set(id, { profile: config });
      json(res, 202, { accepted: true, message: operation ? 'Sicherung wurde eingereiht.' : 'Sicherung wurde gestartet.' });
      void drainQueue();
      return;
    case 'POST /test-warning':
      try {
        const result = await sendTestWarning(profileDirectory(id));
        const message = result.historySaved ?
          'Testwarnung an QuLog übergeben. Prüfe QuLog und die Zustellung über deine QNAP-Benachrichtigungsregel.' :
          'Testwarnung an QuLog übergeben. Der Eintrag konnte nicht in der lokalen Fehlerhistorie gespeichert werden.';
        return json(res, 200, { ...result, message });
      } catch (error) { return json(res, 503, { error: error.message }); }
    default:
      return json(res, 404, { error: 'Nicht gefunden.' });
  }
}

const server = http.createServer(async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  try {
    let url = new URL(req.url, 'http://localhost').pathname;
    while (url.startsWith(prefix + '/')) url = url.slice(prefix.length);
    url = url.replace(/\/+$/, '') || '/';
    if (url === '/health' && req.method === 'GET') return json(res, 200, { ok: true, version });
    const route = url.startsWith('/api/') ? url.slice(4) : url;
    // Some QTS versions poll via POST even with Task_Method set to GET.
    if (route === '/qts-tasks' && (req.method === 'GET' || req.method === 'POST')) {
      if (req.headers['sec-fetch-site'] === 'cross-site') return json(res, 403, { error: 'Anfrage abgewiesen.' });
      return json(res, 200, desktopTasks());
    }
    if ((url === '/' || url === prefix) && req.method === 'GET') return servePage(res);
    if (routes.has(route)) return await api(req, res, route);
    return json(res, 404, { error: 'Nicht gefunden.' });
  } catch {
    if (!res.headersSent && !res.destroyed) json(res, 400, { error: 'Anfrage konnte nicht verarbeitet werden.' });
    else res.end();
  }
});

function scheduleTick() {
  const now = new Date();
  const day = localDay(now);
  for (const profile of profiles) {
    const { id } = profile;
    if (!profile.enabled || !ready(profile)) continue;
    if (queue.get(id)?.day === day) continue;
    try {
      const file = scheduledFile(id);
      const state = readJson(file);
      if (!scheduledToday(profile, state, now)) continue;
      if (!state?.pending || state.day !== day) atomicJson(file, { day, pending: true });
      queue.set(id, { profile, day });
    } catch { note(id, 'Zeitplan', 'Der Zeitplanstatus konnte nicht verarbeitet werden.'); }
  }
  void drainQueue();
}

server.requestTimeout = 15000;
server.listen(port, host, () => {
  console.log('Bitwarden Backup läuft auf ' + host + ':' + server.address().port);
  setInterval(scheduleTick, 15000).unref();
  scheduleTick();
});
