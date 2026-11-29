
'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');

const periods = [
  { setting: 'dailyRetention', prefix: 'Taeglich', limit: 30, key: day => day },
  { setting: 'weeklyRetention', prefix: 'Woechentlich', limit: 12, key: monday },
  { setting: 'monthlyRetention', prefix: 'Monatlich', limit: 12, key: day => day.slice(0, 7) },
  { setting: 'yearlyRetention', prefix: 'Jaehrlich', limit: 5, key: day => day.slice(0, 4) }
];
const stampPattern = '([0-9]{4}-[0-9]{2}-[0-9]{2})_([01][0-9]|2[0-3])-[0-5][0-9]';
const archiveName = new RegExp('^Bitwarden_(' + periods.map(period => period.prefix).join('|') + ')_' + stampPattern + '\\.kdbx$');
const legacyName = new RegExp('^Bitwarden_' + stampPattern + '(?:-[0-9]{2})?\\.kdbx$');

function monday(day) {
  // Rechne mit den Kalendertagen des NAS. UTC dient hier nur als Kalender ohne Sommerzeitwechsel.
  const date = new Date(day + 'T00:00:00Z');
  date.setUTCDate(date.getUTCDate() - (date.getUTCDay() + 6) % 7);
  return date.toISOString().slice(0, 10);
}

function dateStamp(now) {
  const pad = number => String(number).padStart(2, '0');
  return [now.getFullYear(), pad(now.getMonth() + 1), pad(now.getDate())].join('-') + '_' +
    [pad(now.getHours()), pad(now.getMinutes())].join('-');
}

function archiveIndex() {
  return Object.fromEntries([...periods.map(period => [period.prefix, []]), ['legacy', []]]);
}

async function archives(dir) {
  const index = archiveIndex();
  for (const entry of await fs.readdir(dir, { withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const match = archiveName.exec(entry.name);
    if (match) {
      const [, prefix, day] = match;
      const date = new Date(day + 'T00:00:00Z');
      if (Number.isFinite(+date) && date.toISOString().slice(0, 10) === day) index[prefix].push({ name: entry.name, day });
    } else if (legacyName.test(entry.name)) {
      index.legacy.push(entry.name);
    }
  }
  return index;
}

function dueArchives(index, now) {
  const stamp = dateStamp(now);
  const day = stamp.slice(0, 10);
  return periods.filter(({ prefix, key }) => {
    const current = key(day);
    return !index[prefix].some(entry => key(entry.day) === current);
  }).map(({ prefix }) => 'Bitwarden_' + prefix + '_' + stamp + '.kdbx');
}

function validRetention(value) {
  return Number.isInteger(value) && value >= 1 && value <= 3650;
}

async function rotate(dir, config) {
  const index = await archives(dir);
  for (const { prefix, setting, limit } of periods) {
    const newestFirst = index[prefix].map(entry => entry.name).sort().reverse();
    const keep = validRetention(config[setting]) ? config[setting] : limit;
    for (const name of newestFirst.slice(keep)) {
      await fs.unlink(path.join(dir, name));
    }
  }
}

module.exports = { archiveIndex, archives, dueArchives, periods, rotate, validRetention };
