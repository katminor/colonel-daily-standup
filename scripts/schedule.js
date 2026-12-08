// Usage:  npm run pause | resume | skip-today | unskip | schedule-status      (the server must be running)
// Turns the automatic Tue/Wed/Thu join off and on without editing .env or restarting anything.
import '../src/config.js';

const action = process.argv[2];
const bodies = {
  pause: { paused: true },
  resume: { paused: false },
  'skip-today': { skipToday: true },
  unskip: { skipToday: false },
  status: null,
};
if (!(action in bodies)) {
  console.error('Usage: npm run pause | resume | skip-today | unskip | schedule-status');
  process.exit(1);
}

const base = `http://localhost:${process.env.PORT ?? 3000}`;
let res;
try {
  res = await fetch(`${base}/admin/schedule`, {
    method: bodies[action] ? 'POST' : 'GET',
    headers: { Authorization: `Bearer ${process.env.ADMIN_TOKEN}`, 'Content-Type': 'application/json' },
    body: bodies[action] ? JSON.stringify(bodies[action]) : undefined,
  });
} catch {
  console.error(`Could not reach the bot's server at ${base}. Is it running?`);
  process.exit(1);
}
if (!res.ok) {
  console.error(`${res.status} ${await res.text()}`);
  process.exit(1);
}

const s = await res.json();
const when = `${s.days.join('/')} at ${s.time} ${s.timeZone}, ${s.leadMinutes} min early`;
console.log(s.paused ? 'Schedule: PAUSED. The bot will not join by itself until you run: npm run resume' : 'Schedule: running');
if (!s.autoJoin) console.log('  (AUTO_JOIN=0 in .env, so it will not join by itself either way)');
if (!s.linkSet) console.log('  (MEETING_URL is empty in .env, so there is nothing to join)');
if (s.skipDate) console.log(`  Skipping ${s.skipDate}${s.skipDate === s.today ? ' (today)' : ''}`);
console.log(`  Pattern: ${when}`);
console.log(s.next ? `  Next automatic join: ${s.next.weekday} ${s.next.dateKey} at ${s.next.at}` : '  Next automatic join: none');
if (s.lastLaunchDate) console.log(`  Last automatic join: ${s.lastLaunchDate}`);
