
'use strict';

const { execFile } = require('node:child_process');
const { recordError } = require('./history');

const TEST_WARNING = 'Watchdog: TESTWARNUNG – manuell ausgelöster Benachrichtigungstest. Kein tatsächlicher Sicherungsfehler.';

function writeQuLog(level, message, execute = execFile) {
  return new Promise((resolve, reject) => {
    execute('/sbin/log_tool', [
      '-t' + level, '-uSystem', '-p127.0.0.1', '-mlocalhost', '-a', '[Bitwarden Backup] ' + message
    ], { timeout: 5000, windowsHide: true }, error => {
      if (error) reject(new Error('Meldung konnte nicht an QuLog übergeben werden. Prüfe den QNAP-Protokolldienst.'));
      else resolve();
    });
  });
}

function qulog(level, message) {
  if (process.platform !== 'linux') return;
  void writeQuLog(level, message).catch(() => {});
}

async function sendTestWarning(dir, { write = writeQuLog, record = recordError } = {}) {
  await write(1, TEST_WARNING);
  let historySaved = true;
  try { record(dir, { source: 'Testwarnung', error: TEST_WARNING }); }
  catch { historySaved = false; }
  return { qulogAccepted: true, historySaved };
}

module.exports = { TEST_WARNING, qulog, sendTestWarning, writeQuLog };
