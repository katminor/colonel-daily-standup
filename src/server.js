import http from 'node:http';
import { createHash, timingSafeEqual } from 'node:crypto';
import { readFileSync, readdirSync, existsSync, statSync } from 'node:fs';
import { extname, join, normalize, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

import { config } from './config.js';
import { Roster } from './roster.js';
import { Store } from './rotation.js';
import { AttendeeClient, verifySignature } from './attendee.js';
import { SessionManager } from './session.js';
import { dueToLaunch, nextLaunch, localParts } from './scheduler.js';

const root = fileURLToPath(new URL('..', import.meta.url));
const readJson = (p) => JSON.parse(readFileSync(join(root, p), 'utf8'));

const kernelDir = join(root, 'assets', 'kernels');
const kernels = {
  list: () => (existsSync(kernelDir) ? readdirSync(kernelDir).filter((f) => /\.(png|jpe?g)$/i.test(f)).sort() : []),
  read: (name) => readFileSync(join(kernelDir, name)),
};

const avatarPath = join(root, 'assets', 'avatar.jpg');
const avatar = { read: () => (existsSync(avatarPath) ? readFileSync(avatarPath) : null) };

const store = new Store(join(root, 'data', 'state.json'));
const manager = new SessionManager({
  roster: new Roster(readJson('data/roster.json')),
  store,
  previousNames: new Store(join(root, 'data', 'previous-names.json')), // for Kat's reference only, see README
  phrases: readJson('data/phrases.json'),
  attendee: new AttendeeClient({ baseUrl: config.attendeeBaseUrl, apiKey: config.attendeeApiKey }),
  config,
  kernels,
  avatar,
});

setInterval(() => manager.tick().catch((e) => console.error(e)), 250);

// ---- schedule ----
function scheduleStatus() {
  const paused = store.get('schedulePaused', false);
  const skipDate = store.get('skipDate', null);
  const lastLaunchDate = store.get('lastLaunchDate', null);
  const schedule = { days: config.dailyDays, time: config.dailyTime, timeZone: config.timezone, leadMinutes: config.joinLeadMinutes };
  const ready = config.autoJoin && Boolean(config.meetingUrl) && Boolean(config.publicBaseUrl) && Boolean(config.attendeeApiKey);
  return {
    autoJoin: config.autoJoin, linkSet: Boolean(config.meetingUrl), paused, skipDate, lastLaunchDate,
    today: localParts(new Date(), config.timezone).dateKey,
    willJoin: ready && !paused,
    next: ready && !paused ? nextLaunch({ now: new Date(), ...schedule, lastLaunchDate, skipDate }) : null,
    ...schedule,
  };
}

setInterval(async () => {
  if (!config.autoJoin || !config.meetingUrl || !config.publicBaseUrl || !config.attendeeApiKey) return;
  const due = dueToLaunch({
    now: new Date(), days: config.dailyDays, time: config.dailyTime, timeZone: config.timezone,
    leadMinutes: config.joinLeadMinutes, lastLaunchDate: store.get('lastLaunchDate', null),
    paused: store.get('schedulePaused', false), skipDate: store.get('skipDate', null), // set with `npm run pause` / `npm run skip-today`
  });
  if (!due) return;
  store.set('lastLaunchDate', due);
  try {
    await manager.launch(config.meetingUrl);
  } catch (err) {
    console.error(`[schedule] launch failed: ${err.message}`);
  }
}, 30000);

// ---- http ----
const MIME = { '.ttf': 'font/ttf', '.otf': 'font/otf', '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp', '.svg': 'image/svg+xml' };

function serveFile(res, baseDir, relPath) {
  const full = resolve(baseDir, normalize(decodeURIComponent(relPath)).replace(/^([/\\])+/, ''));
  if (!full.startsWith(baseDir + sep) || !existsSync(full) || !statSync(full).isFile()) {
    res.writeHead(404).end('Not found');
    return;
  }
  res.writeHead(200, { 'Content-Type': MIME[extname(full).toLowerCase()] ?? 'application/octet-stream', 'Cache-Control': 'no-cache' });
  res.end(readFileSync(full));
}

async function readBody(req) {
  const chunks = [];
  for await (const c of req) chunks.push(c);
  const text = Buffer.concat(chunks).toString('utf8');
  return text ? JSON.parse(text) : {};
}

const json = (res, status, body) => res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }).end(JSON.stringify(body));
// Compare hashes of the two values in constant time, so the check takes the same time however much of the token matches.
const sameSecret = (a, b) => timingSafeEqual(createHash('sha256').update(String(a)).digest(), createHash('sha256').update(String(b)).digest());
const isAdmin = (req) => Boolean(config.adminToken) && sameSecret(req.headers.authorization ?? '', `Bearer ${config.adminToken}`);

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  try {
    if (req.method === 'GET' && url.pathname === '/overlay') return serveFile(res, join(root, 'public'), 'overlay.html');
    if (req.method === 'GET' && url.pathname.startsWith('/assets/')) return serveFile(res, join(root, 'assets'), url.pathname.slice('/assets/'.length));
    if (req.method === 'GET' && url.pathname === '/state') return json(res, 200, manager.snapshot());

    if (req.method === 'POST' && url.pathname === '/webhooks/attendee') {
      if (!config.attendeeWebhookSecret) return json(res, 503, { error: 'webhook secret not configured' }); // never act on unsigned events
      const payload = await readBody(req);
      if (!verifySignature(payload, req.headers['x-webhook-signature'], config.attendeeWebhookSecret)) {
        return json(res, 400, { error: 'bad signature' });
      }
      json(res, 200, { ok: true }); // answer fast; Attendee retries after 10s
      manager.handleWebhook(payload).catch((e) => console.error('[webhook]', e));
      return;
    }

    if (req.method === 'POST' && url.pathname === '/admin/join') {
      if (!isAdmin(req)) return json(res, 401, { error: 'unauthorized' });
      const { meetingUrl } = await readBody(req);
      if (!meetingUrl) return json(res, 400, { error: 'meetingUrl required' });
      if (!config.publicBaseUrl) return json(res, 400, { error: 'PUBLIC_BASE_URL is not set' });
      const bot = await manager.launch(meetingUrl);
      return json(res, 200, { botId: bot.id });
    }
    if (url.pathname === '/admin/schedule') {
      if (!isAdmin(req)) return json(res, 401, { error: 'unauthorized' });
      if (req.method === 'POST') {
        const body = await readBody(req);
        if (typeof body.paused === 'boolean') store.set('schedulePaused', body.paused);
        if (body.skipToday === true) store.set('skipDate', localParts(new Date(), config.timezone).dateKey);
        if (body.skipToday === false) store.set('skipDate', null);
        console.log(`[schedule] ${JSON.stringify(body)} -> paused=${store.get('schedulePaused', false)} skipDate=${store.get('skipDate', null)}`);
      }
      return json(res, 200, scheduleStatus());
    }
    if (req.method === 'POST' && url.pathname === '/admin/leave') {
      if (!isAdmin(req)) return json(res, 401, { error: 'unauthorized' });
      await manager.leave();
      return json(res, 200, { ok: true });
    }

    res.writeHead(404).end('Not found');
  } catch (err) {
    console.error(err);
    json(res, 500, { error: err.message });
  }
});

if (!config.attendeeWebhookSecret) console.warn('WARNING: ATTENDEE_WEBHOOK_SECRET is not set. Webhooks from Attendee will be refused until it is.');

server.listen(config.port, () => {
  console.log(`Standup bot listening on http://localhost:${config.port}`);
  console.log(`  overlay:  http://localhost:${config.port}/overlay`);
  console.log(`  kernel images: ${kernels.list().length}`);
  console.log(`  schedule: ${store.get('schedulePaused', false) ? 'PAUSED (npm run resume to turn back on)' : config.autoJoin ? 'on' : 'off (AUTO_JOIN=0)'}`);
});
