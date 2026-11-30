
'use strict';

const fs = require('node:fs/promises');
const { setTimeout } = require('node:timers/promises');
const bitwarden = require('../src/bitwarden');

bitwarden.withVault = async (profile, consume) => {
  const trace = process.env.BWB_TEST_TRACE;
  await fs.appendFile(trace, 'start ' + profile.secrets.clientId + '\n');
  try {
    const gate = process.env.BWB_TEST_GATE;
    while (gate && await fs.stat(gate).then(() => true, error => {
      if (error.code === 'ENOENT') return false;
      throw error;
    })) await setTimeout(20);
    return await consume({
      list: async (_, args) => args[0] === 'items' && args.length === 1 ?
        [{ id: 'item', type: 2, name: profile.secrets.clientId }] : []
    });
  } finally {
    await fs.appendFile(trace, 'done ' + profile.secrets.clientId + '\n');
  }
};
