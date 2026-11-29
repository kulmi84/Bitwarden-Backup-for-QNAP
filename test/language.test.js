
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { english } = require('../src/i18n');

test('Every marked web interface label has an English translation', () => {
  const html = fs.readFileSync(path.join(__dirname, '../public/index.html'), 'utf8');
  const labels = [...html.matchAll(/<span data-i18n>([^<]+)<\/span>|aria-label="([^"]+)" data-i18n-label/g)]
    .map(match => match[1] || match[2]);
  assert.ok(labels.length > 50);
  for (const label of labels) assert.ok(Object.hasOwn(english, label), 'Missing translation: ' + label);
  assert.equal(english['Sicherung läuft'], 'Backup in progress');
  assert.equal(english['Bitwarden: Tresor entsperren fehlgeschlagen.'], 'Bitwarden: Could not unlock the vault.');
  assert.equal(english['Testwarnung senden'], 'Send test warning');
  assert.ok(!html.includes('id="smtpHost"') && !html.includes('id="testMail"'));
});
