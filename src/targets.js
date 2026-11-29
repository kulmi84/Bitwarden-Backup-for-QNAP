
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { assertSharePath } = require('./folders');
const { archives } = require('./archives');
const { qnapMode, profileSource } = require('./config');

const LATEST = 'Bitwarden_Latest.kdbx';
const OWNER = '.bitwarden-backup-profile.json';

function targetPath(folder, allowMissing = false) {
  return qnapMode ? assertSharePath(folder, '/share', '/etc/config/smb.conf', allowMissing) : folder;
}

function targetKey(folder) {
  let current = path.resolve(folder);
  const missing = [];
  for (;;) {
    try { fs.lstatSync(current); break; }
    catch (error) {
      const parent = path.dirname(current);
      if (error.code !== 'ENOENT' || current === parent) throw error;
      missing.unshift(path.basename(current));
      current = parent;
    }
  }
  const resolved = path.join(fs.realpathSync.native(current), ...missing);
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

function assertDistinctTarget(profile, profiles) {
  const key = targetKey(profile.targetDir);
  for (const other of profiles) {
    if (other.id === profile.id || !other.targetDir) continue;
    let otherKey;
    try { otherKey = targetKey(other.targetDir); }
    catch { otherKey = path.resolve(other.targetDir); }
    if (key === otherKey) throw new Error('Der Zielordner gehört bereits zu einem anderen Sicherungsprofil.');
  }
}

function checkOwner(dir, profile) {
  const file = path.join(dir, OWNER);
  try {
    const stat = fs.lstatSync(file);
    if (!stat.isFile() || stat.size > 4096) throw new Error();
    const owner = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (owner.id === profile.id && owner.source === profileSource(profile)) return true;
  } catch (error) {
    if (error.code === 'ENOENT') return false;
  }
  throw new Error('Zielordner ist für ein anderes Profil oder einen anderen Tresor reserviert.');
}

async function claimTarget(dir, profile) {
  if (checkOwner(dir, profile)) return;
  const index = await archives(dir);
  const hasBackups = fs.existsSync(path.join(dir, LATEST)) || Object.values(index).some(entries => entries.length);
  const legacy = profile.legacyTarget &&
    path.resolve(profile.legacyTarget) === path.resolve(profile.targetDir) && profile.legacySource === profileSource(profile);
  if (hasBackups && !legacy) throw new Error('Zielordner enthält bereits Bitwarden-Backups. Wähle einen eigenen Zielordner.');
  const marker = path.join(dir, OWNER);
  const temporary = marker + '.' + randomUUID() + '.partial';
  try {
    const handle = await fs.promises.open(temporary, 'wx', 0o600);
    try {
      await handle.writeFile(JSON.stringify({ id: profile.id, source: profileSource(profile) }));
      await handle.sync();
    } finally { await handle.close(); }
    await fs.promises.link(temporary, marker);
  } catch (error) {
    if (error.code === 'EEXIST' && checkOwner(dir, profile)) return;
    throw new Error('Zielordner konnte nicht für das Sicherungsprofil reserviert werden.');
  } finally {
    await fs.promises.rm(temporary, { force: true }).catch(() => {});
  }
}

module.exports = { assertDistinctTarget, checkOwner, claimTarget, LATEST, targetPath };
