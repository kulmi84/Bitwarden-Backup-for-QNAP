
'use strict';

const { execFile } = require('node:child_process');
const nodemailer = require('nodemailer');
const { translate } = require('./i18n');

function qulog(level, message) {
  if (process.platform !== 'linux') return;
  execFile('/sbin/log_tool', [
    '-t' + level, '-uSystem', '-p127.0.0.1', '-mlocalhost', '-a', '[Bitwarden Backup] ' + message
  ], { timeout: 5000 }, () => {});
}

async function mail(config, subject, body) {
  if (!config.smtpHost || !config.smtpFrom || !config.smtpTo ||
      (config.smtpUser && !config.secrets.smtpPassword)) {
    throw new Error('SMTP-Einstellungen sind unvollständig.');
  }
  const transport = nodemailer.createTransport({
    host: config.smtpHost, port: config.smtpPort,
    secure: config.smtpMode === 'tls', requireTLS: config.smtpMode === 'starttls',
    auth: config.smtpUser ? { user: config.smtpUser, pass: config.secrets.smtpPassword } : undefined,
    tls: { rejectUnauthorized: true, minVersion: 'TLSv1.2' },
    connectionTimeout: 10000, greetingTimeout: 10000, socketTimeout: 15000,
    disableFileAccess: true, disableUrlAccess: true
  });
  try {
    const language = config.notificationLanguage;
    await transport.sendMail({
      from: config.smtpFrom, to: config.smtpTo,
      subject: '[Bitwarden Backup] ' + config.name + ' · ' + translate(subject, language),
      text: translate(body, language)
    });
  } catch { throw new Error('SMTP-Versand fehlgeschlagen. Prüfe Zugangsdaten, TLS und Empfänger.'); }
  finally { transport.close(); }
}

module.exports = { mail, qulog };
