
'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const http = require('node:http');
const { createCipheriv, randomBytes, randomUUID, X509Certificate } = require('node:crypto');
const { rootCertificates } = require('node:tls');
const { tmpdir } = require('node:os');
const { test } = require('node:test');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const { Kdbx, KdbxCredentials, ProtectedValue, ByteUtils } = require('kdbxweb');
const { withVault, readVault } = require('../src/bitwarden');
const { createBackup, inspectBackup } = require('../src/kdbx');
const { archives } = require('../src/archives');
const { runBackup } = require('../src/backup');
const { claimTarget, LATEST } = require('../src/targets');
const { profileSource } = require('../src/config');
const { localDay } = require('../src/schedule');

const password = 'Kuenstliches-KeePass-Testpasswort';
const testDeviceId = 'e663270f-fec6-4117-abfe-800cf3ab2e26';
const deviceId = () => testDeviceId;
const config = { id: 'default', server: 'https://vault.bitwarden.eu',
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
  const progress = [];
  const snapshot = await createBackup(data, password, (done, total) => progress.push([done, total]));
  assert.deepEqual(progress, [[0, 2], [1, 2], [2, 2]]);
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
  const linux = process.platform === 'linux';
  if (linux) await fs.chmod(targetDir, 0o770);
  const settings = { ...config, targetDir, legacyTarget: targetDir, legacySource: profileSource(config) };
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
  if (linux) {
    const { gid } = await fs.stat(targetDir);
    for (const name of [LATEST, ...first.createdArchives]) {
      const stat = await fs.stat(path.join(targetDir, name));
      assert.equal(stat.mode & 0o777, 0o660);
      assert.equal(stat.gid, gid);
    }
    // Simulate an archive written by the previous package.
    await fs.chmod(path.join(targetDir, first.createdArchives[0]), 0o600);
    await fs.chmod(legacy, 0o600);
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
  if (linux) {
    assert.equal((await fs.stat(path.join(targetDir, first.createdArchives[0]))).mode & 0o777, 0o660);
    assert.equal((await fs.stat(legacy)).mode & 0o777, 0o600);
  }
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

test('Ein anderer Tresor oder ein anderes Profil kann belegte Zielordner nicht übernehmen', async t => {
  const targetDir = await temporary(t);
  await claimTarget(targetDir, config);
  const local = { ...config, id: randomUUID(), server: 'https://vault.example.test', targetDir };
  await assert.rejects(runBackup(local, { connect: adapter(), profiles: [{ ...config, targetDir }] }),
    /gehört bereits/);
  await assert.rejects(runBackup(local, { connect: adapter() }), /reserviert/);
  await assert.rejects(runBackup({ ...local, id: config.id }, { connect: adapter() }), /reserviert/);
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
    assert.equal(env.NODE_EXTRA_CA_CERTS, undefined);
    for (const secret of Object.values(config.secrets)) assert.ok(!args.includes(secret));
    const command = args[1];
    commands.push(command);
    if (command === 'config') {
      const seed = JSON.parse(await fs.readFile(path.join(ram, 'data.json'), 'utf8'));
      assert.deepEqual(seed, { global_applicationId_appId: testDeviceId });
    }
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
  await assert.rejects(withVault(config, readVault, { execute, deviceId, makeRamDirectory: async () => ram }),
    { message: 'Bitwarden: Einträge fehlgeschlagen.' });
  assert.deepEqual(commands, ['config', 'login', 'unlock', 'sync', 'list', 'lock', 'logout']);
  await assert.rejects(fs.stat(ram), { code: 'ENOENT' });
});

test('CLI lädt nur die CA des ausgewählten Profils aus dem RAM-Verzeichnis', async t => {
  const root = await temporary(t);
  const ram = await fs.mkdtemp(path.join(root, 'ram-'));
  const caCertificate = rootCertificates[0];
  const execute = async (_binary, args, { env }) => {
    assert.equal(env.NODE_EXTRA_CA_CERTS, path.join(ram, 'ca.pem'));
    assert.equal(await fs.readFile(env.NODE_EXTRA_CA_CERTS, 'utf8'), caCertificate);
    if (args[1] === 'login') {
      throw Object.assign(new Error('internal CLI output'), { stderr: 'unable to verify the first certificate' });
    }
    return { stdout: '' };
  };
  await assert.rejects(withVault({ ...config, caCertificate }, readVault, {
    execute, deviceId, makeRamDirectory: async () => ram
  }), { message: 'Bitwarden: HTTPS-Zertifikat nicht vertrauenswürdig. Hinterlege das CA-Zertifikat im Sicherungsprofil.' });
  await assert.rejects(fs.stat(ram), { code: 'ENOENT' });
});

test('CLI akzeptiert die gemeldete verschlüsselte Anhangsgröße und lehnt Verstümmelung ab', async t => {
  const root = await temporary(t);
  const execute = async (_binary, args) => {
    if (args[1] === 'unlock') return { stdout: 'fake-session-0000000000' };
    if (args[1] === 'get') await fs.writeFile(args.at(-1), Buffer.alloc(32, 0xaa));
    return { stdout: '' };
  };
  const options = { execute, deviceId, makeRamDirectory: () => fs.mkdtemp(path.join(root, 'ram-')) };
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

async function startServer(t, env, preload) {
  const child = spawn(process.execPath, preload ? ['--require', preload, 'src/server.js'] : ['src/server.js'], { env });
  const closed = once(child, 'close');
  const stop = async () => { child.kill(); await closed; };
  t.after(stop);
  let stderr = '';
  child.stderr.on('data', chunk => { stderr += chunk; });
  const [output] = await Promise.race([
    once(child.stdout, 'data'),
    closed.then(([code]) => { throw new Error('Testserver beendet (' + code + '): ' + stderr); })
  ]);
  const port = Number(output.toString().match(/:(\d+)/)[1]);
  return { base: 'http://127.0.0.1:' + port + '/BitwardenBackup', stop };
}

test('Weboberfläche schützt API, trennt Profile und startet gleichzeitig fällige Sicherungen nacheinander', async t => {
  const dir = await temporary(t);
  const env = { ...process.env, BWB_DATA_DIR: dir, BWB_PORT: '0', BWB_QNAP_MODE: '0' };
  const app = await startServer(t, env);
  const { base } = app;
  const headers = { 'Content-Type': 'application/json', 'X-Bitwarden-Backup': '1' };
  const get = route => fetch(base + route, { headers });
  assert.equal((await fetch(base + '/api/config')).status, 403);
  assert.equal((await fetch(base + '/api/config', { headers: { ...headers, 'Sec-Fetch-Site': 'cross-site' } })).status, 403);
  const mismatchedHost = await new Promise((resolve, reject) => {
    http.get(base + '/api/config', { headers: { ...headers, Host: 'external.example.test' } }, response => {
      response.resume();
      resolve(response.statusCode);
    }).on('error', reject);
  });
  assert.equal(mismatchedHost, 403);
  const settings = await (await get('/config')).json();
  assert.equal(settings.server, 'https://vault.bitwarden.eu');
  assert.equal(settings.smtpEnabled, undefined);
  assert.equal(settings.hasSecret.smtpPassword, undefined);
  assert.deepEqual([settings.dailyRetention, settings.weeklyRetention, settings.monthlyRetention, settings.yearlyRetention],
    [30, 12, 12, 5]);
  const unsafeUpdate = await fetch(base + '/api/config', {
    method: 'PUT', headers, body: JSON.stringify({ ...settings, yearlyRetention: 0, targetDir: dir })
  });
  assert.equal(unsafeUpdate.status, 400);
  const cloudDir = path.join(dir, 'cloud');
  const localDir = path.join(dir, 'local');
  const futureHour = String((new Date().getHours() + 6) % 24).padStart(2, '0');
  const cloudSettings = { ...settings, ...config.secrets, targetDir: cloudDir, name: 'Cloud', schedule: futureHour + ':00' };
  const putProfile = (profile, definition) => fetch(base + '/api/config', {
    method: 'PUT', headers: { ...headers, 'X-BWB-Profile': profile }, body: JSON.stringify(definition)
  });
  const update = await putProfile('default', cloudSettings);
  assert.equal(update.status, 200);
  const configured = await update.json();
  assert.equal(configured.hasSecret.clientSecret, true);
  assert.equal(configured.clientSecret, undefined);
  const localPassword = 'Lokales-KeePass-Testpasswort';
  const localSettings = { ...cloudSettings, name: 'Lokal', server: 'https://vault.example.test',
    clientId: 'user.local', clientSecret: '', kdbxPassword: localPassword, dailyRetention: 7 };
  assert.equal((await putProfile('new', localSettings)).status, 400);
  const created = await putProfile('new', { ...localSettings, targetDir: localDir });
  assert.equal(created.status, 200);
  const localProfile = await created.json();
  assert.equal(localProfile.hasSecret.clientSecret, false);
  assert.equal(localProfile.dailyRetention, 7);
  const localUpdate = { ...localSettings, targetDir: localDir, clientSecret: 'local-secret' };
  const pem = rootCertificates[0];
  const der = new X509Certificate(pem).raw;
  const invalidUpload = Buffer.from(pem + '\n-----BEGIN PRIVATE KEY-----\nAAAA\n-----END PRIVATE KEY-----');
  for (const invalid of [invalidUpload, Buffer.concat([der, Buffer.from([0])]), Buffer.alloc(16385)]) {
    assert.equal((await putProfile(localProfile.id, { ...localUpdate, caCertificate: invalid.toString('base64') })).status, 400);
  }
  const configuredLocal = await putProfile(localProfile.id, { ...localUpdate, caCertificate: der.toString('base64') });
  assert.equal(configuredLocal.status, 200);
  const localPublic = await configuredLocal.json();
  assert.equal(localPublic.hasCaCertificate, true);
  assert.equal(localPublic.caCertificate, undefined);
  assert.equal((await (await get('/api/config')).json()).hasCaCertificate, false);
  assert.equal((await putProfile(localProfile.id, { ...localUpdate, server: 'https://other.example.test' })).status, 400);
  const removedCa = await putProfile(localProfile.id, { ...localUpdate, caCertificate: null });
  assert.equal((await removedCa.json()).hasCaCertificate, false);
  const uploadedCa = await putProfile(localProfile.id, { ...localUpdate, caCertificate: Buffer.from(pem).toString('base64') });
  assert.equal((await uploadedCa.json()).hasCaCertificate, true);
  const untouchedCa = await putProfile(localProfile.id, localUpdate);
  assert.equal((await untouchedCa.json()).hasCaCertificate, true);
  assert.deepEqual((await (await get('/api/profiles')).json()).map(profile => profile.name), ['Cloud', 'Lokal']);
  const saved = await fs.readFile(path.join(dir, 'config.json'), 'utf8');
  for (const secret of Object.values(config.secrets)) assert.ok(!saved.includes(secret));
  assert.match(saved, /"sealed"/);
  const generated = await createBackup(data, password);
  await fs.mkdir(cloudDir);
  await claimTarget(cloudDir, config);
  const latest = path.join(cloudDir, LATEST);
  await fs.writeFile(latest, generated.buffer);
  await fs.writeFile(path.join(cloudDir, 'Bitwarden_Woechentlich_2026-11-29_03-00.kdbx'), generated.buffer);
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
  await app.stop();
  // Starte mit zwei demselben Tag zugeordneten Aufträgen, die der Dienst vor dem Neustart eingereiht hat.
  const localState = path.join(dir, 'profiles', localProfile.id);
  await fs.mkdir(localState, { recursive: true });
  for (const profileDir of [dir, localState]) {
    await fs.writeFile(path.join(profileDir, 'scheduled.json'), JSON.stringify({ day: localDay(new Date()), pending: true }));
  }
  const trace = path.join(dir, 'cli-trace.txt');
  const gate = path.join(dir, 'pause-backup');
  const restarted = await startServer(t, { ...env, BWB_TEST_TRACE: trace, BWB_TEST_GATE: gate }, './test/fixture-cli.cjs');
  const restored = await fetch(restarted.base + '/api/config', { headers: { ...headers, 'X-BWB-Profile': localProfile.id } });
  assert.equal((await restored.json()).hasCaCertificate, true);
  const historyFiles = [dir, localState].map(root => path.join(root, 'run-history.json'));
  const deadline = Date.now() + 15000;
  while (Date.now() < deadline) {
    const histories = await Promise.all(historyFiles.map(file => fs.readFile(file, 'utf8').catch(() => '[]')));
    if (histories.every(history => JSON.parse(history).some(run => run.complete))) break;
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  for (const file of historyFiles) {
    const [run] = JSON.parse(await fs.readFile(file, 'utf8'));
    assert.equal(run.complete, true);
    assert.equal(run.trigger, 'schedule');
  }
  const oldDate = new Date(Date.now() - 15 * 86400000).toISOString();
  const cloudHistory = JSON.parse(await fs.readFile(historyFiles[0], 'utf8'));
  await fs.writeFile(historyFiles[0], JSON.stringify([
    { ...cloudHistory[0], startedAt: oldDate, finishedAt: oldDate }, ...cloudHistory
  ]));
  const getRuns = async profile => {
    const response = await fetch(restarted.base + '/api/runs', {
      headers: { ...headers, 'X-BWB-Profile': profile }
    });
    assert.equal(response.status, 200);
    return response.json();
  };
  const combined = await getRuns('default');
  assert.deepEqual(combined.map(run => [run.profileId, run.profileName, run.complete]), [
    [localProfile.id, 'Lokal', true], ['default', 'Cloud', true]
  ]);
  assert.deepEqual(await getRuns(localProfile.id), combined);
  assert.deepEqual(await getRuns('new'), combined);
  assert.equal(await fs.readFile(trace, 'utf8'), 'start user.test\ndone user.test\nstart user.local\ndone user.local\n');
  const saveProfile = (profile, definition) => fetch(restarted.base + '/api/config', {
    method: 'PUT', headers: { ...headers, 'X-BWB-Profile': profile }, body: JSON.stringify(definition)
  });
  assert.equal((await saveProfile(localProfile.id, { ...localUpdate, enabled: false })).status, 200);
  assert.equal((await saveProfile('new', {
    ...settings, name: 'Unvollständig', targetDir: path.join(dir, 'incomplete'), enabled: false
  })).status, 200);
  const runAll = () => fetch(restarted.base + '/api/run-all', { method: 'POST', headers });
  const taskUrl = new URL(restarted.base).origin + '/BitwardenBackup/api/qts-tasks?view=qts';
  const getTasks = async (method = 'GET') => {
    const response = await fetch(taskUrl, { method });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    return response.json();
  };
  assert.deepEqual(await getTasks(), { datas: { tasks: [] } });
  const forwardedTasks = await fetch(new URL(taskUrl).origin + '/qts-tasks?view=qts');
  assert.equal(forwardedTasks.status, 200);
  assert.deepEqual(await forwardedTasks.json(), { datas: { tasks: [] } });
  assert.equal((await fetch(taskUrl, { headers: { 'Sec-Fetch-Site': 'cross-site' } })).status, 403);
  assert.deepEqual(await getTasks('POST'), { datas: { tasks: [] } });
  assert.equal((await fetch(taskUrl, { method: 'POST', headers: { 'Sec-Fetch-Site': 'cross-site' } })).status, 403);
  assert.notEqual((await fetch(taskUrl, { method: 'PUT' })).status, 200);
  await fs.writeFile(gate, '');
  try {
    const batch = await runAll();
    assert.equal(batch.status, 202);
    assert.deepEqual(await batch.json(), { queued: 2, busy: 0, incomplete: 1 });
    const visible = await getTasks('POST');
    assert.deepEqual(visible, { datas: { tasks: [{
      task_id: 3, task_name: 'Tresorsicherung', type_name: 'Bitwarden Backup', status: 3,
      status_msg: 'Sicherung läuft'
    }] } });
    const repeated = await runAll();
    assert.equal(repeated.status, 200);
    assert.deepEqual(await repeated.json(), { queued: 0, busy: 2, incomplete: 1 });
  } finally { await fs.rm(gate); }
  let updatedRuns;
  const batchDeadline = Date.now() + 15000;
  do {
    updatedRuns = await getRuns('new');
    if (updatedRuns.length === 4) break;
    await new Promise(resolve => setTimeout(resolve, 100));
  } while (Date.now() < batchDeadline);
  assert.deepEqual(updatedRuns.map(run => [run.profileName, run.trigger, run.complete]), [
    ['Lokal', 'manual', true], ['Cloud', 'manual', true], ['Lokal', 'schedule', true], ['Cloud', 'schedule', true]
  ]);
  assert.deepEqual(await getTasks(), { datas: { tasks: [] } });
  assert.equal(await fs.readFile(trace, 'utf8'), 'start user.test\ndone user.test\nstart user.local\ndone user.local\n'.repeat(2));
  await fs.writeFile(historyFiles[1], 'invalid JSON');
  assert.deepEqual(await getRuns('new'), updatedRuns.filter(run => run.profileId === 'default'));
  const cloudBytes = await fs.readFile(latest);
  const localBytes = await fs.readFile(path.join(localDir, LATEST));
  assert.deepEqual(await inspectBackup(cloudBytes, password), { entries: 1, attachments: 0 });
  assert.deepEqual(await inspectBackup(localBytes, localPassword), { entries: 1, attachments: 0 });
  await assert.rejects(inspectBackup(localBytes, password));
  const localArchive = await archives(localDir);
  for (const prefix of ['Taeglich', 'Woechentlich', 'Monatlich', 'Jaehrlich']) assert.equal(localArchive[prefix].length, 1);
});

test('QTS-Proxy-Pfade öffnen das Dashboard ohne eigene Anmeldeabfrage', async t => {
  const dir = await temporary(t);
  const env = { ...process.env, BWB_DATA_DIR: dir, BWB_PORT: '0', BWB_QNAP_MODE: '1' };
  const app = await startServer(t, env, './test/fixture-notifications.cjs');
  const headers = { 'Content-Type': 'application/json', 'X-Bitwarden-Backup': '1' };
  const loopback = new URL(app.base).origin;
  for (const suffix of [
    '/BitwardenBackup/api/profiles', '/BitwardenBackup/BitwardenBackup/api/profiles/',
    '/BitwardenBackup/profiles/', '/api/profiles', '/profiles/'
  ]) {
    const profiles = await fetch(loopback + suffix, { headers });
    assert.equal(profiles.status, 200, suffix);
    assert.equal(profiles.headers.get('set-cookie'), null);
    assert.deepEqual(await profiles.json(), [{ id: 'default', name: 'Bitwarden' }]);
  }
  const run = additional => fetch(app.base + '/api/run', {
    method: 'POST', headers: { ...headers, ...additional }, body: '{}'
  });
  assert.equal((await run({ Origin: 'http://nas.example.test' })).status, 403);
  assert.equal((await run({ Origin: 'https://nas.example.test', 'Sec-Fetch-Site': 'cross-site' })).status, 403);
  assert.equal((await fetch(app.base + '/api/profiles')).status, 403);
  assert.equal((await run({ Origin: 'https://nas.example.test' })).status, 400);
  const runAll = origin => fetch(app.base + '/run-all/', { method: 'POST', headers: { ...headers, Origin: origin } });
  assert.equal((await runAll('http://nas.example.test')).status, 403);
  const emptyBatch = await runAll('https://nas.example.test');
  assert.equal(emptyBatch.status, 400);
  assert.equal((await emptyBatch.json()).error, 'Richte mindestens ein Sicherungsprofil vollständig ein.');
  const notify = suffix => fetch(app.base + suffix, {
    method: 'POST', headers: { ...headers, Origin: 'https://nas.example.test' }, body: '{}'
  });
  assert.equal((await notify('/api/test-mail')).status, 404);
  const warning = await notify('/test-warning/');
  assert.equal(warning.status, 200);
  assert.equal((await warning.json()).qulogAccepted, true);
  const state = await (await fetch(app.base + '/api/status', { headers })).json();
  assert.equal(state.errors[0].source, 'Testwarnung');
  assert.match(state.errors[0].error, /TESTWARNUNG/);
  assert.deepEqual(state.runs, []);
  for (const suffix of ['/api/create-folder', '/create-folder/']) {
    const response = await fetch(app.base + suffix, {
      method: 'POST', headers: { ...headers, Origin: 'https://nas.example.test' },
      body: JSON.stringify({ path: '/share', name: '../outside' })
    });
    assert.equal(response.status, 400);
    assert.match((await response.json()).error, /gültigen Namen/);
  }
});

test('Die alte Konfiguration wird mitsamt Zugangsdaten, Ziel und Aufbewahrung migriert', async t => {
  const env = { ...process.env, BWB_DATA_DIR: await temporary(t) };
  const key = randomBytes(32);
  const nonce = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, nonce);
  cipher.setAAD(Buffer.from('BitwardenBackup/config/v1'));
  const encrypted = Buffer.concat([cipher.update(JSON.stringify({ clientId: 'test-id', smtpPassword: 'old-smtp' })), cipher.final()]);
  const sealed = [nonce, cipher.getAuthTag(), encrypted].map(value => value.toString('base64')).join('.');
  await fs.writeFile(path.join(env.BWB_DATA_DIR, 'local.key'), key);
  await fs.writeFile(path.join(env.BWB_DATA_DIR, 'config.json'),
    JSON.stringify({ sealed, retention: 17, targetDir: '/share/Sicherung/Alt', schedule: '06:30', smtpHost: 'old.example.test' }));
  const child = spawn(process.execPath, ['-e', [
    "const assert = require('node:assert/strict')",
    "const { saveConfig, loadConfig, profileDeviceId } = require('./src/config')",
    "const migrated = loadConfig({ migrate: true })",
    "const [config] = migrated.profiles",
    "assert.equal(config.id, 'default')",
    "assert.equal(config.legacyTarget, '/share/Sicherung/Alt')",
    "assert.equal(config.schedule, '06:30')",
    "assert.equal(config.dailyRetention, 17)",
    "assert.equal(config.weeklyRetention, 12)",
    "assert.equal(config.secrets.clientId, 'test-id')",
    "const device = profileDeviceId(config)",
    "assert.match(device, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/)",
    "assert.notEqual(profileDeviceId({ ...config, server: 'https://vault.example.test' }), device)",
    "assert.notEqual(profileDeviceId({ ...config, secrets: { ...config.secrets, clientId: 'user.other' } }), device)",
    "assert.equal(config.smtpHost, undefined)",
    "assert.equal(config.secrets.smtpPassword, undefined)",
    "saveConfig({ profiles: [{ ...config, smtpEnabled: true, secrets: { ...config.secrets, smtpPassword: 'old-smtp' } }] })",
    "assert.deepEqual(loadConfig({ migrate: true }), migrated)",
    "assert.deepEqual(loadConfig(), migrated)",
    "assert.equal(profileDeviceId(loadConfig().profiles[0]), device)"
  ].join(';')], { env, stdio: 'inherit' });
  assert.equal((await once(child, 'close'))[0], 0);
  const saved = JSON.parse(await fs.readFile(path.join(env.BWB_DATA_DIR, 'config.json'), 'utf8'));
  assert.equal(saved.profiles[0].smtpEnabled, undefined);
  const [iv, tag, ciphertext] = saved.sealed.split('.').map(part => Buffer.from(part, 'base64'));
  const decipher = require('node:crypto').createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAAD(Buffer.from('BitwardenBackup/config/v1'));
  decipher.setAuthTag(tag);
  assert.deepEqual(JSON.parse(Buffer.concat([decipher.update(ciphertext), decipher.final()])), { default: { clientId: 'test-id' } });
});
