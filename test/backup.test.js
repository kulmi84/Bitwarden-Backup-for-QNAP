
'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { tmpdir } = require('node:os');
const { test } = require('node:test');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const { Kdbx, KdbxCredentials, ProtectedValue, ByteUtils } = require('kdbxweb');
const { withVault, readVault } = require('../src/bitwarden');
const { createBackup, inspectBackup } = require('../src/kdbx');
const { archives } = require('../src/archives');
const { LATEST, runBackup } = require('../src/backup');

const password = 'Kuenstliches-KeePass-Testpasswort';
const config = { server: 'https://vault.bitwarden.eu',
  dailyRetention: 2, weeklyRetention: 1, monthlyRetention: 1, yearlyRetention: 1,
  secrets: { clientId: 'user.test', clientSecret: 'artificial-secret', masterPassword: 'synthetic-master', kdbxPassword: password } };
const data = {
  folders: [{ id: 'nested', name: 'Privat/Unterordner' }],
  organizations: [{ id: 'org', name: 'Testorganisation' }],
  collections: [{ id: 'collection', organizationId: 'org', name: 'Sammlung' }],
  items: [
    { id: 'login', type: 1, name: 'Synthetischer Login', folderId: 'nested',
      login: { username: 'test-user', password: 'synthetic-entry-password', totp: 'JBSWY3DPEHPK3PXP',
        uris: [{ uri: 'https://example.invalid' }, { uri: 'https://example.test' }],
        fido2Credentials: [{ keyValue: 'synthetic-passkey' }] },
      notes: 'Testnotiz', fields: [{ name: 'Hidden', value: 'hidden-fixture', type: 1 }],
      creationDate: '2020-01-01T11:10:01.500Z', revisionDate: '2026-11-29T12:50:01.500Z',
      attachments: [{ id: 'file-one', fileName: 'test.bin', size: '3' }, { id: 'file-two', fileName: 'test.bin', size: '3' }] },
    { id: 'note', type: 2, name: 'Notiz', organizationId: 'org', collectionIds: ['collection'], notes: 'Inhalt' },
    { id: 'card', type: 3, name: 'Karte', card: { number: '0000000000000000' } },
    { id: 'identity', type: 4, name: 'Identität', identity: { firstName: 'Test' } },
    { id: 'archive', type: 2, name: 'Archivnotiz', archivedDate: '2026-11-28T00:00:00Z' }
  ],
  attachment: async (_, file) => Buffer.from(file.id === 'file-one' ? [0, 1, 255] : [2, 3, 4])
};

