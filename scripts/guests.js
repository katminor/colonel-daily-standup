// Adds silent stand-in participants to a test meeting, so the tracker has a full call to show.
//   npm run guests -- "<zoom link>" Arlo Wes Sana     add guests with these Zoom names
//   npm run guests -- --leave                           send every guest back out
import '../src/config.js';
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { AttendeeClient } from '../src/attendee.js';

const file = new URL('../data/guests.json', import.meta.url);
const attendee = new AttendeeClient({
  baseUrl: (process.env.ATTENDEE_BASE_URL ?? 'http://localhost:8000').replace(/\/$/, ''),
  apiKey: process.env.ATTENDEE_API_KEY ?? '',
});
const saved = () => (existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : []);

const [first, ...names] = process.argv.slice(2);
if (first === '--leave') {
  for (const g of saved()) {
    try { await attendee.leave(g.id); console.log('asked to leave:', g.name); } catch (e) { console.log(`${g.name}: ${e.message.slice(0, 80)}`); }
  }
  writeFileSync(file, '[]');
} else if (first && names.length) {
  const guests = saved();
  for (const name of names) {
    try {
      const bot = await attendee.createGuest({ meetingUrl: first, name });
      guests.push({ id: bot.id, name });
      console.log('added:', name, bot.id);
    } catch (e) { console.log(`${name}: ${e.message.slice(0, 160)}`); }
  }
  writeFileSync(file, JSON.stringify(guests, null, 2));
} else {
  console.log('Usage: npm run guests -- "<zoom link>" Name1 Name2 ...   |   npm run guests -- --leave');
}
