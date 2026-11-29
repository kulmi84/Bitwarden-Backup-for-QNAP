
'use strict';

function ready(profile) {
  return ['clientId', 'clientSecret', 'masterPassword', 'kdbxPassword'].every(key => Boolean(profile.secrets[key]));
}

function localDay(now) {
  const pad = value => String(value).padStart(2, '0');
  return [now.getFullYear(), pad(now.getMonth() + 1), pad(now.getDate())].join('-');
}

function nextRun(profile, now = new Date()) {
  if (!profile.enabled || !ready(profile)) return null;
  const [hour, minute] = profile.schedule.split(':').map(Number);
  for (let day = 0; day < 3; day++) {
    const next = new Date(now.getFullYear(), now.getMonth(), now.getDate() + day, hour, minute);
    if (next > now && next.getHours() === hour && next.getMinutes() === minute) return next.toISOString();
  }
  return null;
}

function scheduledToday(profile, state, now) {
  if (!profile.enabled || !ready(profile)) return false;
  if (state?.day === localDay(now)) return state.pending === true;
  const [hour, minute] = profile.schedule.split(':').map(Number);
  return now.getHours() === hour && now.getMinutes() === minute;
}

module.exports = { localDay, nextRun, ready, scheduledToday };
