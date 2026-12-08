import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Engine } from '../src/engine.js';
import { Roster } from '../src/roster.js';
import { parseCommand, isStartPhrase } from '../src/commands.js';

const rosterData = JSON.parse(readFileSync(new URL('./fixtures/roster.json', import.meta.url)));
const make = (opts = {}) => new Engine({ roster: new Roster(rosterData), botName: 'Standup Bot', ...opts });

const goneNames = (e) => e.view().teams.flatMap((t) => t.people.filter((p) => p.gone).map((p) => p.name));
const crowned = (e, now) => e.view(now).teams.flatMap((t) => t.people.filter((p) => p.current).map((p) => p.name));
const say = (e, text, sender = 'Kat Minor', now = Date.now()) => e.handleChat({ senderName: sender, text }, now);

// ---- who is on the call ----

test('only people on the roster are shown; notetakers and strangers are ignored', () => {
  const e = make();
  e.join({ uuid: '1', name: 'Kathryn Minor' });
  e.join({ uuid: '2', name: "Kat's Fathom Notetaker" });
  e.join({ uuid: '3', name: 'Sybill' });
  e.join({ uuid: '4', name: 'Random Visitor' });
  const names = e.view().teams.flatMap((t) => t.people.map((p) => p.name));
  assert.deepEqual(names, ['Kat']);
  assert.equal(e.view().total, 1);
});

test('lookalike names land on the right person', () => {
  const e = make();
  for (const [i, n] of ['Jenn Carter', 'Jenny Alder', 'Kat M', 'Kathy Fox', 'Sid Archer', 'Sidney Lane', 'Nate Ross', 'Nate Moore'].entries()) {
    e.join({ uuid: String(i), name: n });
  }
  const byTeam = Object.fromEntries(e.view().teams.map((t) => [t.name, t.people.map((p) => p.name)]));
  assert.deepEqual(byTeam.Marketing, ['Jenn']);
  assert.deepEqual(byTeam.RevOps, ['Jenny']); // Jenny moved to RevOps
  assert.deepEqual(byTeam.Sales, ['Kathy']);
  assert.deepEqual(byTeam.EPD, ['Kat', 'Nate R', 'Sid', 'Sidney']);
  assert.deepEqual(byTeam.Leadership, ['Nate M']);
});

test('real-world Zoom names: legal names, nicknames, aliases, strangers, bare ambiguous names', () => {
  const r = new Roster(rosterData);
  const who = (n) => r.matchDisplayName(n)?.name ?? null;
  assert.equal(who('Kathryn Minor'), 'Kat');
  assert.equal(who('Kat Minor (she/her)'), 'Kat');
  assert.equal(who('Kathryn'), 'Kat');
  assert.equal(who('Kathleen Fox'), 'Kathy');
  assert.equal(who('Kathy'), 'Kathy');
  assert.equal(who('Dee Rowe'), 'Dale');
  assert.equal(who('Z Jones'), 'Zora');
  assert.equal(who('Dexter Marsh'), 'Dex');
  assert.equal(who('Sidney Archer'), 'Sid');
  assert.equal(who('Sidney'), 'Sidney');
  assert.equal(who('Hana Hale-Grant'), 'Hana');
  assert.equal(who('Jonas Perez'), 'Jonas');
  assert.equal(who('Nate'), null); // two Nates
  assert.equal(who('Nate Moore'), 'Nate M');
  assert.equal(who('Kat Smith'), null); // right first name, wrong last name
  assert.equal(who('Jessica Carter'), null);
});

test('people are alphabetical within a team', () => {
  const e = make();
  for (const [i, n] of ['Wes', 'Arlo', 'Maya', 'Kat'].entries()) e.join({ uuid: String(i), name: n });
  assert.deepEqual(e.view().teams[0].people.map((p) => p.name), ['Arlo', 'Kat', 'Maya', 'Wes']);
});

test('late joiners are added; leavers are dropped; returners are restored', () => {
  const e = make();
  e.join({ uuid: '1', name: 'Kat' });
  say(e, 'start');
  say(e, 'Kat - gone');
  e.join({ uuid: '2', name: 'Maya' });
  assert.equal(e.view().total, 2);
  e.leave('1');
  assert.equal(e.view().total, 1);
  e.join({ uuid: '1', name: 'Kat' });
  assert.deepEqual(goneNames(e), ['Kat']);
});

// ---- the crown is a baton ----

