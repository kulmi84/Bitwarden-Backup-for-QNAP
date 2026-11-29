
'use strict';

const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { randomBytes } = require('node:crypto');
const auth = require('./auth');
const { dataDir, loadConfig, saveConfig, qnapMode, secretNames, readJson, atomicJson } = require('./config');
const { archiveIndex, archives, periods, validRetention } = require('./archives');
const { LATEST, runBackup, targetPath } = require('./backup');
const { withVault } = require('./bitwarden');
const { listFolders } = require('./folders');
const { loadHistory, recordError } = require('./history');
const { loadRuns, recordRun, recentRuns } = require('./runs');
const { mail, qulog } = require('./notifications');
const { stateFile } = require('./watchdog');
const { version } = require('../package.json');

const host = '127.0.0.1';
const port = Number(process.env.BWB_PORT || 19885);
const prefix = '/BitwardenBackup';
const publicDir = path.join(__dirname, '../public');
const html = fs.readFileSync(path.join(publicDir, 'index.html'), 'utf8');
const css = fs.readFileSync(path.join(publicDir, 'styles.css'), 'utf8');
const script = fs.readFileSync(path.join(publicDir, 'app.js'), 'utf8');
const scheduledFile = path.join(dataDir, 'scheduled.json');
const verifiedFile = path.join(dataDir, 'verified.json');

let config = loadConfig();
let operation = null;
let connection = 'Nicht geprüft';
let runs = [];
try { runs = loadRuns(dataDir); } catch { console.error('Sicherungsverlauf konnte nicht gelesen werden.'); }
let verified = null;
try { verified = readJson(verifiedFile); } catch { console.error('Prüfstatus konnte nicht gelesen werden.'); }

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

function publicConfig() {
  const { secrets, configuredAt, passwordVersion, ...settings } = config;
  return { ...settings, hasSecret: Object.fromEntries(secretNames.map(key => [key, Boolean(secrets[key])])) };
}

function validatedSettings(input) {
  const next = { ...config, secrets: { ...config.secrets } };
  for (const key of ['server', 'targetDir', 'schedule', 'smtpMode', 'smtpHost', 'smtpFrom', 'smtpTo', 'smtpUser']) {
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
  if (!path.isAbsolute(next.targetDir) || /^\\\\/.test(next.targetDir)) throw new Error('Absoluter lokaler Zielpfad erforderlich.');
  next.targetDir = path.resolve(next.targetDir);
  try { targetPath(next.targetDir, true); }
  catch { throw new Error('Zielordner muss in einer verfügbaren QNAP-Freigabe liegen.'); }
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(next.schedule)) throw new Error('Ungültige Sicherungszeit.');
  if (!['starttls', 'tls'].includes(next.smtpMode)) throw new Error('Wähle STARTTLS oder direktes TLS.');
  for (const { setting } of periods) {
    if (!validRetention(input[setting])) throw new Error('Je Archivstufe sind 1 bis 3650 Stände zulässig.');
    next[setting] = input[setting];
  }
  if (!Number.isInteger(input.smtpPort) || input.smtpPort < 1 || input.smtpPort > 65535) throw new Error('Ungültiger SMTP-Port.');
  next.smtpPort = input.smtpPort;
  for (const key of ['enabled', 'smtpEnabled', 'notifySuccess']) next[key] = input[key] === true;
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
  if (next.smtpHost && !/^[a-z0-9][a-z0-9.-]*$/i.test(next.smtpHost)) throw new Error('Ungültiger SMTP-Hostname.');
  for (const key of ['smtpFrom', 'smtpTo']) {
    if (next[key] && !/^[^\s@,<>:;]+@[a-z0-9.-]+$/i.test(next[key])) throw new Error('Pro SMTP-Adressfeld ist eine E-Mail-Adresse zulässig.');
  }
  if (next.smtpEnabled && (!next.smtpHost || !next.smtpFrom || !next.smtpTo ||
      (next.smtpUser && !next.secrets.smtpPassword))) throw new Error('SMTP-Einstellungen sind unvollständig.');
  if (next.targetDir !== config.targetDir || !next.configuredAt) next.configuredAt = Date.now();
  return next;
}

function configuredForBackup(current = config) {
  return ['clientId', 'clientSecret', 'masterPassword', 'kdbxPassword'].every(key => Boolean(current.secrets[key]));
}

