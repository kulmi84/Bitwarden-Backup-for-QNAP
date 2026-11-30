
'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { profileDeviceId } = require('./config');

const exec = promisify(execFile);
const cli = require.resolve('@bitwarden/cli/build/bw.js');
const LIMIT = 192 * 1024 * 1024;
const idPattern = /^[a-zA-Z0-9][a-zA-Z0-9-]{0,127}$/;

async function ramDirectory() {
  for (const root of ['/dev/shm', '/tmp']) {
    try {
      const { type } = await fs.statfs(root);
      if (type === 0x01021994 || (type >>> 0) === 0x858458f6) {
        return await fs.mkdtemp(path.join(root, 'bwb-'));
      }
    } catch { /* Nächsten RAM-Speicher prüfen. */ }
  }
  throw new Error('Kein nutzbarer tmpfs-/ramfs-Speicher für die Bitwarden CLI verfügbar.');
}

async function withVault(config, consume, {
  makeRamDirectory = ramDirectory, execute = exec, deviceId = profileDeviceId
} = {}) {
  const { clientId, clientSecret, masterPassword } = config.secrets;
  if (!clientId || !clientSecret || !masterPassword) throw new Error('Bitwarden-Zugangsdaten fehlen.');
  const ram = await makeRamDirectory();
  const commonEnv = {
    PATH: path.dirname(process.execPath), HOME: ram, TMPDIR: ram, TMP: ram, TEMP: ram,
    BITWARDENCLI_APPDATA_DIR: ram, NODE_ENV: 'production'
  };
  if (process.platform === 'win32') commonEnv.SystemRoot = process.env.SystemRoot;
  let session;
  let loggedIn = false;
  let unlocked = false;
  let result;
  let failure;

  async function bw(step, args, credentials = {}) {
    try {
      const { stdout } = await execute(process.execPath, [cli, ...args], {
        cwd: ram, env: { ...commonEnv, ...credentials },
        maxBuffer: LIMIT, timeout: 180000, killSignal: 'SIGKILL', windowsHide: true
      });
      return stdout;
    } catch (error) {
      if (step === 'API-Anmeldung' &&
          /UNABLE_TO_VERIFY_LEAF_SIGNATURE|UNABLE_TO_GET_ISSUER_CERT_LOCALLY|SELF_SIGNED_CERT_IN_CHAIN|DEPTH_ZERO_SELF_SIGNED_CERT|unable to verify the first certificate|unable to get local issuer certificate|self.signed certificate/i.test(error.stderr || '')) {
        throw new Error('Bitwarden: HTTPS-Zertifikat nicht vertrauenswürdig. Hinterlege das CA-Zertifikat im Sicherungsprofil.');
      }
      throw new Error('Bitwarden: ' + step + ' fehlgeschlagen.');
    }
  }

  async function list(label, args) {
    const raw = await bw(label, ['list', ...args, '--raw'], { BW_SESSION: session });
    try {
      const values = JSON.parse(raw);
      if (!Array.isArray(values)) throw new Error();
      return values;
    } catch { throw new Error('Bitwarden: unerwartete Antwort beim Lesen von ' + label + '.'); }
  }

  let attachmentBytes = 0;
  async function attachment(item, attachment) {
    if (!idPattern.test(item.id) || !idPattern.test(attachment.id)) {
      throw new Error('Bitwarden: ungültige Anhang-ID.');
    }
    const size = Number(attachment.size);
    if (!Number.isSafeInteger(size) || size < 0 || attachmentBytes + size > LIMIT) {
      throw new Error('Bitwarden: unzulässige Anhangsgröße oder Größenlimit erreicht.');
    }
    const file = path.join(ram, 'attachment.bin');
    try {
      await bw('Anhang herunterladen', ['get', 'attachment', attachment.id, '--itemid', item.id, '--output', file],
        { BW_SESSION: session });
      const stat = await fs.lstat(file).catch(() => null);
      // Der aktuelle Server meldet die verschlüsselte Größe: Typ-Byte, IV, MAC und CBC-Padding.
      if (!stat?.isFile() || (stat.size !== size && 49 + 16 * (Math.floor(stat.size / 16) + 1) !== size)) {
        throw new Error('Bitwarden: Anhang ist unvollständig oder verwendet ein unbekanntes Größenformat.');
      }
      const bytes = await fs.readFile(file);
      attachmentBytes += bytes.length;
      return bytes;
    } finally { await fs.rm(file, { force: true }); }
  }

  try {
    // Seed only the persistent device identifier in the official CLI's temporary state.
    await fs.writeFile(path.join(ram, 'data.json'), JSON.stringify({
      global_applicationId_appId: deviceId(config)
    }), { mode: 0o600 });
    if (config.caCertificate) {
      const caFile = path.join(ram, 'ca.pem');
      await fs.writeFile(caFile, config.caCertificate, { mode: 0o600 });
      commonEnv.NODE_EXTRA_CA_CERTS = caFile;
    }
    await bw('TLS-Server konfigurieren', ['config', 'server', config.server]);
    await bw('API-Anmeldung', ['login', '--apikey', '--raw'], { BW_CLIENTID: clientId, BW_CLIENTSECRET: clientSecret });
    loggedIn = true;
    session = (await bw('Tresor entsperren', ['unlock', '--passwordenv', 'BWB_VAULT_PASSWORD', '--raw'],
      { BWB_VAULT_PASSWORD: masterPassword })).trim();
    unlocked = true;
    if (session.length < 16 || /\s/.test(session)) throw new Error('Bitwarden: Session fehlt.');
    await bw('Synchronisieren', ['sync', '--raw'], { BW_SESSION: session });
    result = await consume({ list, attachment });
  } catch (error) { failure = error; }
  finally {
    try {
      if (unlocked) await bw('Tresor sperren', ['lock'], { BW_SESSION: session });
    } catch (error) { failure ||= error; }
    try {
      if (loggedIn) await bw('Abmelden', ['logout']);
    } catch (error) { failure ||= error; }
    try { await fs.rm(ram, { recursive: true, force: true }); }
    catch { failure ||= new Error('Bitwarden: temporärer RAM-Ordner konnte nicht bereinigt werden.'); }
  }
  if (failure) throw failure;
  return result;
}

async function readVault({ list, attachment }) {
  const items = new Map();
  for (const options of [[], ['--archived'], ['--trash'], ['--trash', '--archived']]) {
    const batch = await list('Einträge', ['items', ...options]);
    const ids = new Set();
    for (const item of batch) {
      if (!item?.id || ids.has(item.id) ||
          (items.has(item.id) && JSON.stringify(items.get(item.id)) !== JSON.stringify(item))) {
        throw new Error('Bitwarden: widersprüchliche oder doppelte Eintrags-ID.');
      }
      ids.add(item.id);
      items.set(item.id, item);
    }
  }
  const [folders, collections, organizations] = [
    await list('Ordner', ['folders']),
    await list('Sammlungen', ['collections']), await list('Organisationen', ['organizations'])
  ];
  return { items: [...items.values()], folders, collections, organizations, attachment };
}

module.exports = { readVault, withVault };
