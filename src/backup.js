
'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const { archives, dueArchives, rotate } = require('./archives');
const { assertDistinctTarget, checkOwner, claimTarget, LATEST, targetPath } = require('./targets');
const { withVault, readVault } = require('./bitwarden');
const { createBackup, inspectBackup } = require('./kdbx');

const MAX_FILE = 256 * 1024 * 1024;

async function encryptedFile(file) {
  const stat = await fs.lstat(file);
  if (!stat.isFile() || stat.size > MAX_FILE) throw new Error('Ungültige KDBX-Datei.');
  return { stat, bytes: await fs.readFile(file) };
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
  const createdArchives = [];
  const pending = [stage];
  let published = false;
  try {
    await writeEncrypted(stage, backup.buffer);
    const { bytes } = await encryptedFile(stage);
    const counts = await inspectBackup(bytes, password, backup.expected);
    if (counts.entries !== backup.entries || counts.attachments !== backup.attachments) {
      throw new Error('Anzahl der Einträge oder Anhänge stimmt nicht.');
    }
    for (const name of dueArchives(await archives(dir), now)) {
      const archiveStage = stage + '.' + createdArchives.length;
      pending.push(archiveStage);
      await writeEncrypted(archiveStage, bytes);
      // Jede Stufe besitzt eigene Datei-Inhalte. Der Hardlink publiziert ohne Überschreiben.
      await fs.link(archiveStage, path.join(dir, name));
      createdArchives.push(name);
    }
    await syncDirectory(dir);
    await fs.rename(stage, path.join(dir, LATEST));
    published = true;
    const warnings = [...backup.warnings];
    try { await syncDirectory(dir); }
    catch { warnings.push('Das Dateisystem konnte die abschließende Verzeichnissynchronisierung nicht bestätigen.'); }
    return { file: LATEST, createdArchives, bytes: bytes.length, ...counts, warnings };
  } finally {
    if (!published) pending.push(...createdArchives.map(name => path.join(dir, name)));
    await Promise.allSettled(pending.map(file => fs.rm(file, { force: true })));
  }
}

async function runBackup(config, { connect = withVault, now = () => new Date(), profiles = [] } = {}) {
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
  assertDistinctTarget(config, profiles);
  checkOwner(dir, config);
  const backup = await connect(config, async vault => {
    const data = await readVault(vault);
    try { return await createBackup(data, password); }
    catch (error) {
      if (error.message?.startsWith('Bitwarden:')) throw error;
      throw new Error('KDBX-Konvertierung fehlgeschlagen. Es wurde keine aktuelle Sicherung übernommen.');
    }
  });
  await claimTarget(dir, config);
  let result;
  try { result = await publish(dir, backup, password, now()); }
  catch { throw new Error('KDBX-Integritätsprüfung oder atomare Übernahme fehlgeschlagen.'); }
  try { await rotate(dir, config); }
  catch { result.warnings.push('Aufbewahrung konnte nicht vollständig angewendet werden.'); }
  return result;
}

module.exports = { encryptedFile, publish, runBackup };