async function temporary(t) {
  const dir = await fs.mkdtemp(path.join(tmpdir(), 'bwb-test-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true, maxRetries: 4 }));
  return dir;
}

function adapter({ list, attachment } = {}) {
  return async (_, consume) => consume({
    list: list || (async (_label, [object, ...options]) => {
      if (object !== 'items') return data[object];
      if (options.includes('--trash')) return [];
      return data.items.filter(item => Boolean(item.archivedDate) === options.includes('--archived'));
    }),
    attachment: attachment || data.attachment
  });
}

test('KDBX 4 erhält Einträge, Hierarchie, Zeitstempel, Zusatzfelder und vollständige Anhänge', async () => {
  const snapshot = await createBackup(data, password);
  assert.deepEqual(await inspectBackup(snapshot.buffer, password, snapshot.expected), { entries: 5, attachments: 2 });
  await assert.rejects(inspectBackup(snapshot.buffer, 'falsches Passwort'));
  assert.ok(snapshot.warnings.some(message => message.includes('Passkeys vorhanden')));
  assert.ok(!snapshot.buffer.includes(Buffer.from('synthetic-entry-password')));
  const db = await Kdbx.load(ByteUtils.arrayToBuffer(snapshot.buffer), new KdbxCredentials(ProtectedValue.fromString(password)));
  const entries = [...db.getDefaultGroup().allEntries()];
  const login = entries.find(entry => entry.fields.get('Title') === 'Synthetischer Login');
  assert.equal(login.parentGroup.name, 'Unterordner');
  assert.equal(login.parentGroup.parentGroup.name, 'Privat');
  assert.equal(login.fields.get('Password').getText(), 'synthetic-entry-password');
  assert.equal(login.fields.get('URL 2').getText(), 'https://example.test');
  assert.equal(login.fields.get('TimeOtp-Secret-Base32').getText(), data.items[0].login.totp);
  assert.equal(login.fields.get('Feld 1 · Hidden').getText(), 'hidden-fixture');
  assert.equal(login.times.creationTime.toISOString(), '2020-01-01T11:10:01.000Z');
  assert.equal(login.times.lastModTime.toISOString(), '2026-11-29T12:50:01.000Z');
  assert.equal(JSON.parse(login.fields.get('Bitwarden JSON').getText()).login.fido2Credentials[0].keyValue, 'synthetic-passkey');
  assert.deepEqual(Buffer.from(login.binaries.get('test.bin (2)').value), Buffer.from([2, 3, 4]));
  assert.equal(entries.find(entry => entry.fields.get('Title') === 'Notiz').parentGroup.name, 'Sammlung');
  assert.ok(entries.some(entry => entry.fields.get('card.number')?.getText() === '0000000000000000'));
  assert.ok(entries.some(entry => entry.fields.get('identity.firstName')?.getText() === 'Test'));
});

test('Warnungen bleiben datensparsam und eine fehlgeschlagene Sicherung bewahrt Latest', async t => {
  const targetDir = await temporary(t);
  const settings = { ...config, targetDir };
  const now = () => new Date(2026, 11, 31, 3);
  const untouched = path.join(targetDir, 'Andere.kdbx');
  await fs.writeFile(untouched, 'unrelated');
  const legacy = path.join(targetDir, 'Bitwarden_2026-10-11_03-00-02.kdbx');
  await fs.writeFile(legacy, 'existing');
  const first = await runBackup(settings, { connect: adapter(), now });
  assert.equal(first.file, LATEST);
  assert.deepEqual(first.createdArchives, ['Taeglich', 'Woechentlich', 'Monatlich', 'Jaehrlich']
    .map(prefix => 'Bitwarden_' + prefix + '_2026-12-31_03-00.kdbx'));
  const latest = path.join(targetDir, LATEST);
  const initial = await fs.readFile(latest);
  for (const file of first.createdArchives) {
    assert.deepEqual(initial, await fs.readFile(path.join(targetDir, file)));
    assert.equal((await fs.stat(path.join(targetDir, file))).nlink, 1);
  }
  assert.ok(!first.warnings.join(' ').includes('synthetic-passkey'));
  await assert.rejects(runBackup(settings, { connect: adapter({
    attachment: async () => { throw new Error('Bitwarden: Anhang herunterladen fehlgeschlagen.'); }
  }), now }), /Anhang/);
  assert.deepEqual(await fs.readFile(latest), initial);
  const second = await runBackup(settings, { connect: adapter(), now });
  assert.deepEqual(second.createdArchives, []);
  assert.notDeepEqual(await fs.readFile(latest), initial);
  assert.deepEqual(initial, await fs.readFile(path.join(targetDir, first.createdArchives[0])));
  const newYear = await runBackup(settings, { connect: adapter(), now: () => new Date(2027, 0, 1, 3) });
  assert.deepEqual(newYear.createdArchives, ['Taeglich', 'Monatlich', 'Jaehrlich']
    .map(prefix => 'Bitwarden_' + prefix + '_2027-01-01_03-00.kdbx'));
  const monday = await runBackup(settings, { connect: adapter(), now: () => new Date(2027, 0, 4, 3) });
  assert.deepEqual(monday.createdArchives, ['Taeglich', 'Woechentlich']
    .map(prefix => 'Bitwarden_' + prefix + '_2027-01-04_03-00.kdbx'));
  const index = await archives(targetDir);
  assert.deepEqual(index.Taeglich.map(item => item.name).sort(), [newYear.createdArchives[0], monday.createdArchives[0]]);
  assert.deepEqual(index.Woechentlich.map(item => item.name), [monday.createdArchives[1]]);
  assert.deepEqual(index.Monatlich.map(item => item.name), [newYear.createdArchives[1]]);
  assert.deepEqual(index.Jaehrlich.map(item => item.name), [newYear.createdArchives[2]]);
  assert.deepEqual(index.legacy, [path.basename(legacy)]);
  assert.equal(await fs.readFile(legacy, 'utf8'), 'existing');
  assert.equal(await fs.readFile(untouched, 'utf8'), 'unrelated');
});

test('Fehler bei Veröffentlichung einer Archivstufe bewahrt Latest und rollt neue Stände zurück', async t => {
  const targetDir = await temporary(t);
  const settings = { ...config, targetDir };
  const latest = path.join(targetDir, LATEST);
  await runBackup(settings, { connect: adapter(), now: () => new Date(2026, 10, 29, 3) });
  const initial = await fs.readFile(latest);
  const index = await archives(targetDir);
  await fs.mkdir(path.join(targetDir, 'Bitwarden_Monatlich_2026-12-01_03-00.kdbx'));
  await assert.rejects(runBackup(settings, { connect: adapter(), now: () => new Date(2026, 11, 1, 3) }),
    /atomare Übernahme fehlgeschlagen/);
  assert.deepEqual(await fs.readFile(latest), initial);
  assert.deepEqual(await archives(targetDir), index);
  assert.ok(!(await fs.readdir(targetDir)).some(name => name.endsWith('.partial') || name.includes('.partial.')));
});

test('CLI übergibt Zugangsdaten nur in der Umgebung und sperrt auch nach Abruffehler', async t => {
  const root = await temporary(t);
  const ram = await fs.mkdtemp(path.join(root, 'ram-'));
  const commands = [];
  const execute = async (_binary, args, { env }) => {
    for (const secret of Object.values(config.secrets)) assert.ok(!args.includes(secret));
    const command = args[1];
    commands.push(command);
    if (command === 'login') {
      assert.equal(env.BW_CLIENTSECRET, config.secrets.clientSecret);
      assert.equal(env.BW_CLIENTID, config.secrets.clientId);
    }
    if (command === 'unlock') {
      assert.equal(env.BWB_VAULT_PASSWORD, config.secrets.masterPassword);
      return { stdout: 'fake-session-0000000000' };
    }
    if (command === 'sync' || command === 'list') assert.equal(env.BW_SESSION, 'fake-session-0000000000');
    if (command === 'list') throw new Error('sensitive-cli-output');
    return { stdout: '' };
  };
  await assert.rejects(withVault(config, readVault, { execute, makeRamDirectory: async () => ram }),
    { message: 'Bitwarden: Einträge fehlgeschlagen.' });
  assert.deepEqual(commands, ['config', 'login', 'unlock', 'sync', 'list', 'lock', 'logout']);
  await assert.rejects(fs.stat(ram), { code: 'ENOENT' });
});

test('CLI akzeptiert die gemeldete verschlüsselte Anhangsgröße und lehnt Verstümmelung ab', async t => {
  const root = await temporary(t);
  const execute = async (_binary, args) => {
    if (args[1] === 'unlock') return { stdout: 'fake-session-0000000000' };
    if (args[1] === 'get') await fs.writeFile(args.at(-1), Buffer.alloc(32, 0xaa));
    return { stdout: '' };
  };
  const options = { execute, makeRamDirectory: () => fs.mkdtemp(path.join(root, 'ram-')) };
  const item = { id: 'synthetic-item' };
  const file = { id: 'synthetic-attachment', size: '97' };
  const bytes = await withVault(config, vault => vault.attachment(item, file), options);
  assert.deepEqual(bytes, Buffer.alloc(32, 0xaa));
  await assert.rejects(withVault(config, vault => vault.attachment(item, { ...file, size: '129' }), options),
    /unvollständig/);
});

test('Org- und Archivabfragen lehnen widersprüchliche IDs ab', async () => {
  await assert.rejects(readVault({ list: async (label, args) => label === 'Einträge' ?
    [{ id: 'same', name: args.join(' ') }] : [] }), /widersprüchliche/);
});

test('Weboberfläche schützt API und persistierte Zugangsdaten', async t => {
  const dir = await temporary(t);
  const env = { ...process.env, BWB_DATA_DIR: dir, BWB_PORT: '0', BWB_QNAP_MODE: '0' };
  const tokenProcess = spawn(process.execPath, ['src/auth.js'], { env });
  const [code] = await once(tokenProcess, 'close');
  assert.equal(code, 0);
  const { token } = JSON.parse(await fs.readFile(path.join(dir, 'setup.json'), 'utf8'));
  const child = spawn(process.execPath, ['src/server.js'], { env });
  const closed = once(child, 'close');
  t.after(async () => { child.kill(); await closed; });
  const [output] = await once(child.stdout, 'data');
  const port = Number(output.toString().match(/:(\d+)/)[1]);
  const base = 'http://127.0.0.1:' + port + '/BitwardenBackup';
  const headers = { 'Content-Type': 'application/json', 'X-Bitwarden-Backup': '1' };
  const get = route => fetch(base + route, { headers });
  assert.equal((await get('/api/config')).status, 401);
  assert.equal((await fetch(base + '/api/session')).status, 403);
  assert.equal((await fetch(base + '/api/session', { headers: { ...headers, 'Sec-Fetch-Site': 'cross-site' } })).status, 403);
  const signup = await fetch(base + '/api/setup', {
    method: 'POST', headers, body: JSON.stringify({ token, password: 'synthetic-admin-password' })
  });
  assert.equal(signup.status, 200);
  const cookie = signup.headers.get('set-cookie');
  assert.match(cookie, /HttpOnly; SameSite=Strict/);
  headers.Cookie = cookie.split(';')[0];
  await assert.rejects(fs.stat(path.join(dir, 'setup.json')), { code: 'ENOENT' });
  const settings = await (await get('/config')).json();
  assert.equal(settings.server, 'https://vault.bitwarden.eu');
  assert.deepEqual([settings.dailyRetention, settings.weeklyRetention, settings.monthlyRetention, settings.yearlyRetention],
    [30, 12, 12, 5]);
  const unsafeUpdate = await fetch(base + '/api/config', {
    method: 'PUT', headers, body: JSON.stringify({ ...settings, yearlyRetention: 0, targetDir: dir,
      smtpHost: '', smtpFrom: '', smtpTo: '', smtpUser: '' })
  });
  assert.equal(unsafeUpdate.status, 400);
  const update = await fetch(base + '/api/config', {
    method: 'PUT', headers, body: JSON.stringify({ ...settings, ...config.secrets, targetDir: dir,
      smtpHost: '', smtpFrom: '', smtpTo: '', smtpUser: '' })
  });
  assert.equal(update.status, 200);
  const configured = await update.json();
  assert.equal(configured.hasSecret.clientSecret, true);
  assert.equal(configured.clientSecret, undefined);
  const saved = await fs.readFile(path.join(dir, 'config.json'), 'utf8');
  for (const secret of Object.values(config.secrets)) assert.ok(!saved.includes(secret));
  assert.match(saved, /"sealed"/);
  const generated = await createBackup(data, password);
  const latest = path.join(dir, LATEST);
  await fs.writeFile(latest, generated.buffer);
  await fs.writeFile(path.join(dir, 'Bitwarden_Woechentlich_2026-11-29_03-00.kdbx'), generated.buffer);
  const status = await (await get('/api/status')).json();
  assert.deepEqual(status.archiveCounts, { Taeglich: 0, Woechentlich: 1, Monatlich: 0, Jaehrlich: 0, legacy: 0 });
  const watchdog = spawn(process.execPath, ['src/watchdog.js'], { env });
  assert.equal((await once(watchdog, 'close'))[0], 0);
  let state = JSON.parse(await fs.readFile(path.join(dir, 'watchdog-state.json')));
  assert.deepEqual(state.verified, { entries: 5, attachments: 2 });
  await fs.utimes(latest, new Date(), new Date(Date.now() - 27 * 3600000));
  const stale = spawn(process.execPath, ['src/watchdog.js'], { env });
  assert.equal((await once(stale, 'close'))[0], 0);
  state = JSON.parse(await fs.readFile(path.join(dir, 'watchdog-state.json')));
  assert.match(state.warning, /26 Stunden/);
  await fetch(base + '/api/logout', { method: 'POST', headers, body: '{}' });
  assert.equal((await get('/api/status')).status, 401);
});

test('Ein vorhandenes Aufbewahrungslimit wird zu Tagesständen migriert', async t => {
  const env = { ...process.env, BWB_DATA_DIR: await temporary(t) };
  const child = spawn(process.execPath, ['-e', [
    "const assert = require('node:assert/strict')",
    "const { saveConfig, loadConfig } = require('./src/config')",
    "saveConfig({ retention: 17, secrets: { clientId: 'test-id' } })",
    "const config = loadConfig()",
    "assert.equal(config.dailyRetention, 17)",
    "assert.equal(config.weeklyRetention, 12)",
    "assert.equal(config.secrets.clientId, 'test-id')"
  ].join(';')], { env, stdio: 'inherit' });
  assert.equal((await once(child, 'close'))[0], 0);
});