test('talking for 2 seconds after "start" takes the crown; before "start" nothing counts', () => {
  const e = make();
  e.join({ uuid: 'k', name: 'Kathryn Minor' });
  e.heard('k', 9000, 1000, 'chit-chat');
  assert.deepEqual(crowned(e, 2000), []); // not started yet
  say(e, 'start');
  e.heard('k', 900, 10000, 'a');
  assert.deepEqual(crowned(e, 10500), []); // "ok" is not enough
  e.heard('k', 1500, 12000, 'b');
  assert.deepEqual(crowned(e, 12500), ['Kat']);
  assert.deepEqual(goneNames(e), []); // holding the crown is not the same as being crossed off
});

test('the crown stays while they are quiet, then they are crossed off after 5 seconds of silence', () => {
  const e = make();
  e.join({ uuid: 'k', name: 'Kathryn Minor' });
  e.join({ uuid: 'm', name: 'Maya Nolan' });
  say(e, 'start');
  e.heard('k', 4000, 10000, 'a');
  e.tick(13000); // 3s quiet
  assert.deepEqual(crowned(e, 13000), ['Kat']);
  assert.deepEqual(goneNames(e), []);
  e.tick(15100); // 5s quiet
  assert.deepEqual(goneNames(e), ['Kat']);
  assert.deepEqual(crowned(e, 15100), []);
});

test('when somebody else talks for 3 seconds they get the crown and the previous speaker is crossed off', () => {
  const e = make();
  e.join({ uuid: 'k', name: 'Kathryn Minor' });
  e.join({ uuid: 'm', name: 'Maya Nolan' });
  say(e, 'start');
  e.heard('k', 5000, 10000, 'a');
  e.heard('m', 1500, 20000, 'b'); // just starting: Kat keeps the crown
  assert.deepEqual(crowned(e, 20100), ['Kat']);
  assert.deepEqual(goneNames(e), []);
  e.heard('m', 3200, 22000, 'b'); // three seconds in
  assert.deepEqual(crowned(e, 22100), ['Maya']);
  assert.deepEqual(goneNames(e), ['Kat']);
});

test('a quick "yeah, nice!" does not steal the crown', () => {
  const e = make();
  e.join({ uuid: 'k', name: 'Kathryn Minor' });
  e.join({ uuid: 'm', name: 'Maya Nolan' });
  say(e, 'start');
  e.heard('k', 5000, 10000, 'a');
  e.heard('m', 900, 12000, 'x');
  e.heard('k', 4000, 15000, 'c');
  assert.deepEqual(crowned(e, 15100), ['Kat']);
  assert.deepEqual(goneNames(e), []);
});

test('scattered one-word replies spread over a long time do not add up', () => {
  const e = make();
  e.join({ uuid: 'k', name: 'Kathryn Minor' });
  say(e, 'start');
  for (const [at, ms] of [[10000, 1000], [50000, 1000], [90000, 1000]]) e.heard('k', ms, at);
  assert.deepEqual(crowned(e, 91000), []);
});

test('a caption line that is re-sent as it grows counts once, at its latest length', () => {
  const e = make();
  e.join({ uuid: 'k', name: 'Kathryn Minor' });
  say(e, 'start');
  for (const [ms, at] of [[600, 10000], [1200, 11000], [1700, 11800]]) e.heard('k', ms, at, 'line-1'); // ONE sentence: 0.6s, 1.2s, 1.7s
  assert.deepEqual(crowned(e, 12000), []); // not 3.5s
  e.heard('k', 2300, 12500, 'line-1');
  assert.deepEqual(crowned(e, 12600), ['Kat']);
});

test('someone who is already crossed off talking again does not take the crown', () => {
  const e = make();
  e.join({ uuid: 'k', name: 'Kathryn Minor' });
  e.join({ uuid: 'm', name: 'Maya Nolan' });
  say(e, 'start');
  say(e, 'Kat - gone');
  e.heard('m', 5000, 10000, 'a'); // Maya is mid-update
  e.heard('k', 4000, 16000, 'b'); // Kat chimes in, already gone
  assert.deepEqual(crowned(e, 16100), ['Maya']);
  assert.deepEqual(goneNames(e), ['Kat']);
});

