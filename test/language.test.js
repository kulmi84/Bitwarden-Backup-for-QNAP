
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { test } = require('node:test');
const nodemailer = require('nodemailer');
const { english, translate } = require('../src/i18n');
const { mail } = require('../src/notifications');

test('Every marked web interface label has an English translation', () => {
  const html = fs.readFileSync(path.join(__dirname, '../public/index.html'), 'utf8');
  const labels = [...html.matchAll(/<span data-i18n>([^<]+)<\/span>|aria-label="([^"]+)" data-i18n-label/g)]
    .map(match => match[1] || match[2]);
  assert.ok(labels.length > 50);
  for (const label of labels) assert.ok(Object.hasOwn(english, label), 'Missing translation: ' + label);
  assert.equal(translate('Sicherung läuft', 'de'), 'Sicherung läuft');
  assert.equal(translate('Sicherung läuft', 'en'), 'Backup in progress');
  assert.equal(translate('Bitwarden: Tresor entsperren fehlgeschlagen.', 'en'), 'Bitwarden: Could not unlock the vault.');
  assert.equal(translate('Bitwarden_Woechentlich_2026-11-29_03-00.kdbx', 'en'), 'Bitwarden_Woechentlich_2026-11-29_03-00.kdbx');
});

test('SMTP notifications follow the profile language', async t => {
  const outgoing = [];
  t.mock.method(nodemailer, 'createTransport', () => ({
    async sendMail(message) { outgoing.push(message); },
    close() {}
  }));
  const config = { name: 'Sample profile', smtpHost: 'example.test', smtpFrom: 'from@example.test',
    smtpTo: 'to@example.test', secrets: {} };
  for (const notificationLanguage of ['de', 'en']) {
    await mail({ ...config, notificationLanguage }, 'Watchdog-Warnung', 'Aktuelle Sicherung fehlt.');
  }
  assert.deepEqual(outgoing.map(({ subject, text }) => [subject, text]), [
    ['[Bitwarden Backup] Sample profile · Watchdog-Warnung', 'Aktuelle Sicherung fehlt.'],
    ['[Bitwarden Backup] Sample profile · Watchdog warning', 'The latest backup is missing.']
  ]);
});
