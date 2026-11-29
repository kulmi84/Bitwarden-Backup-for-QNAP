
'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const { verifyQtsAdmin } = require('../src/qts-auth');

test('QTS accepts only successful administrator responses', async () => {
  const req = { headers: { cookie: 'NAS_USER=Name%20Test; NAS_SID=valid' } };
  const responses = [
    ['<QDocRoot><authPassed><![CDATA[ 1 ]]></authPassed><isAdmin>1</isAdmin></QDocRoot>', true],
    ['<QDocRoot><authPassed>1</authPassed><isAdmin>0</isAdmin></QDocRoot>', false],
    ['<QDocRoot><authPassed>0</authPassed><isAdmin>1</isAdmin></QDocRoot>', false],
    ['<QDocRoot><authPassed>1</authPassed><nested><isAdmin>1</isAdmin></nested></QDocRoot>', false],
    ['<QDocRoot><authPassed>1</authPassed><isAdmin><nested>1</nested></isAdmin></QDocRoot>', false],
    ['<QDocRoot><authPassed>1</authPassed><isAdmin>1</isAdmin><isAdmin>0</isAdmin></QDocRoot>', false],
    ['<!DOCTYPE QDocRoot><QDocRoot><authPassed>1</authPassed><isAdmin>1</isAdmin></QDocRoot>', false],
    ['<form>Log in to QTS</form>', false]
  ];
  for (const [xml, allowed] of responses) {
    assert.equal(await verifyQtsAdmin(req, {
      readPort: async () => 8443,
      authenticate: async (port, fields) => {
        assert.equal(port, 8443);
        assert.deepEqual(fields, { user: 'Name Test', sid: 'valid' });
        return xml;
      }
    }), allowed);
  }
});

test('A valid QTS token can replace an expired SID, and missing credentials are rejected locally', async () => {
  const calls = [];
  const authenticate = async (_, fields) => {
    calls.push(fields);
    return fields.qtoken === 'valid+token' ?
      '<QDocRoot><authPassed>1</authPassed><isAdmin>1</isAdmin></QDocRoot>' :
      '<QDocRoot><authPassed>0</authPassed></QDocRoot>';
  };
  const options = { readPort: async () => 443, authenticate };
  assert.equal(await verifyQtsAdmin({ headers: { cookie: 'NAS_SID=admin' } }, options), false);
  assert.equal(await verifyQtsAdmin({ headers: { cookie: 'NAS_USER=admin; NAS_SID=a; NAS_SID=b' } }, options), false);
  assert.equal(calls.length, 0);
  assert.equal(await verifyQtsAdmin({
    headers: { cookie: 'NAS_USER=admin; NAS_SID=expired; qtoken=valid%2Btoken' }
  }, options), true);
  assert.deepEqual(calls, [{ user: 'admin', sid: 'expired' }, { user: 'admin', qtoken: 'valid+token' }]);
});
