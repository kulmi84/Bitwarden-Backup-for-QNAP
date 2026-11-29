
'use strict';

const fs = require('node:fs/promises');
const { createBackup } = require('../src/kdbx');

async function saveFixture(destination) {
  const result = await createBackup({
    items: [{ id: 'test-entry', type: 1, name: 'Künstlicher Eintrag', login: { username: 'test-user', password: 'test-pass' },
      attachments: [{ id: 'test-file', fileName: 'fixture.bin', size: '3' }] }],
    organizations: [], collections: [], folders: [], attachment: async () => Buffer.from([0, 1, 255])
  }, 'Kuenstliches-KeePass-Testpasswort');
  await fs.writeFile(destination, result.buffer, { flag: 'wx', mode: 0o600 });
}

saveFixture(process.argv[2]).catch(() => { console.error('KDBX-Testdatei konnte nicht geschrieben werden.'); process.exitCode = 1; });
