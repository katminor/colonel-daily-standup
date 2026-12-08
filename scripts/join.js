// Usage: npm run join -- "<zoom meeting url>"   (the server must already be running)
import '../src/config.js';

const meetingUrl = process.argv[2];
if (!meetingUrl) {
  console.error('Usage: npm run join -- "<zoom meeting url>"');
  process.exit(1);
}
const base = `http://localhost:${process.env.PORT ?? 3000}`;
const res = await fetch(`${base}/admin/join`, {
  method: 'POST',
  headers: { Authorization: `Bearer ${process.env.ADMIN_TOKEN}`, 'Content-Type': 'application/json' },
  body: JSON.stringify({ meetingUrl }),
});
console.log(res.status, await res.text());