test('after the daily is done, a finished person talking does not reopen their scroll', () => {
  const e = make();
  e.join({ uuid: 'k', name: 'Kathryn Minor' });
  say(e, 'start');
  e.heard('k', 4000, 10000, 'a');
  e.tick(21000); // quiet for 11s: finished
  assert.equal(e.view(21000).teams.find((t) => t.name === 'EPD').closed, true);
  e.heard('k', 5000, 30000, 'b'); // keeps chatting
  assert.deepEqual(crowned(e, 30100), []);
  assert.equal(e.view(30100).teams.find((t) => t.name === 'EPD').closed, true);
});

test('going quiet for 5 seconds finishes the speaker, even while others still have to go', () => {
  const e = make();
  for (const [uuid, name] of [['k', 'Kathryn Minor'], ['m', 'Maya Nolan'], ['s', 'Sidney Lane']]) e.join({ uuid, name });
  say(e, 'start');
  e.heard('k', 5000, 10000, 'a');
  e.tick(14000);
  assert.deepEqual(goneNames(e), []);
  e.tick(15500);
  assert.deepEqual(goneNames(e), ['Kat']);
});

test('the last person going quiet finishes the daily', () => {
  const e = make();
  e.join({ uuid: 'k', name: 'Kathryn Minor' });
  e.join({ uuid: 'm', name: 'Maya Nolan' });
  say(e, 'start');
  e.heard('k', 5000, 10000, 'a');
  e.heard('m', 4000, 20000, 'b'); // Kat is crossed off by the handoff; Maya is the last
  e.tick(26000);
  assert.deepEqual(goneNames(e).sort(), ['Kat', 'Maya']);
  assert.equal(e.view(26000).allDone, true);
});

test('pause stops counting; leaving drops the crown without crossing anyone off', () => {
  const e = make();
  e.join({ uuid: 'k', name: 'Kathryn Minor' });
  e.join({ uuid: 'm', name: 'Maya Nolan' });
  say(e, 'start');
  say(e, 'pause');
  e.heard('k', 9000, 2000, 'a');
  assert.deepEqual(crowned(e, 2100), []);
  say(e, 'resume');
  e.heard('k', 9000, 20000, 'b');
  assert.deepEqual(crowned(e, 20100), ['Kat']);
  e.leave('k');
  assert.deepEqual(crowned(e, 20200), []);
  assert.deepEqual(goneNames(e), []);
});

test('unknown speakers are ignored', () => {
  const e = make();
  e.join({ uuid: 'k', name: 'Kathryn Minor' });
  say(e, 'start');
  e.heard('nobody', 9000, 1000);
  assert.deepEqual(crowned(e, 2000), []);
});

test('marking the crown holder gone by chat takes the crown off them', () => {
  const e = make();
  e.join({ uuid: 'k', name: 'Kathryn Minor' });
  say(e, 'start');
  e.heard('k', 4000, 10000, 'a');
  say(e, 'Kat - gone');
  assert.deepEqual(crowned(e, 10100), []);
  assert.deepEqual(goneNames(e), ['Kat']);
});

test('a finished team stays unrolled while its last speaker holds the crown, then rolls up', () => {
  const e = make();
  e.join({ uuid: 'k', name: 'Kathryn Minor' });
  say(e, 'start');
  e.heard('k', 4000, 10000, 'a');
  const epd = (now) => e.view(now).teams.find((t) => t.name === 'EPD');
  assert.equal(epd(11000).closed, false); // holding the crown: open
  e.tick(21000); // quiet for 11s
  assert.equal(epd(21000).allGone, true);
  assert.equal(epd(21000).closed, true);
});

// ---- chat commands ----

