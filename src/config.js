
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { periods, validRetention } = require('./archives');

const dataDir = path.resolve(process.env.BWB_DATA_DIR || path.join(__dirname, '../data'));
const qnapMode = process.env.BWB_QNAP_MODE === '1';
const DEFAULT_PROFILE = 'default';
const defaults = {
  server: 'https://vault.bitwarden.eu', targetDir: '/share/Sicherung/Bitwarden',
  schedule: '03:00', enabled: true, smtpPort: 587,
  ...Object.fromEntries(periods.map(({ setting, limit }) => [setting, limit])),
  smtpEnabled: false, smtpMode: 'starttls', notifySuccess: false, notificationLanguage: 'de'
};
const secretNames = ['clientId', 'clientSecret', 'masterPassword', 'kdbxPassword', 'smtpPassword'];
const secretFile = path.join(dataDir, 'local.key');
const configFile = path.join(dataDir, 'config.json');

function readJson(file, fallback = null) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); }
  catch (error) { if (error.code === 'ENOENT') return fallback; throw error; }
}

function atomicJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const temp = file + '.' + crypto.randomUUID() + '.tmp';
  try {
    const descriptor = fs.openSync(temp, 'wx', 0o600);
    try { fs.writeFileSync(descriptor, JSON.stringify(value) + '\n'); fs.fsyncSync(descriptor); }
    finally { fs.closeSync(descriptor); }
    fs.renameSync(temp, file);
  } finally {
    try { fs.unlinkSync(temp); } catch (error) { if (error.code !== 'ENOENT') throw error; }
  }
}

function loadConfig() {
  const saved = readJson(configFile);
  if (!saved) return { profiles: [newProfile(DEFAULT_PROFILE)] };
  const { sealed, profiles, retention, ...publicConfig } = saved;
  if (!sealed) throw new Error('Zugangsdaten fehlen.');
  const [nonce, tag, encrypted] = sealed.split('.').map(value => Buffer.from(value, 'base64'));
  const cipher = crypto.createDecipheriv('aes-256-gcm', fs.readFileSync(secretFile), nonce);
  cipher.setAAD(Buffer.from('BitwardenBackup/config/v1'));
  cipher.setAuthTag(tag);
  const secrets = JSON.parse(Buffer.concat([cipher.update(encrypted), cipher.final()]));
  if (profiles) {
    if (!Array.isArray(profiles) || !profiles.length || new Set(profiles.map(profile => profile.id)).size !== profiles.length) {
      throw new Error('Ungültige Sicherungsprofile.');
    }
    return { profiles: profiles.map(profile => {
      profileDirectory(profile.id);
      if (!Object.hasOwn(secrets, profile.id) || !secrets[profile.id]) throw new Error('Profil-Zugangsdaten fehlen.');
      return { ...defaults, ...profile, secrets: secrets[profile.id] };
    }) };
  }
  const migrated = validRetention(retention) ? { dailyRetention: retention } : {};
  const profile = { ...newProfile(DEFAULT_PROFILE), ...migrated, ...publicConfig, secrets };
  return { profiles: [{ ...profile, legacyTarget: profile.targetDir, legacySource: profileSource(profile) }] };
}

function newProfile(id) {
  return { ...defaults, id, name: id === DEFAULT_PROFILE ? 'Bitwarden' : '',
    targetDir: id === DEFAULT_PROFILE ? defaults.targetDir : '', secrets: {} };
}

function profileDirectory(id) {
  if (id === DEFAULT_PROFILE) return dataDir;
  if (typeof id !== 'string' || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(id)) {
    throw new Error('Ungültige Profil-ID.');
  }
  return path.join(dataDir, 'profiles', id);
}

function profileSource(profile) {
  return crypto.createHash('sha256')
    .update(JSON.stringify([profile.id, profile.server, profile.secrets.clientId || ''])).digest('hex');
}

function saveConfig({ profiles }) {
  fs.mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  if (!fs.existsSync(secretFile)) {
    fs.writeFileSync(secretFile, crypto.randomBytes(32), { flag: 'wx', mode: 0o600 });
  }
  const secrets = {};
  const publicProfiles = profiles.map(({ secrets: values, ...profile }) => {
    secrets[profile.id] = values;
    return profile;
  });
  const nonce = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', fs.readFileSync(secretFile), nonce);
  cipher.setAAD(Buffer.from('BitwardenBackup/config/v1'));
  const encrypted = Buffer.concat([cipher.update(JSON.stringify(secrets), 'utf8'), cipher.final()]);
  const sealed = [nonce, cipher.getAuthTag(), encrypted].map(value => value.toString('base64')).join('.');
  atomicJson(configFile, { profiles: publicProfiles, sealed });
}

module.exports = { atomicJson, DEFAULT_PROFILE, newProfile, profileDirectory, profileSource,
  dataDir, loadConfig, qnapMode, readJson, saveConfig, secretNames };
