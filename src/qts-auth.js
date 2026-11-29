
'use strict';

const { execFile } = require('node:child_process');
const https = require('node:https');
const { promisify } = require('node:util');
const { DOMParser } = require('@xmldom/xmldom');

const exec = promisify(execFile);

async function qtsHttpsPort() {
  const { stdout } = await exec('/sbin/getcfg', ['System', 'SSL Port', '-d', '443', '-f', '/etc/config/uLinux.conf'],
    { timeout: 2000, maxBuffer: 1024 });
  const number = stdout.trim();
  if (!/^[0-9]{1,5}$/.test(number) || +number < 1 || +number > 65535) throw new Error('Invalid QTS management port');
  return +number;
}

function qtsCookie(header, name) {
  const values = (header || '').split(';').map(value => value.trim()).filter(value => value.startsWith(name + '='));
  if (values.length !== 1) return '';
  try {
    const value = decodeURIComponent(values[0].slice(name.length + 1));
    return value.length <= 2048 && !/[\x00-\x1f\x7f]/.test(value) ? value : '';
  } catch { return ''; }
}

function qtsAdminResponse(xml) {
  if (/<!DOCTYPE/i.test(xml)) return false;
  let malformed = false;
  const parser = new DOMParser({ errorHandler: () => { malformed = true; } });
  const root = parser.parseFromString(xml, 'application/xml').documentElement;
  if (malformed || root?.tagName !== 'QDocRoot') return false;
  const fields = Array.from(root.childNodes).filter(node => node.nodeType === 1);
  return ['authPassed', 'isAdmin'].every(name => {
    const matching = fields.filter(field => field.tagName === name);
    if (matching.length !== 1) return false;
    const field = matching[0];
    return Array.from(field.childNodes).every(node => node.nodeType === 3 || node.nodeType === 4) &&
      field.textContent.trim() === '1';
  });
}

function postAuth(port, fields) {
  const body = new URLSearchParams(fields).toString();
  return new Promise((resolve, reject) => {
    const request = https.request({
      // This connects only to the NAS management listener. QTS may use its own
      // certificate without a loopback SAN. Never forward this request to a redirect.
      hostname: '127.0.0.1', port, path: '/cgi-bin/authLogin.cgi', method: 'POST',
      agent: false, rejectUnauthorized: false, signal: AbortSignal.timeout(4000),
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'Content-Length': Buffer.byteLength(body) }
    }, response => {
      response.on('error', reject);
      if (response.statusCode !== 200) {
        response.resume();
        reject(new Error('QTS authentication endpoint unavailable'));
        return;
      }
      let length = 0;
      const chunks = [];
      response.on('data', chunk => {
        length += chunk.length;
        if (length > 32768) response.destroy(new Error('Oversized QTS authentication response'));
        else chunks.push(chunk);
      });
      response.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    });
    request.on('error', reject);
    request.end(body);
  });
}

async function verifyQtsAdmin(req, { readPort = qtsHttpsPort, authenticate = postAuth } = {}) {
  const header = req.headers.cookie;
  const user = qtsCookie(header, 'NAS_USER');
  const qtoken = qtsCookie(header, 'qtoken');
  const sid = qtsCookie(header, 'NAS_SID');
  if (!user || (!qtoken && !sid)) return false;
  const port = await readPort();
  if (sid && qtsAdminResponse(await authenticate(port, { user, sid }))) return true;
  return Boolean(qtoken) && qtsAdminResponse(await authenticate(port, { user, qtoken }));
}

module.exports = { verifyQtsAdmin };
