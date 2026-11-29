
'use strict';

const auth = require('../src/qts-auth');
const verifyQtsAdmin = auth.verifyQtsAdmin;

auth.verifyQtsAdmin = req => verifyQtsAdmin(req, {
  readPort: async () => 443,
  authenticate: async (_, { user, sid }) => {
    const admin = user === 'administrator' && sid === 'admin-session';
    const member = user === 'member' && sid === 'member-session';
    return '<QDocRoot><authPassed>' + Number(admin || member) + '</authPassed><isAdmin>' +
      Number(admin) + '</isAdmin></QDocRoot>';
  }
});
