
'use strict';

const path = require('node:path');
const { atomicJson, dataDir, loadConfig, readJson } = require('./config');
const { encryptedFile, LATEST, targetPath } = require('./backup');
const { inspectBackup } = require('./kdbx');
const { mail, qulog } = require('./notifications');
const { recordError } = require('./history');

const MAX_AGE = 26 * 3600000;
const stateFile = path.join(dataDir, 'watchdog-state.json');

async function checkWatchdog(now = Date.now()) {
  const config = loadConfig();
  if (!config.secrets.kdbxPassword || !config.secrets.clientId) return;
  const previous = readJson(stateFile, {});
  const old = previous.targetDir === config.targetDir ? previous : {};
  const state = { targetDir: config.targetDir, passwordVersion: config.passwordVersion,
    checkedAt: now, firstSeen: old.firstSeen || config.configuredAt || now };
  let warning;
  try {
    const dir = targetPath(config.targetDir);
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
      qulog(1, 'Watchdog: ' + warning);
      recordError(dataDir, { source: 'Watchdog', error: warning });
      state.warnedAt = now;
    }
    state.mailedAt = old.mailedAt;
    if (config.smtpEnabled && (old.warning !== warning || !old.mailedAt || now - old.mailedAt >= 24 * 3600000)) {
      try {
        await mail(config, 'Watchdog-Warnung', warning);
        state.mailedAt = now;
      } catch (error) { recordError(dataDir, { source: 'SMTP', error: error.message }); }
    }
  } else if (old.warnedAt && state.verified) {
    qulog(0, 'Watchdog: Gültige aktuelle Sicherung gefunden.');
  }
  atomicJson(stateFile, state);
  return state;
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
