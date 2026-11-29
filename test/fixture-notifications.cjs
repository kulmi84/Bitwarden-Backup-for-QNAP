
'use strict';

const assert = require('node:assert/strict');
const notifications = require('../src/notifications');
const sendTestWarning = notifications.sendTestWarning;

notifications.sendTestWarning = dir => sendTestWarning(dir, {
  write: async (level, message) => {
    assert.equal(level, 1);
    assert.equal(message, notifications.TEST_WARNING);
  }
});
