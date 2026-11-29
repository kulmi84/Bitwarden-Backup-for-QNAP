
'use strict';

const path = require('node:path');
const { atomicJson, loadConfig, profileDirectory, readJson } = require('./config');
const { encryptedFile } = require('./backup');
const { assertDistinctTarget, checkOwner, LATEST, targetPath } = require('./targets');
const { ready } = require('./schedule');
const { inspectBackup } = require('./kdbx');
const { mail, qulog } = require('./notifications');
const { recordError } = require('./history');

const MAX_AGE = 26 * 3600000;
const stateFile = id => path.join(profileDirectory(id), 'watchdog-state.json');

async function checkProfile(config, profiles, now) {
  const dirForProfile = profileDirectory(config.id);
  const previous = readJson(stateFile(config.id), {});
  const old = previous.targetDir === config.targetDir ? previous : {};
  const state = { targetDir: config.targetDir, passwordVersion: config.passwordVersion,
    checkedAt: now, firstSeen: old.firstSeen || config.configuredAt || now };
  let warning;
  try {
    assertDistinctTarget(config, profiles);
    const dir = targetPath(config.targetDir);
    checkOwner(dir, config);
    const { bytes, stat } = await encryptedFile(path.join(dir, LATEST));
    state.mtime = stat.mtimeMs;
    state.verified = await inspectBackup(bytes, config.secrets.kdbxPassword);
    if (now - stat.mtimeMs > MAX_AGE || stat.mtimeMs > now + 5 * 60000) {
      warning = 'Letzte gültige Sicherung ist älter als 26 Stunden oder hat einen unplausiblen Zeitstempel.';
    }
  } catch (error) {
    if (error.code !== 'ENOENT') warning = 'Aktuelle KDBX-Datei konnte nicht gelesen oder entschlüsselt werden.';
    else if (old.verified || old.warnedAt || now - state.firstSeen >= MAX_AGE) {
      warning = 'Aktuelle KDBX-Datei fehlt.';
    }
  }
  if (warning) {
    state.warning = warning;
    state.warnedAt = old.warnedAt;
    if (old.warning !== warning || !old.warnedAt || now - old.warnedAt >= 24 * 3600000) {
      qulog(1, 'Watchdog (' + config.name + '): ' + warning);
      recordError(dirForProfile, { source: 'Watchdog', error: warning });
      state.warnedAt = now;
    }
    state.mailedAt = old.mailedAt;
    if (config.smtpEnabled && (old.warning !== warning || !old.mailedAt || now - old.mailedAt >= 24 * 3600000)) {
      try {
        await mail(config, config.name + ' · Watchdog-Warnung', warning);
        state.mailedAt = now;
      } catch (error) { recordError(dirForProfile, { source: 'SMTP', error: error.message }); }
    }
  } else if (old.warnedAt && state.verified) {
    qulog(0, 'Watchdog (' + config.name + '): Gültige aktuelle Sicherung gefunden.');
  }
  atomicJson(stateFile(config.id), state);
}

async function checkWatchdog(now = Date.now()) {
  const { profiles } = loadConfig();
  let failed = false;
  for (const config of profiles) {
    if (!config.enabled || !ready(config)) continue;
    try { await checkProfile(config, profiles, now); }
    catch {
      failed = true;
      qulog(2, 'Watchdog (' + config.name + '): Prüfstatus konnte nicht verarbeitet werden.');
    }
  }
  if (failed) throw new Error('Mindestens ein Profil konnte nicht geprüft werden.');
}

if (require.main === module) {
  checkWatchdog().catch(() => {
    const message = 'Watchdog: Konfiguration oder Überwachungsstatus konnte nicht verarbeitet werden.';
    qulog(2, message);
    console.error(message);
    process.exitCode = 1;
  });
}

module.exports = { checkWatchdog, stateFile };
