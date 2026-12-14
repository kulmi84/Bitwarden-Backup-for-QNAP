
'use strict';

const { createHash } = require('node:crypto');
const { argon2d, argon2id } = require('hash-wasm');
const { ByteUtils, CryptoEngine, Int64, Kdbx, KdbxCredentials, ProtectedValue, Consts, VarDictionary } = require('kdbxweb');

CryptoEngine.setArgon2Impl(async (password, salt, memory, iterations, length, parallelism, type, version) => {
  if (version !== 0x13 || memory > 256 * 1024 || iterations > 20 || parallelism > 8) {
    throw new Error('KDBX: KDF-Parameter außerhalb des unterstützten Bereichs.');
  }
  const hash = type === 2 ? argon2id : argon2d;
  return (await hash({
    password: new Uint8Array(password), salt: new Uint8Array(salt), memorySize: memory,
    iterations, hashLength: length, parallelism, outputType: 'binary'
  })).buffer;
});

const protectedText = value => ProtectedValue.fromString(String(value ?? ''));
const text = value => value instanceof ProtectedValue ? value.getText() : value;
const digest = bytes => createHash('sha256').update(Buffer.from(bytes)).digest('hex');
const credentials = password => new KdbxCredentials(protectedText(password));

function entryFields(item, warnings) {
  const fields = new Map();
  const set = (key, value) => { if (value !== null && value !== undefined) fields.set(key, String(value)); };
  const login = item.login || {};
  set('Title', item.name);
  set('UserName', login.username);
  set('Password', login.password);
  set('Notes', item.notes);
  (login.uris || []).forEach(({ uri }, index) => set(index === 0 ? 'URL' : 'URL ' + (index + 1), uri));
  if (login.totp) {
    const otp = String(login.totp);
    const base32 = otp.replace(/\s|=+$/g, '').toUpperCase();
    if (/^[A-Z2-7]+$/.test(base32)) {
      set('otp', 'otpauth://totp/Bitwarden?secret=' + base32);
      set('TimeOtp-Secret-Base32', base32);
    } else {
      set('otp', otp);
      if (!/^otpauth:\/\/totp\//i.test(otp)) warnings.add('Spezielle TOTP-Formate benötigen eine manuelle Übernahme.');
    }
  }
  if (login.fido2Credentials?.length) warnings.add('Passkeys vorhanden. Die CLI-Daten liegen im geschützten Bitwarden-JSON; eine native Passkey-Wiederherstellung ist nicht implementiert.');
  for (const section of ['card', 'identity', 'sshKey', 'bankAccount', 'driversLicense', 'passport']) {
    for (const [key, value] of Object.entries(item[section] || {})) set(section + '.' + key, value);
  }
  for (const [index, field] of (item.fields || []).entries()) {
    set('Feld ' + (index + 1) + ' · ' + (field.name || 'Ohne Namen'), field.value);
  }
  if ((item.fields || []).some(field => field.type === 3)) {
    warnings.add('Verknüpfte Felder sind als Bitwarden-Daten erhalten; KeePass löst die Verknüpfung nicht automatisch auf.');
  }
  if (item.passwordHistory?.length) warnings.add('Bitwarden-Passwortverlauf liegt im geschützten Bitwarden-JSON.');
  if (![1, 2, 3, 4].includes(item.type)) warnings.add('Weitere Eintragstypen werden als Zusatzfelder und geschütztes Bitwarden-JSON gesichert.');
  const known = new Set(['object', 'id', 'organizationId', 'folderId', 'collectionIds', 'name', 'notes', 'type',
    'favorite', 'reprompt', 'fields', 'login', 'secureNote', 'card', 'identity', 'sshKey', 'bankAccount',
    'driversLicense', 'passport', 'attachments', 'revisionDate', 'creationDate', 'deletedDate',
    'archivedDate', 'passwordHistory']);
  if (Object.keys(item).some(key => !known.has(key))) warnings.add('Zusätzliche CLI-Felder sind im geschützten Bitwarden-JSON enthalten.');
  const portable = { ...item, attachments: item.attachments?.map(({ id, fileName, size }) => ({ id, fileName, size })) };
  set('Bitwarden JSON', JSON.stringify(portable));
  return fields;
}

async function createBackup(vault, password, reportAttachments = () => {}) {
  const db = Kdbx.create(credentials(password), 'Bitwarden Backup');
  db.setVersion(4);
  db.setKdf(Consts.KdfId.Argon2id);
  db.header.kdfParameters.set('M', VarDictionary.ValueType.UInt64, new Int64(64 * 1024 * 1024, 0));
  const root = db.getDefaultGroup();
  const warnings = new Set([
    'Sicherungsumfang: Die CLI liefert nur sichtbare Einträge und Felder. Passkey-Wiederherstellung, Sends und Zugriffsregeln werden in KeePass nicht abgebildet.'
  ]);
  if (vault.organizations.length || vault.items.some(item => item.organizationId)) {
    warnings.add('Organisationen: Richtlinien, verborgene Felder und nicht freigegebene Einträge können im CLI-Ergebnis fehlen.');
  }
  const groups = new Map();
  function group(parent, name) {
    const key = parent.uuid.id + '/' + name;
    if (!groups.has(key)) groups.set(key, db.createGroup(parent, name));
    return groups.get(key);
  }
  const personal = group(root, 'Persönlich');
  const organizations = group(root, 'Organisationen');
  const orgGroups = new Map(vault.organizations.map(org => [org.id, db.createGroup(organizations, org.name || 'Organisation')]));
  const folders = new Map(vault.folders.map(folder => [
    folder.id, String(folder.name || 'Ordner').split('/').filter(Boolean).reduce(group, personal)
  ]));
  const collectionGroups = new Map(vault.collections.map(collection => [
    collection.id, String(collection.name || 'Sammlung').split('/').filter(Boolean).reduce(group,
      orgGroups.get(collection.organizationId) || organizations)
  ]));
  const idSet = new Set();
  const expected = new Map();
  const totalAttachments = vault.items.reduce((total, item) => total + (item.attachments?.length || 0), 0);
  let attachments = 0;
  for (const item of vault.items) {
    if (typeof item.id !== 'string' || !item.id || idSet.has(item.id)) {
      throw new Error('CLI-Eintragsliste enthält eine fehlende oder doppelte ID.');
    }
    idSet.add(item.id);
    const collections = item.collectionIds || [];
    const collection = collections.map(id => collectionGroups.get(id)).find(Boolean);
    if (collections.length > 1) warnings.add('Weitere Sammlungszuordnungen liegen im geschützten Bitwarden-JSON.');
    if (collections.some(id => !collectionGroups.has(id))) warnings.add('Nicht sichtbare Sammlungen werden über ihre IDs im geschützten Bitwarden-JSON vermerkt.');
    if (item.folderId && !folders.has(item.folderId)) warnings.add('Nicht sichtbare Ordner werden über ihre IDs im geschützten Bitwarden-JSON vermerkt.');
    let target = item.organizationId ? (collection || orgGroups.get(item.organizationId) || organizations) :
      folders.get(item.folderId) || personal;
    if (item.deletedDate) {
      target = group(target, 'Bitwarden-Papierkorb');
      warnings.add('Gelöschte Einträge sind in Papierkorb-Untergruppen enthalten.');
    } else if (item.archivedDate) {
      target = group(target, 'Bitwarden-Archiv');
      warnings.add('Archivierte Einträge sind in Archiv-Untergruppen enthalten.');
    }
    const entry = db.createEntry(target);
    const fields = entryFields(item, warnings);
    for (const [key, value] of fields) {
      entry.fields.set(key, ['Title', 'UserName', 'URL'].includes(key) ? value : protectedText(value));
    }
    const dates = {};
    for (const [key, value] of [['creationTime', item.creationDate], ['lastModTime', item.revisionDate]]) {
      if (!value) continue;
      const date = new Date(value);
      if (!Number.isFinite(+date)) {
        warnings.add('Ungültige Zeitangaben sind im geschützten Bitwarden-JSON erhalten.');
        continue;
      }
      entry.times[key] = date;
      dates[key] = Math.floor(+date / 1000);
    }
    const binaries = new Map();
    for (const source of item.attachments || []) {
      const original = source.fileName || 'Anhang';
      let name = original.replace(/[/\\\x00-\x1f]/g, '_');
      if (name === '.' || name === '..') name = 'Anhang';
      if (name !== original) warnings.add('Unsichere Anhangsnamen wurden angepasst; Originalnamen sind im Bitwarden-JSON erhalten.');
      let number = 2;
      const base = name;
      while (binaries.has(name)) name = base + ' (' + number++ + ')';
      reportAttachments(attachments, totalAttachments);
      const bytes = await vault.attachment(item, source);
      entry.binaries.set(name, await db.createBinary(ByteUtils.arrayToBuffer(bytes)));
      binaries.set(name, digest(bytes));
      attachments++;
    }
    expected.set(entry.uuid.id, { fields, binaries, dates, group: target.uuid.id });
  }
  if (totalAttachments) reportAttachments(attachments, totalAttachments);
  return { buffer: Buffer.from(await db.save()), expected, entries: vault.items.length, attachments, warnings: [...warnings] };
}

async function inspectBackup(bytes, password, expected) {
  const db = await Kdbx.load(ByteUtils.arrayToBuffer(bytes), credentials(password));
  if (db.versionMajor !== 4) throw new Error('KDBX-Version 4 erwartet.');
  let entries = 0;
  let attachments = 0;
  const seen = new Set();
  for (const entry of db.getDefaultGroup().allEntries()) {
    entries++;
    const original = expected?.get(entry.uuid.id);
    if (expected && (!original || seen.has(entry.uuid.id) || entry.parentGroup.uuid.id !== original.group ||
        entry.binaries.size !== original.binaries.size)) {
      throw new Error('Integritätsprüfung: Eintrag oder Gruppenzuordnung weicht ab.');
    }
    seen.add(entry.uuid.id);
    if (original) {
      for (const [key, value] of original.fields) {
        if (text(entry.fields.get(key)) !== value) throw new Error('Integritätsprüfung: Eintragsfeld weicht ab.');
      }
      for (const [key, timestamp] of Object.entries(original.dates)) {
        if (Math.floor(+entry.times[key] / 1000) !== timestamp) throw new Error('Integritätsprüfung: Zeitstempel weicht ab.');
      }
    }
    for (const [name, binary] of entry.binaries) {
      attachments++;
      if (!binary.value || (original && original.binaries.get(name) !== digest(binary.value))) {
        throw new Error('Integritätsprüfung: Anhang ist unvollständig.');
      }
    }
  }
  if (expected && entries !== expected.size) throw new Error('Integritätsprüfung: Eintragsanzahl weicht ab.');
  return { entries, attachments };
}

module.exports = { createBackup, inspectBackup };
