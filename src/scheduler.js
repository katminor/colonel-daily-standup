// Decides when the bot should join the recurring daily (Tue/Wed/Thu by default).

const WEEKDAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];

/** Local weekday / date / minutes-since-midnight in a time zone. */
export function localParts(date, timeZone) {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-US', {
      timeZone, weekday: 'short', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
    }).formatToParts(date).map((p) => [p.type, p.value]),
  );
  return {
    weekday: parts.weekday.toLowerCase().slice(0, 3),
    dateKey: `${parts.year}-${parts.month}-${parts.day}`,
    minutes: Number(parts.hour) * 60 + Number(parts.minute),
  };
}

/**
 * Returns today's date key when it is time to launch, otherwise null.
 * Window: from (daily time - lead) until 30 minutes after the daily time (covers a server restart). Once per day.
 * `paused` stops every launch; `skipDate` ("YYYY-MM-DD") skips just that one day.
 */
export function dueToLaunch({ now, days, time, timeZone, leadMinutes, lastLaunchDate, paused = false, skipDate = null }) {
  if (paused) return null;
  const { weekday, dateKey, minutes } = localParts(now, timeZone);
  if (!days.includes(weekday) || !WEEKDAYS.includes(weekday)) return null;
  if (lastLaunchDate === dateKey || skipDate === dateKey) return null;
  const [h, m] = time.split(':').map(Number);
  const daily = h * 60 + m;
  return minutes >= daily - leadMinutes && minutes <= daily + 30 ? dateKey : null;
}

/** The next day/time the schedule would send the bot (ignoring `paused`), or null if there is none in the next 8 days. */
export function nextLaunch({ now, days, time, timeZone, leadMinutes, lastLaunchDate = null, skipDate = null }) {
  const [h, m] = time.split(':').map(Number);
  const daily = h * 60 + m;
  for (let ahead = 0; ahead <= 8; ahead++) {
    const { weekday, dateKey, minutes } = localParts(new Date(now.getTime() + ahead * 86400000), timeZone);
    if (!days.includes(weekday) || dateKey === lastLaunchDate || dateKey === skipDate) continue;
    if (ahead === 0 && minutes > daily + 30) continue; // today's window has passed
    const at = Math.max(0, daily - leadMinutes);
    return { weekday, dateKey, at: `${String(Math.floor(at / 60)).padStart(2, '0')}:${String(at % 60).padStart(2, '0')}` };
  }
  return null;
}
