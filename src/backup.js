
'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const { assertSharePath } = require('./folders');
const { qnapMode } = require('./config');
const { withVault, readVault } = require('./bitwarden');
const { createBackup, inspectBackup } = require('./kdbx');

const LATEST = 'Bitwarden_Latest.kdbx';
const ARCHIVE = /^Bitwarden_\d{4}-\d{2}-\d{2}_\d{2}-\d{2}(?:-\d{2})?\.kdbx$/;
const MAX_FILE = 256 * 1024 * 1024;

function targetPath(folder, allowMissing = false) {
  return qnapMode ? assertSharePath(folder, '/share', '/etc/config/smb.conf', allowMissing) : folder;
}

function dateStamp(now) {
  const pad = number => String(number).padStart(2, '0');
  return [now.getFullYear(), pad(now.getMonth() + 1), pad(now.getDate())].join('-') + '_' +
    [pad(now.getHours()), pad(now.getMinutes())].join('-');
}

async function encryptedFile(file) {
  const stat = await fs.lstat(file);
  if (!stat.isFile() || stat.size > MAX_FILE) throw new Error('Ungültige KDBX-Datei.');
  return { stat, bytes: await fs.readFile(file) };
}

async function archives(dir) {
  return (await fs.readdir(dir, { withFileTypes: true })).filter(item => item.isFile() && ARCHIVE.test(item.name))
    .map(item => item.name);
}

async function writeEncrypted(file, bytes) {
  const handle = await fs.open(file, 'wx', 0o600);
  try { await handle.writeFile(bytes); await handle.sync(); }
  finally { await handle.close(); }
}

async function syncDirectory(dir) {
  if (process.platform === 'win32') return;
  const handle = await fs.open(dir, 'r');
  try { await handle.sync(); }
  finally { await handle.close(); }
}

async function publish(dir, backup, password, now) {
  const id = crypto.randomUUID();
  const stage = path.join(dir, '.bitwarden-' + id + '.partial');
  const latestStage = stage + '.latest';
  let archive;
  let published = false;
  try {
    await writeEncrypted(stage, backup.buffer);
    const { bytes } = await encryptedFile(stage);
    const counts = await inspectBackup(bytes, password, backup.expected);
    if (counts.entries !== backup.entries || counts.attachments !== backup.attachments) {
      throw new Error('Anzahl der Einträge oder Anhänge stimmt nicht.');
    }
    await writeEncrypted(latestStage, bytes);
    const latestBytes = (await encryptedFile(latestStage)).bytes;
    if (!latestBytes.equals(bytes)) throw new Error('Aktuelle Sicherung weicht von der geprüften Datei ab.');
    const stamp = dateStamp(now);
    for (let number = 1; number <= 99; number++) {
      const suffix = number === 1 ? '' : '-' + String(number).padStart(2, '0');
      const candidate = 'Bitwarden_' + stamp + suffix + '.kdbx';
      try {
        await fs.link(stage, path.join(dir, candidate));
        archive = candidate;
        break;
      } catch (error) { if (error.code !== 'EEXIST') throw error; }
    }
    if (!archive) throw new Error('Sicherungsdateiname konnte nicht reserviert werden.');
    await syncDirectory(dir);
    await fs.rename(latestStage, path.join(dir, LATEST));
    published = true;
    const warnings = [...backup.warnings];
    try { await syncDirectory(dir); }
    catch { warnings.push('Das Dateisystem konnte die abschließende Verzeichnissynchronisierung nicht bestätigen.'); }
    return { file: archive, bytes: bytes.length, ...counts, warnings };
  } finally {
    await Promise.allSettled([fs.rm(stage, { force: true }), fs.rm(latestStage, { force: true })]);
    if (archive && !published) await fs.rm(path.join(dir, archive), { force: true });
  }
}

async function rotate(dir, retention, keep) {
  const snapshots = await Promise.all((await archives(dir)).map(async name => ({
    name, age: (await fs.lstat(path.join(dir, name))).mtimeMs
  })));
  snapshots.sort((a, b) => b.age - a.age || b.name.localeCompare(a.name));
  const old = snapshots.filter(snapshot => snapshot.name !== keep).slice(retention - 1);
  for (const { name } of old) await fs.unlink(path.join(dir, name));
}

async function runBackup(config, { connect = withVault, now = () => new Date() } = {}) {
  const password = config.secrets.kdbxPassword;
  if (!password) throw new Error('Separates KeePass-Masterpasswort fehlt.');
  if (!config.secrets.clientId || !config.secrets.clientSecret || !config.secrets.masterPassword) {
    throw new Error('Bitwarden-Zugangsdaten fehlen.');
  }
  let dir;
  try {
    await fs.mkdir(targetPath(config.targetDir, true), { recursive: true, mode: 0o700 });
    dir = await fs.realpath(targetPath(config.targetDir));
  } catch { throw new Error('Zielordner kann nicht bereitgestellt werden.'); }
  const backup = await connect(config, async vault => {
    const data = await readVault(vault);
    try { return await createBackup(data, password); }
    catch (error) {
      if (error.message?.startsWith('Bitwarden:')) throw error;
      throw new Error('KDBX-Konvertierung fehlgeschlagen. Es wurde keine aktuelle Sicherung übernommen.');
    }
  });
  let result;
  try { result = await publish(dir, backup, password, now()); }
  catch { throw new Error('KDBX-Integritätsprüfung oder atomare Übernahme fehlgeschlagen.'); }
  try { await rotate(dir, config.retention, result.file); }
  catch { result.warnings.push('Aufbewahrung konnte nicht vollständig angewendet werden.'); }
  return result;
}

module.exports = { archives, encryptedFile, LATEST, publish, runBackup, targetPath };
