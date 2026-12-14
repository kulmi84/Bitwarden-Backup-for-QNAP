
'use strict';

const fs = require('node:fs/promises');
const { constants } = require('node:fs');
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

async function applyFilePermissions(handle, directory, stat) {
  if (!directory) return;
  const mode = 0o600 | (directory.mode & 0o066);
  if (stat.gid !== directory.gid) await handle.chown(-1, directory.gid);
  if ((stat.mode & 0o777) !== mode) await handle.chmod(mode);
}

async function writeEncrypted(file, bytes, directory) {
  // Request inherited ACL entries, then restrict the staging file before writing.
  const handle = await fs.open(file, 'wx', directory ? 0o666 : 0o600);
  try {
    if (directory) await handle.chmod(0o600);
    await handle.writeFile(bytes);
    await handle.sync();
  }
  finally { await handle.close(); }
}

const openBackup = file => fs.open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);

async function setPublishedPermissions(file, directory) {
  if (!directory) return;
  const handle = await openBackup(file);
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.uid !== process.getuid() || stat.nlink !== 1) {
      throw new Error('Ungültige temporäre KDBX-Datei.');
    }
    await applyFilePermissions(handle, directory, stat);
    await handle.sync();
  } finally { await handle.close(); }
}

async function repairArchivePermissions(dir, directory) {
  if (!directory) return true;
  const { legacy, ...index } = await archives(dir);
  let complete = true;
  for (const name of [...legacy, ...Object.values(index).flat().map(entry => entry.name)]) {
    const file = path.join(dir, name);
    try {
      const handle = await openBackup(file);
      try {
        const stat = await handle.stat();
        if (!stat.isFile() || stat.uid !== process.getuid() || stat.nlink !== 1) continue;
        const magic = Buffer.alloc(8);
        const { bytesRead } = await handle.read(magic, 0, magic.length, 0);
        if (bytesRead === magic.length && magic.toString('hex') === '03d9a29a67fb4bb5') {
          await applyFilePermissions(handle, directory, stat);
        }
      } finally { await handle.close(); }
    } catch (error) {
      if (error.code !== 'ENOENT') complete = false;
    }
  }
  return complete;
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
    const directory = process.platform === 'linux' ? await fs.stat(dir) : null;
    await writeEncrypted(stage, backup.buffer, directory);
    const { bytes } = await encryptedFile(stage);
    const counts = await inspectBackup(bytes, password, backup.expected);
    if (counts.entries !== backup.entries || counts.attachments !== backup.attachments) {
      throw new Error('Anzahl der Einträge oder Anhänge stimmt nicht.');
    }
    for (const name of dueArchives(await archives(dir), now)) {
      const archiveStage = stage + '.' + createdArchives.length;
      pending.push(archiveStage);
      await writeEncrypted(archiveStage, bytes, directory);
      await setPublishedPermissions(archiveStage, directory);
      // Jede Stufe besitzt eigene Datei-Inhalte. Der Hardlink publiziert ohne Überschreiben.
      await fs.link(archiveStage, path.join(dir, name));
      createdArchives.push(name);
    }
    await setPublishedPermissions(stage, directory);
    await syncDirectory(dir);
    await fs.rename(stage, path.join(dir, LATEST));
    published = true;
    const warnings = [...backup.warnings];
    try {
      if (!await repairArchivePermissions(dir, directory)) {
        warnings.push('Dateirechte älterer Sicherungen konnten nicht vollständig angeglichen werden.');
      }
    }
    catch { warnings.push('Dateirechte älterer Sicherungen konnten nicht vollständig angeglichen werden.'); }
    try { await syncDirectory(dir); }
    catch { warnings.push('Das Dateisystem konnte die abschließende Verzeichnissynchronisierung nicht bestätigen.'); }
    return { file: LATEST, createdArchives, bytes: bytes.length, ...counts, warnings };
  } finally {
    if (!published) pending.push(...createdArchives.map(name => path.join(dir, name)));
    await Promise.allSettled(pending.map(file => fs.rm(file, { force: true })));
  }
}

async function runBackup(config, { connect = withVault, now = () => new Date(), profiles = [], reportTask = () => {} } = {}) {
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
    try {
      return await createBackup(data, password, (done, total) => {
        if (done === total) reportTask('Sicherung wird verschlüsselt');
        else reportTask('Anhänge werden gesichert', Math.floor(done * 100 / total));
      });
    }
    catch (error) {
      if (error.message?.startsWith('Bitwarden:')) throw error;
      throw new Error('KDBX-Konvertierung fehlgeschlagen. Es wurde keine aktuelle Sicherung übernommen.');
    }
  });
  reportTask('Sicherung wird geprüft und gespeichert');
  await claimTarget(dir, config);
  let result;
  try { result = await publish(dir, backup, password, now()); }
  catch { throw new Error('KDBX-Integritätsprüfung oder atomare Übernahme fehlgeschlagen.'); }
  try { await rotate(dir, config); }
  catch { result.warnings.push('Aufbewahrung konnte nicht vollständig angewendet werden.'); }
  return result;
}

module.exports = { encryptedFile, publish, runBackup };
