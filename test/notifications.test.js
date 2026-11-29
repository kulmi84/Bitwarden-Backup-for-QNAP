
'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const { TEST_WARNING, sendTestWarning, writeQuLog } = require('../src/notifications');

test('the test warning uses the same QuLog severity as the watchdog', async () => {
  const calls = [];
  await writeQuLog(1, TEST_WARNING, (file, args, options, callback) => {
    calls.push({ file, args });
    callback(null);
  });
  assert.deepEqual(calls, [{
    file: '/sbin/log_tool',
    args: ['-t1', '-uSystem', '-p127.0.0.1', '-mlocalhost', '-a', '[Bitwarden Backup] ' + TEST_WARNING]
  }]);
});

test('test warnings enter local history only after QuLog accepts them', async () => {
  const history = [];
  const record = (dir, entry) => history.push({ dir, entry });
  await assert.rejects(sendTestWarning('profile', {
    write: (level, message) => writeQuLog(level, message, (_file, _args, _options, callback) =>
      callback(new Error('internal details'))),
    record
  }), { message: 'Meldung konnte nicht an QuLog übergeben werden. Prüfe den QNAP-Protokolldienst.' });
  assert.equal(history.length, 0);
  const write = async (level, message) => { assert.equal(level, 1); assert.equal(message, TEST_WARNING); };
  assert.deepEqual(await sendTestWarning('profile', { write, record }), { qulogAccepted: true, historySaved: true });
  assert.deepEqual(history, [{ dir: 'profile', entry: { source: 'Testwarnung', error: TEST_WARNING } }]);
  assert.deepEqual(await sendTestWarning('profile', { write, record: () => { throw new Error('disk full'); } }),
    { qulogAccepted: true, historySaved: false });
});
