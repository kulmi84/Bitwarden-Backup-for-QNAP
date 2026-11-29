
'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { createSubfolder, listFolders } = require('../src/folders');

test('creates and lists subfolders only within the selected QNAP share', async t => {
  const fixture = await fs.mkdtemp(path.join(os.tmpdir(), 'bwb-folders-'));
  t.after(() => fs.rm(fixture, { recursive: true, force: true }));
  const root = path.join(fixture, 'share');
  const volume = path.join(root, 'volume');
  const share = path.join(root, 'Sicherung');
  const outside = path.join(fixture, 'outside');
  const smb = path.join(fixture, 'smb.conf');
  await fs.mkdir(volume, { recursive: true });
  await fs.mkdir(outside);
  await fs.symlink(volume, share, 'junction');
  await fs.symlink(outside, path.join(volume, 'Verweis'), 'junction');
  await fs.writeFile(smb, '[Sicherung]\npath = ' + volume + '\n');
  await fs.writeFile(path.join(volume, 'datei'), 'existing');

  const child = path.join(share, 'Lokaler Tresor ä');
  const nested = path.join(child, 'Bitwarden');
  assert.deepEqual(createSubfolder(share, 'Lokaler Tresor ä', root, smb),
    { path: child, parent: share, folders: [] });
  assert.deepEqual(createSubfolder(child, 'Bitwarden', root, smb),
    { path: nested, parent: child, folders: [] });
  assert.deepEqual(listFolders(child, root, smb).folders, [{ name: 'Bitwarden', path: nested }]);
  assert.ok((await fs.stat(path.join(volume, 'Lokaler Tresor ä', 'Bitwarden'))).isDirectory());
  assert.throws(() => createSubfolder(share, 'Lokaler Tresor ä', root, smb), /bereits vorhanden/);
  assert.throws(() => createSubfolder(share, 'datei', root, smb), /bereits vorhanden/);
  for (const name of ['..', '../outside', 'sub/folder', 'sub\\folder', '.hidden', '', 'ö'.repeat(128)]) {
    assert.throws(() => createSubfolder(share, name, root, smb), /gültigen Namen/);
  }
  for (const dir of [root, volume, outside, path.join(share, 'Verweis')]) {
    assert.throws(() => createSubfolder(dir, 'blockiert', root, smb), /QNAP-Freigabe/);
  }
  assert.deepEqual(await fs.readdir(outside), []);
});