test('chat: mark gone / not gone, ambiguity, missing people', () => {
  const e = make();
  e.join({ uuid: '1', name: 'Nate Ross' });
  e.join({ uuid: '2', name: 'Nate Moore' });
  e.join({ uuid: '3', name: 'Sid Archer' });
  e.join({ uuid: '4', name: 'Sidney Lane' });
  assert.match(say(e, 'Nate - gone', 'x')[0], /could be Nate R or Nate M|could be Nate M or Nate R/);
  assert.match(say(e, 'Nate R - gone', 'x')[0], /Nate R is marked/);
  assert.match(say(e, 'sid - already gone', 'x')[0], /Sid is marked/);
  assert.deepEqual(goneNames(e).sort(), ['Nate R', 'Sid']);
  assert.match(say(e, 'Nate R - not gone', 'x')[0], /back on the list/);
  assert.match(say(e, 'Bruno - gone', 'x')[0], /don't see Bruno/);
  assert.match(say(e, 'Zed - gone', 'x')[0], /roster/);
});

test('the office is one person on its own team', () => {
  const e = make();
  e.join({ uuid: '9', name: 'Conf Room A' });
  assert.equal(e.view().total, 0); // unknown until someone says which one is the office
  say(e, 'Office - Conf Room A', 'Kat');
  assert.deepEqual(e.view().teams.filter((t) => t.people.length).map((t) => t.name), ['The Office']);
  say(e, 'start');
  e.heard('9', 4000, 10000, 'a');
  assert.deepEqual(crowned(e, 10100), ['The Office']);
  assert.match(say(e, 'office - gone', 'Kat')[0], /The Office is marked as gone/);
  assert.equal(e.view().allDone, true);
});

test('office can be registered before the room joins, and checked off by chat', () => {
  const e = make();
  say(e, 'Office - Boardroom', 'Kat');
  e.join({ uuid: '9', name: 'Boardroom' });
  assert.equal(e.view().total, 1);
  assert.match(say(e, 'office - gone', 'Kat')[0], /The Office is marked/);
});

test('office: a word or two of the Zoom name is enough when only one person has it', () => {
  const e = make();
  e.join({ uuid: '1', name: 'Kat Minor' });
  e.join({ uuid: '2', name: 'Maya Nolan' });
  assert.match(say(e, 'Office - Kat')[0], /"Kat Minor" is the office/);
  const view = e.view();
  assert.deepEqual(view.teams.find((t) => t.name === 'The Office').people.map((p) => p.name), ['The Office']);
  assert.deepEqual(view.teams.find((t) => t.name === 'EPD').people.map((p) => p.name), ['Maya']);
});

test('office: if two people match, the bot asks which one', () => {
  const e = make();
  e.join({ uuid: '1', name: 'Kat Minor' });
  e.join({ uuid: '2', name: 'Kat Smith' });
  assert.match(say(e, 'Office - Kat', 'x')[0], /Which one is the office, Kat Minor or Kat Smith/);
  assert.equal(e.view().teams.find((t) => t.name === 'The Office').people.length, 0);
});

test('office: pointing at a room that has not joined yet still works once they join', () => {
  const e = make();
  assert.match(say(e, 'Office - Boardroom 2')[0], /once they join/);
  e.join({ uuid: '9', name: 'Boardroom 2' });
  assert.equal(e.view().teams.find((t) => t.name === 'The Office').people.length, 1);
});

test('bot ignores its own chat messages and announces completion once', () => {
  const e = make();
  assert.deepEqual(e.handleChat({ senderName: 'Standup Bot', text: 'start' }), []);
  e.join({ uuid: '1', name: 'Kat' });
  say(e, 'start');
  say(e, 'Kat - gone');
  assert.match(e.takeDoneAnnouncement(), /everyone/);
  assert.equal(e.takeDoneAnnouncement(), null);
});

test('every team always has a scroll; a team with nobody is empty and never "all gone"', () => {
  const e = make();
  const view = e.view();
  assert.deepEqual(view.teams.map((t) => t.name), ['EPD', 'Leadership', 'RevOps', 'Marketing', 'Sales', 'Customer Success', 'The Office']);
  assert.ok(view.teams.every((t) => t.people.length === 0 && t.allGone === false));
  assert.ok(view.teams.every((t) => t.closed === true)); // nobody here: rolled up
  assert.equal(view.allDone, false);
  e.join({ uuid: '1', name: 'Kat' });
  say(e, 'start');
  say(e, 'Kat - gone');
  const after = e.view();
  assert.equal(after.teams.find((t) => t.name === 'EPD').allGone, true);
  assert.equal(after.teams.find((t) => t.name === 'Sales').allGone, false); // empty, not done
  assert.equal(after.teams.find((t) => t.name === 'Sales').closed, true);
  assert.equal(after.allDone, true);
});

test('parseCommand', () => {
  assert.deepEqual(parseCommand('  START! '), { type: 'start' });
  assert.deepEqual(parseCommand('Kat – went'), { type: 'mark', who: 'Kat', gone: true });
  assert.deepEqual(parseCommand('kat-not yet'), { type: 'mark', who: 'kat', gone: false });
  assert.deepEqual(parseCommand('Office - Conference Room-2'), { type: 'office', zoomName: 'Conference Room-2' });
  assert.equal(parseCommand('good morning everyone'), null);
  assert.equal(parseCommand('we should start soon'), null);
});

test('isStartPhrase needs the wake word and tolerates how speech-to-text hears it', () => {
  for (const ok of ['Colonel Daily, start the daily', 'kernel daily start the daily!', 'Okay Colonel Daily, please start the daily', 'colonel daily start',
    'Colonel Daley, start the daily.', 'Colonel Daley, start.', 'Colonel Daly start the daily', 'Kernel Dally, start the daily', 'Colonial Daily start the daily',
    'Colonel, start', 'Colonel start the daily', 'Colonel. Start the Daily!', 'Start the daily, Colonel', 'Hey Colonel, can you begin', 'Daily start', 'Daily, start', 'daley start']) {
    assert.equal(isStartPhrase(ok), true, ok);
  }
  for (const no of ['let us start the daily', 'start the daily', 'colonel daily is cute', 'kernel of hope, we start soon', 'the channel daily will start soon', 'the daily starts at eleven', 'the kernels start the week', 'thanks colonel daley', 'I will start my update', '']) {
    assert.equal(isStartPhrase(no), false, no);
  }
});

test('a rolled-up team with nobody opens when someone from it joins', () => {
  const e = make();
  assert.equal(e.view().teams.find((t) => t.name === 'Marketing').closed, true);
  e.join({ uuid: '1', name: 'Alma Vance' });
  assert.equal(e.view().teams.find((t) => t.name === 'Marketing').closed, false);
});

test('"Arlo - speaking" hands the crown over by hand and crosses off whoever had it', () => {
  const e = make();
  e.join({ uuid: 'k', name: 'Kathryn Minor' });
  e.join({ uuid: 'a', name: 'Arlo' });
  say(e, 'start');
  e.heard('k', 4000, 10000, 'a'); // Kat holds the crown
  assert.match(say(e, 'Arlo - speaking')[0], /Arlo has the crown/);
  assert.deepEqual(crowned(e, 11000), ['Arlo']);
  assert.deepEqual(goneNames(e), ['Kat']);
  assert.deepEqual(parseCommand('Arlo - up next'), { type: 'crown', who: 'Arlo' });
  assert.deepEqual(parseCommand('Arlo - office'), { type: 'office', zoomName: 'Arlo' });
  assert.deepEqual(parseCommand('Office - Arlo'), { type: 'office', zoomName: 'Arlo' });
  assert.deepEqual(parseCommand('Office - gone'), { type: 'mark', who: 'Office', gone: true });
  assert.deepEqual(parseCommand('Arlo - gone'), { type: 'mark', who: 'Arlo', gone: true });
});

test('handing the crown to someone who is not on the call, or before the daily starts, does nothing', () => {
  const e = make();
  e.join({ uuid: 'k', name: 'Kathryn Minor' });
  assert.deepEqual(say(e, 'Kat - speaking'), []); // not started
  say(e, 'start');
  assert.match(say(e, 'Bruno - speaking')[0], /don't see Bruno/);
});

test('"Arlo - office" works like the other commands (name first)', () => {
  const e = make();
  e.join({ uuid: 'a', name: 'Arlo' });
  e.join({ uuid: 'k', name: 'Kathryn Minor' });
  assert.match(say(e, 'Arlo - office')[0], /"Arlo" is the office/);
  assert.deepEqual(e.view().teams.find((t) => t.name === 'The Office').people.map((p) => p.name), ['The Office']);
  assert.deepEqual(e.view().teams.find((t) => t.name === 'EPD').people.map((p) => p.name), ['Kat']);
});

test('a first name shared by two people on the roster asks for the full name, even if only one is on the call', () => {
  const e = make();
  e.join({ uuid: '1', name: 'Nate Moore' }); // Nate Ross is not here
  say(e, 'start');
  const reply = say(e, 'Nate - office', 'Bruno')[0];
  assert.match(reply, /could be .*Nate M.*Nate R|could be .*Nate R.*Nate M/);
  assert.match(reply, /Nate Moore - office/);
  assert.equal(e.view().teams.find((t) => t.name === 'The Office').people.length, 0); // nothing changed
  assert.match(say(e, 'Nate - gone', 'Bruno')[0], /exact name/);
  assert.deepEqual(goneNames(e), []);
  assert.match(say(e, 'Nate Moore - office', 'Bruno')[0], /"Nate Moore" is the office/); // the full name works
});

test('"Sidney - office" with both Sidneys on the call asks which one', () => {
  const e = make();
  e.join({ uuid: '1', name: 'Sidney Lane' });
  e.join({ uuid: '2', name: 'Sidney Archer' });
  assert.match(say(e, 'Sidney - office', 'x')[0], /Which one is the office, Sidney Lane or Sidney Archer/);
  assert.match(say(e, 'Sidney Archer - office', 'x')[0], /"Sidney Archer" is the office/);
});

test('changing the office when there already is one asks first; yes (or repeating it) confirms; silence cancels', () => {
  const e = make();
  e.join({ uuid: 'a', name: 'Arlo Mills' });
  e.join({ uuid: 'n', name: 'Nate Moore' });
  e.join({ uuid: 'k', name: 'Kathryn Minor' });
  const office = () => e.view().teams.find((t) => t.name === 'The Office').people.length;
  assert.match(say(e, 'Arlo - office', 'x', 0)[0], /"Arlo Mills" is the office/);
  const ask = e.handleChat({ senderName: 'Bruno', text: 'Nate Moore - office' }, 1000);
  assert.match(ask[0], /Arlo Mills is already the office\. Switch to "Nate Moore"\?/);
  assert.equal(office(), 1); // still Arlo, Nate is still an ordinary person
  assert.deepEqual(e.view().teams.find((t) => t.name === 'Leadership').people.map((p) => p.name), ['Nate M']);
  assert.match(e.handleChat({ senderName: 'Bruno', text: 'yes' }, 5000)[0], /"Nate Moore" is the office/);
  assert.deepEqual(e.view().teams.find((t) => t.name === 'Leadership').people.map((p) => p.name), []); // Nate is the office now
  assert.deepEqual(e.view().teams.find((t) => t.name === 'EPD').people.map((p) => p.name), ['Arlo', 'Kat']); // Arlo is back to normal

  // repeating the command confirms too
  assert.match(e.handleChat({ senderName: 'x', text: 'Arlo - office' }, 10000)[0], /already the office/);
  assert.match(e.handleChat({ senderName: 'x', text: 'Arlo - office' }, 12000)[0], /"Arlo Mills" is the office/);

  // a "yes" with nothing pending, or too late, does nothing
  assert.deepEqual(e.handleChat({ senderName: 'x', text: 'yes' }, 13000), []);
  e.handleChat({ senderName: 'x', text: 'Nate Moore - office' }, 20000);
  assert.deepEqual(e.handleChat({ senderName: 'x', text: 'yes' }, 20000 + 61000), []);
});

test('re-designating the same office, or replacing one that has left the call, needs no confirmation', () => {
  const e = make();
  e.join({ uuid: 'a', name: 'Arlo Mills' });
  e.join({ uuid: 'n', name: 'Nate Moore' });
  assert.match(say(e, 'Arlo - office')[0], /is the office/);
  assert.match(say(e, 'Arlo - office')[0], /is the office/); // same one again: fine
  e.leave('a');
  assert.match(say(e, 'Nate Moore - office')[0], /"Nate Moore" is the office/); // old office is gone: no question
});

test('chat commands know every way the roster knows someone (nickname, full name, initial)', () => {
  const e = make();
  e.join({ uuid: 'k', name: 'Kathryn Minor' });
  e.join({ uuid: 'n', name: 'Nathaniel Ross' });
  say(e, 'start');
  for (const typed of ['Nate R', 'Nathaniel', 'Nathaniel R', 'Nathaniel Ross', 'Nate Ross']) {
    assert.deepEqual(say(e, `${typed} - gone`), ['Nate R is marked as gone.'], typed);
    assert.deepEqual(say(e, `${typed} - not yet`), ['Nate R is back on the list.'], typed);
  }
  assert.match(say(e, 'Nate - gone')[0], /"Nate" could be Nate R or Nate M/); // a bare Nate is still one of the two
  assert.match(say(e, 'Nathaniel - speaking')[0], /Nate R has the crown/);
});

test('"could be X or Y" in the office message gives one of those people as the example, never an unrelated one', () => {
  const e = make();
  e.join({ uuid: 'k', name: 'Kathryn Minor' });
  e.join({ uuid: 'x', name: 'Somebody Else' }); // not on the roster
  say(e, 'start');
  const msg = say(e, 'Nate - office')[0];
  assert.equal(msg, '"Nate" could be Nate R or Nate M. Please use the full Zoom name, like "Nate R - office".');
  assert.match(say(e, 'Nate R - office')[0], /once they join/); // no one in the office goes by "it"
});