function nextRun(now = new Date()) {
  if (!config.enabled || !configuredForBackup()) return null;
  const [hour, minute] = config.schedule.split(':').map(Number);
  for (let day = 0; day < 3; day++) {
    const next = new Date(now.getFullYear(), now.getMonth(), now.getDate() + day, hour, minute);
    if (next > now && next.getHours() === hour) return next.toISOString();
  }
  return null;
}

async function status() {
  let latest = null;
  let index = archiveIndex();
  let storage = 'Zielordner verfügbar';
  try {
    const dir = targetPath(config.targetDir);
    index = await archives(dir);
    const stat = await fs.promises.lstat(path.join(dir, LATEST));
    if (!stat.isFile()) throw new Error();
    const watch = readJson(stateFile, {});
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
  for (let index = runs.length - 1; index >= 0; index--) {
    if (runs[index].complete) { warnings = runs[index].results[0].warnings; break; }
  }
  let errors = [];
  try { errors = loadHistory(dataDir); } catch { /* Die übrige Statusanzeige bleibt verfügbar. */ }
  const archiveCounts = Object.fromEntries(Object.entries(index).map(([key, entries]) => [key, entries.length]));
  const count = Object.values(archiveCounts).reduce((total, current) => total + current, 0);
  return { operation, connection, latest, count, archiveCounts, storage, warnings, errors,
    next: nextRun(), runs: recentRuns(runs), ready: configuredForBackup(), version };
}

function note(source, error) {
  try { recordError(dataDir, { source, error }); }
  catch { console.error('Ein Eintrag konnte nicht in der Fehlerhistorie gespeichert werden.'); }
}

async function executeBackup(current, trigger) {
  operation = 'Sicherung läuft';
  const startedAt = new Date().toISOString();
  let item = { name: 'Bitwarden-Tresor', ok: false };
  try {
    const result = await runBackup(current);
    item = { ...item, ...result, ok: true };
    connection = 'Verbunden';
    try {
      const stat = await fs.promises.stat(path.join(current.targetDir, LATEST));
      verified = { targetDir: current.targetDir, passwordVersion: current.passwordVersion, mtime: stat.mtimeMs, bytes: stat.size,
        entries: result.entries, attachments: result.attachments };
      atomicJson(verifiedFile, verified);
    } catch { verified = null; }
    qulog(0, 'Sicherung erstellt und geöffnet.');
  } catch (error) {
    item.error = /^(Bitwarden: |Bitwarden-Zugangsdaten|Separates KeePass|Zielordner|KDBX-)/.test(error.message) ?
      error.message : 'Sicherung fehlgeschlagen.';
    if (item.error.startsWith('Bitwarden')) connection = 'Verbindung oder Abruf fehlgeschlagen';
    note('Sicherung', item.error);
    qulog(2, 'Sicherung fehlgeschlagen.');
  }
  try {
    recordRun(dataDir, { startedAt, finishedAt: new Date().toISOString(), results: [item] }, trigger);
    runs = loadRuns(dataDir);
  } catch { note('Sicherung', 'Sicherungsverlauf konnte nicht gespeichert werden.'); }
  operation = null;
  if (current.smtpEnabled && (!item.ok || current.notifySuccess)) {
    try {
      await mail(current, item.ok ? 'Sicherung erfolgreich' : 'Sicherung fehlgeschlagen',
        item.ok ? 'Die aktuelle KDBX wurde erzeugt und geprüft.' : 'Die Sicherung ist fehlgeschlagen. Details stehen in der App.');
    } catch (error) { note('SMTP', error.message); }
  }
}

function servePage(res) {
  const nonce = randomBytes(18).toString('base64');
  res.setHeader('Content-Security-Policy', "default-src 'none'; script-src 'nonce-" + nonce +
    "'; style-src 'nonce-" + nonce + "'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'self'; base-uri 'none'; form-action 'self'");
  res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
  res.end(html.replace('<!-- styles -->', () => '<style nonce="' + nonce + '">' + css + '</style>')
    .replace('<!-- script -->', () => '<script nonce="' + nonce + '">' + script + '</script>'));
}

const routes = new Set(['/session', '/setup', '/login', '/logout', '/config', '/status', '/folders', '/run', '/test-connection', '/test-mail']);

async function api(req, res, route) {
  if (req.headers['x-bitwarden-backup'] !== '1' || req.headers['sec-fetch-site'] === 'cross-site') {
    return json(res, 403, { error: 'Anfrage abgewiesen.' });
  }
  const endpoint = req.method + ' ' + route;
  if (req.method !== 'GET' && qnapMode && !/^https:\/\//.test(req.headers.origin || '')) {
    return json(res, 403, { error: 'Öffne die App über eine HTTPS-Verbindung zu QTS.' });
  }
  if (endpoint === 'GET /session') return json(res, 200, { configured: auth.configured(), signedIn: auth.signedIn(req) });
  if (endpoint === 'POST /setup' || endpoint === 'POST /login') {
    const code = auth.authorize(req, res, await readBody(req), route === '/setup');
    return json(res, code, code === 200 ? { signedIn: true } :
      { error: code === 429 ? 'Zu viele Anmeldeversuche. Bitte kurz warten.' : 'Passwort oder Einrichtungscode ungültig.' });
  }
  if (!auth.signedIn(req)) return json(res, 401, { error: 'Bitte anmelden.' });
  switch (endpoint) {
    case 'POST /logout':
      auth.logout(req, res);
      return json(res, 200, { signedIn: false });
    case 'GET /config':
      return json(res, 200, publicConfig());
    case 'GET /status':
      return json(res, 200, await status());
    case 'PUT /config': {
      const input = await readBody(req);
      if (operation) return json(res, 409, { error: 'Ein Vorgang läuft bereits.' });
      let next;
      try { next = validatedSettings(input); }
      catch (error) { return json(res, 400, { error: error.message }); }
      saveConfig(next);
      config = next;
      connection = 'Nicht geprüft';
      return json(res, 200, publicConfig());
    }
    case 'POST /folders': {
      const { path: folder } = await readBody(req);
      try { return json(res, 200, listFolders(typeof folder === 'string' ? folder : '/share')); }
      catch { return json(res, 400, { error: 'Freigabe oder Ordner nicht verfügbar.' }); }
    }
    case 'POST /test-connection':
      if (operation) return json(res, 409, { error: 'Ein Vorgang läuft bereits.' });
      operation = 'Verbindung wird geprüft';
      try {
        await withVault(config, async () => {});
        connection = 'Verbunden';
        return json(res, 200, { message: 'Anmeldung, Entsperren und Synchronisierung erfolgreich.' });
      } catch (error) {
        connection = 'Verbindung fehlgeschlagen';
        const message = error.message?.startsWith('Bitwarden:') ? error.message : 'Bitwarden-Verbindung fehlgeschlagen. Zugangsdaten und RAM-Speicher prüfen.';
        note('Bitwarden', message);
        return json(res, 502, { error: message });
      } finally { operation = null; }
    case 'POST /run':
      if (operation) return json(res, 409, { error: 'Ein Vorgang läuft bereits.' });
      if (!configuredForBackup()) return json(res, 400, { error: 'Speichere zuerst die Zugangsdaten und das KeePass-Masterpasswort.' });
      json(res, 202, { accepted: true });
      void executeBackup(config, 'manual');
      return;
    case 'POST /test-mail':
      try {
        await mail(config, 'Test-E-Mail', 'Dies ist eine Test-E-Mail des QNAP-Sicherungsdienstes.');
        return json(res, 200, { message: 'Test-E-Mail wurde dem SMTP-Server übergeben.' });
      } catch (error) { return json(res, 502, { error: error.message }); }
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
    if ((url === '/' || url === prefix) && req.method === 'GET') return servePage(res);
    const route = url.startsWith('/api/') ? url.slice(4) : url;
    if (routes.has(route)) return await api(req, res, route);
    return json(res, 404, { error: 'Nicht gefunden.' });
  } catch {
    if (!res.headersSent && !res.destroyed) json(res, 400, { error: 'Anfrage konnte nicht verarbeitet werden.' });
    else res.end();
  }
});

function scheduleTick() {
  if (operation || !config.enabled || !configuredForBackup()) return;
  const now = new Date();
  const pad = value => String(value).padStart(2, '0');
  if (pad(now.getHours()) + ':' + pad(now.getMinutes()) !== config.schedule) return;
  const day = [now.getFullYear(), pad(now.getMonth() + 1), pad(now.getDate())].join('-');
  try {
    if (readJson(scheduledFile)?.day === day) return;
    atomicJson(scheduledFile, { day });
    void executeBackup(config, 'schedule');
  } catch { note('Zeitplan', 'Der Zeitplanstatus konnte nicht gespeichert werden.'); }
}

server.requestTimeout = 15000;
server.listen(port, host, () => {
  console.log('Bitwarden Backup läuft auf ' + host + ':' + server.address().port);
  setInterval(scheduleTick, 15000).unref();
  scheduleTick();
});
