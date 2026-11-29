
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { randomBytes, scryptSync, timingSafeEqual } = require('node:crypto');
const { atomicJson, dataDir, qnapMode, readJson } = require('./config');

const authFile = path.join(dataDir, 'admin.json');
const setupFile = path.join(dataDir, 'setup.json');
const cookieName = qnapMode ? '__Host-BitwardenBackup' : 'BitwardenBackupLocal';
const sessionSeconds = 2 * 60 * 60;
const sessions = new Map();
let rejected = 0;
let retryAfter = 0;

function equals(a, b) {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}

function generateSetupToken() {
  if (readJson(authFile)) throw new Error('Die Weboberfläche ist bereits eingerichtet.');
  const token = randomBytes(32).toString('hex');
  atomicJson(setupFile, { token, expires: Date.now() + 30 * 60000 });
  return token;
}

function sessionId(req) {
  const cookie = (req.headers.cookie || '').split(';').map(value => value.trim())
    .find(value => value.startsWith(cookieName + '='));
  return cookie?.slice(cookieName.length + 1);
}

function signedIn(req) {
  return (sessions.get(sessionId(req)) || 0) > Date.now();
}

function setCookie(res, token, lifetime) {
  res.setHeader('Set-Cookie', cookieName + '=' + token +
    '; Path=/; HttpOnly; SameSite=Strict; Max-Age=' + lifetime + (qnapMode ? '; Secure' : ''));
}

function authorize(req, res, input, setup) {
  if (Date.now() < retryAfter) return 429;
  const password = typeof input.password === 'string' ? input.password : '';
  if (password.length < 14 || password.length > 256) return 400;
  const existing = readJson(authFile);
  if (setup && existing) return 409;
  if (!setup && !existing) return 401;
  if (setup) {
    const pending = readJson(setupFile);
    if (!pending || Date.now() > pending.expires || typeof input.token !== 'string' ||
        !equals(input.token.trim().toLowerCase(), pending.token)) return reject();
    const salt = randomBytes(16).toString('hex');
    const verifier = scryptSync(password, salt, 32).toString('hex');
    atomicJson(authFile, { salt, verifier });
    fs.rmSync(setupFile, { force: true });
  } else if (!equals(scryptSync(password, existing.salt, 32).toString('hex'), existing.verifier)) {
    return reject();
  }
  rejected = 0;
  retryAfter = 0;
  for (const [token, expires] of sessions) {
    if (expires <= Date.now()) sessions.delete(token);
  }
  sessions.delete(sessionId(req));
  if (sessions.size >= 64) sessions.delete(sessions.keys().next().value);
  const token = randomBytes(32).toString('hex');
  sessions.set(token, Date.now() + sessionSeconds * 1000);
  setCookie(res, token, sessionSeconds);
  return 200;
}

function reject() {
  rejected++;
  retryAfter = Date.now() + Math.min(60000, 500 * 2 ** Math.min(rejected, 7));
  return 401;
}

function logout(req, res) {
  sessions.delete(sessionId(req));
  setCookie(res, '', 0);
}

if (require.main === module) {
  try { console.log(generateSetupToken()); }
  catch { console.error('Einrichtungscode konnte nicht erzeugt werden.'); process.exitCode = 1; }
}

module.exports = { authorize, configured: () => Boolean(readJson(authFile)), logout, signedIn };
