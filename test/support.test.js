import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store, pickFromBag } from '../src/rotation.js';
import { dueToLaunch, nextLaunch } from '../src/scheduler.js';
import { signPayload, verifySignature } from '../src/attendee.js';

test('shuffle bag uses everything once before repeating, and survives a restart', () => {
  const path = join(mkdtempSync(join(tmpdir(), 'bag-')), 'state.json');
  const items = ['a.png', 'b.png', 'c.png'];
  const first = [0, 1].map(() => pickFromBag(new Store(path), 'kernels', items));
  const third = pickFromBag(new Store(path), 'kernels', items);
  assert.deepEqual([...first, third].sort(), items);
  const fourth = pickFromBag(new Store(path), 'kernels', items);
  assert.notEqual(fourth, third);
});

test('bag handles empty lists and removed files', () => {
  const store = new Store(join(mkdtempSync(join(tmpdir(), 'bag-')), 'state.json'));
  assert.equal(pickFromBag(store, 'x', []), null);
  pickFromBag(store, 'x', ['a', 'b']);
  assert.ok(['a', 'b'].includes(pickFromBag(store, 'x', ['a', 'b', 'c'])));
});

const cfg = { days: ['tue', 'wed', 'thu'], time: '09:30', timeZone: 'America/New_York', leadMinutes: 5 };

test('scheduler launches in the window on meeting days, once per day', () => {
  // Tue 2026-10-13 09:26 New York (EDT = UTC-4) -> 13:26Z
  assert.equal(dueToLaunch({ ...cfg, now: new Date('2026-10-13T13:26:00Z'), lastLaunchDate: null }), '2026-10-13');
  assert.equal(dueToLaunch({ ...cfg, now: new Date('2026-10-13T13:20:00Z'), lastLaunchDate: null }), null); // too early
  assert.equal(dueToLaunch({ ...cfg, now: new Date('2026-10-13T13:26:00Z'), lastLaunchDate: '2026-10-13' }), null);
  assert.equal(dueToLaunch({ ...cfg, now: new Date('2026-10-13T14:10:00Z'), lastLaunchDate: null }), null); // too late
  assert.equal(dueToLaunch({ ...cfg, now: new Date('2026-10-12T13:26:00Z'), lastLaunchDate: null }), null); // Monday
});

test('webhook signature round-trips and rejects tampering', () => {
  const secret = Buffer.from('shh-its-a-secret').toString('base64');
  const payload = { b: 1, a: { d: 2, c: [3, { z: 1, y: 2 }] } };
  const sig = signPayload(payload, secret);
  assert.equal(verifySignature(payload, sig, secret), true);
  assert.equal(verifySignature({ ...payload, b: 2 }, sig, secret), false);
  assert.equal(verifySignature(payload, undefined, secret), false);
  assert.equal(verifySignature(payload, undefined, ''), false); // no secret configured: nothing is trusted
  assert.equal(verifySignature(payload, sig, ''), false);
});

test('pause and skip-today stop the schedule without touching other days', () => {
  const tue = new Date('2026-10-13T13:26:00Z'); // Tue 09:26 New York
  assert.equal(dueToLaunch({ ...cfg, now: tue, lastLaunchDate: null, paused: true }), null);
  assert.equal(dueToLaunch({ ...cfg, now: tue, lastLaunchDate: null, skipDate: '2026-10-13' }), null);
  assert.equal(dueToLaunch({ ...cfg, now: tue, lastLaunchDate: null, skipDate: '2026-10-12' }), '2026-10-13'); // an old skip does nothing
  assert.equal(dueToLaunch({ ...cfg, now: new Date('2026-10-14T13:26:00Z'), lastLaunchDate: null, skipDate: '2026-10-13' }), '2026-10-14');
});

test('nextLaunch finds the next meeting day, honouring skip and today\'s window', () => {
  const next = (now, extra = {}) => nextLaunch({ ...cfg, now: new Date(now), ...extra });
  assert.deepEqual(next('2026-10-13T11:00:00Z'), { weekday: 'tue', dateKey: '2026-10-13', at: '09:25' }); // before today's window
  assert.equal(next('2026-10-13T15:00:00Z').dateKey, '2026-10-14'); // today's window has passed
  assert.equal(next('2026-10-13T11:00:00Z', { skipDate: '2026-10-13' }).dateKey, '2026-10-14');
  assert.equal(next('2026-10-13T11:00:00Z', { lastLaunchDate: '2026-10-13' }).dateKey, '2026-10-14');
  assert.equal(next('2026-10-16T14:00:00Z').dateKey, '2026-10-20'); // Friday -> next Tuesday
});
