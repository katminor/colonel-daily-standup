import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SessionManager } from '../src/session.js';
import { Roster } from '../src/roster.js';
import { Store } from '../src/rotation.js';

const rosterData = JSON.parse(readFileSync(new URL('./fixtures/roster.json', import.meta.url)));
const quiet = { log() {}, warn() {}, error() {} };

function setup({ kernelNames = ['a.jpg', 'b.jpg'] } = {}) {
  const calls = [];
  const attendee = {
    createBot: async (args) => (calls.push(['createBot', args]), { id: 'bot_1' }),
    sendChat: async (id, text, to) => calls.push(to ? ['dm', text, to] : ['chat', text]),
    outputImage: async (id, img) => calls.push(['image', img.type]),
    startShare: async (id, url) => calls.push(['share', url]),
    participantEvents: async () => ({ results: [] }),
  };
  const manager = new SessionManager({
    roster: new Roster(rosterData),
    store: new Store(join(mkdtempSync(join(tmpdir(), 'sess-')), 'state.json')),
    phrases: { greetings: ['Good morning'], groupNames: ['gang'], statements: ["Let's go"] },
    attendee,
    config: { botName: 'Standup Bot', voiceStart: true, askUnknown: true, publicBaseUrl: 'https://example.test', recordingFormat: 'none', thresholdMs: 2000 },
    kernels: { list: () => kernelNames, read: () => Buffer.from('img') },
    avatar: { read: () => Buffer.from('face') },
    log: quiet,
  });
  return { manager, calls };
}

const hook = (trigger, data) => ({ bot_id: 'bot_1', trigger, data });

test('joining shows the kernel on the bot tile and greets; no screen share until "start"', async () => {
  const { manager, calls } = setup();
  await manager.launch('https://zoom.us/j/1?pwd=x');
  await manager.handleWebhook(hook('bot.state_change', { new_state: 'joined_recording' }));
  assert.deepEqual(calls.map((c) => c[0]), ['createBot', 'image', 'chat', 'chat']);
  assert.equal(calls[2][1], "Good morning, gang! Let's go."); // the greeting on its own...
  assert.match(calls[3][1], /^Bot commands:\n`Start` - Begin the daily/); // ...and the commands as the next message
  assert.match(calls[3][1], /`resume` - Resume a paused daily$/);
  assert.equal(calls.some((c) => c[0] === 'share'), false);

  await manager.handleWebhook(hook('participant_events.join_leave', { event_type: 'join', participant_uuid: 'u1', participant_name: 'Kathryn Minor' }));
  await manager.handleWebhook(hook('chat_messages.update', { sender_name: 'Kathryn Minor', text: 'start' }));
  assert.deepEqual(calls.filter((c) => c[0] === 'share'), [['share', 'https://example.test/overlay']]);
  // after the daily starts the tile switches from the Kernel to Colonel Daily's face
  assert.deepEqual(calls.filter((c) => c[0] === 'image').map((c) => c[1]), ['image/jpeg', 'image/jpeg']);
  assert.equal(calls.at(-1)[0], 'image');
});

test('greets only once even if the bot reports joining twice', async () => {
  const { manager, calls } = setup();
  await manager.launch('https://zoom.us/j/1');
  await manager.handleWebhook(hook('bot.state_change', { new_state: 'joined_not_recording' }));
  await manager.handleWebhook(hook('bot.state_change', { new_state: 'joined_recording' }));
  assert.equal(calls.filter((c) => c[0] === 'chat').length, 2); // greeting + commands, once
  assert.equal(calls.filter((c) => c[0] === 'image').length, 1);
});

test('with no kernel images the tile shows Colonel Daily', async () => {
  const { manager, calls } = setup({ kernelNames: [] });
  await manager.launch('https://zoom.us/j/1');
  await manager.handleWebhook(hook('bot.state_change', { new_state: 'joined_recording' }));
  assert.deepEqual(calls.map((c) => c[0]), ['createBot', 'image', 'chat', 'chat']);
});

test('events for some other bot are ignored', async () => {
  const { manager, calls } = setup();
  await manager.launch('https://zoom.us/j/1');
  await manager.handleWebhook({ bot_id: 'bot_other', trigger: 'bot.state_change', data: { new_state: 'joined_recording' } });
  assert.deepEqual(calls.map((c) => c[0]), ['createBot']);
});

test('saying "Colonel Daily, start the daily" starts the daily, but only before it has started', async () => {
  const { manager, calls } = setup();
  await manager.launch('https://zoom.us/j/1');
  await manager.handleWebhook(hook('bot.state_change', { new_state: 'joined_recording' }));
  await manager.handleWebhook(hook('transcript.update', { speaker_name: 'Kathryn Minor', transcription: { transcript: 'Morning everyone, how was the weekend?' } }));
  assert.equal(calls.some((c) => c[0] === 'share'), false);
  await manager.handleWebhook(hook('transcript.update', { speaker_name: 'Kathryn Minor', transcription: { transcript: 'Kernel Daily, start the daily.' } }));
  assert.equal(calls.filter((c) => c[0] === 'share').length, 1);
  assert.ok(calls.some((c) => c[0] === 'chat' && /Daily's on/.test(c[1])));
  await manager.handleWebhook(hook('transcript.update', { speaker_name: 'Kathryn Minor', transcription: { transcript: 'colonel daily start the daily' } }));
  assert.equal(calls.filter((c) => c[0] === 'share').length, 1);
});

test('voice start can be switched off, and the greeting stops mentioning it', async () => {
  const { manager, calls } = setup();
  manager.config.voiceStart = false;
  await manager.launch('https://zoom.us/j/1');
  await manager.handleWebhook(hook('bot.state_change', { new_state: 'joined_recording' }));
  assert.doesNotMatch(calls.filter((c) => c[0] === 'chat').map((c) => c[1]).join('\n'), /aloud/);
  await manager.handleWebhook(hook('transcript.update', { speaker_name: 'x', transcription: { transcript: 'colonel daily start the daily' } }));
  assert.equal(calls.some((c) => c[0] === 'share'), false);
});

test('real call: caption lines (who spoke, how long) give the crown; Zoom\'s active-speaker event is ignored', async () => {
  const { manager } = setup();
  await manager.launch('https://zoom.us/j/1');
  await manager.handleWebhook(hook('bot.state_change', { new_state: 'joined_recording' }));
  await manager.handleWebhook(hook('participant_events.join_leave', { event_type: 'join', participant_uuid: 'u1', participant_name: 'Kathryn Minor' }));
  await manager.handleWebhook(hook('chat_messages.update', { sender_name: 'Kathryn Minor', text: 'start' }));
  await manager.handleWebhook(hook('participant_events.speech_start_stop', { event_type: 'speech_start', participant_uuid: 'u1', participant_name: 'Kathryn Minor' }));
  const kat = () => manager.view().teams.find((t) => t.name === 'EPD').people[0];
  assert.equal(kat().current, false); // being the active speaker is not enough
  await manager.handleWebhook(hook('transcript.update', { speaker_uuid: 'u1', speaker_name: 'Kathryn Minor', duration_ms: 4200, transcription: { transcript: 'Um, so today I am working on the tracker' } }));
  assert.equal(kat().current, true);
  assert.equal(kat().gone, false); // crossed off when the crown moves on, not before
});

test('real call: a caption line sent again as it grows is counted once', async () => {
  const { manager } = setup();
  await manager.launch('https://zoom.us/j/1');
  await manager.handleWebhook(hook('bot.state_change', { new_state: 'joined_recording' }));
  await manager.handleWebhook(hook('participant_events.join_leave', { event_type: 'join', participant_uuid: 'u1', participant_name: 'Kathryn Minor' }));
  await manager.handleWebhook(hook('chat_messages.update', { sender_name: 'Kathryn Minor', text: 'start' }));
  const line = (ms) => hook('transcript.update', { speaker_uuid: 'u1', speaker_name: 'Kathryn Minor', timestamp_ms: 555, duration_ms: ms, transcription: { transcript: 'so today' } });
  const kat = () => manager.view().teams.find((t) => t.name === 'EPD').people[0];
  for (const ms of [600, 1200, 1700]) await manager.handleWebhook(line(ms));
  assert.equal(kat().current, false); // 1.7s of one sentence, not 3.5s
  await manager.handleWebhook(line(2300));
  assert.equal(kat().current, true);
});

test('real call: when someone else takes the crown, the previous speaker is crossed off', async () => {
  const { manager } = setup();
  await manager.launch('https://zoom.us/j/1');
  await manager.handleWebhook(hook('bot.state_change', { new_state: 'joined_recording' }));
  for (const [uuid, name] of [['u1', 'Kathryn Minor'], ['u2', 'Maya Nolan']]) {
    await manager.handleWebhook(hook('participant_events.join_leave', { event_type: 'join', participant_uuid: uuid, participant_name: name }));
  }
  await manager.handleWebhook(hook('chat_messages.update', { sender_name: 'Kathryn Minor', text: 'start' }));
  const caption = (uuid, name, at, ms) => hook('transcript.update', { speaker_uuid: uuid, speaker_name: name, timestamp_ms: at, duration_ms: ms, transcription: { transcript: 'words' } });
  await manager.handleWebhook(caption('u1', 'Kathryn Minor', 100, 5000));
  await manager.handleWebhook(caption('u2', 'Maya Nolan', 200, 3500));
  const epd = manager.view().teams.find((t) => t.name === 'EPD').people;
  assert.deepEqual(epd.map((p) => [p.name, p.gone, p.current]), [['Kat', true, false], ['Maya', false, true]]);
});

test('the greeting mixes an opener, a name for the group and a statement; a missing list is fine', async () => {
  const { manager, calls } = setup();
  manager.phrases = { greetings: ['Rise and shine'], statements: ['Small steps'] }; // no group names
  await manager.launch('https://zoom.us/j/1');
  await manager.handleWebhook(hook('bot.state_change', { new_state: 'joined_recording' }));
  assert.equal(calls.filter((c) => c[0] === 'chat')[0][1], 'Rise and shine! Small steps.');
});

test('the "daily started" and "everyone has gone" messages mix their phrase lists', async () => {
  const { manager, calls } = setup();
  manager.phrases = {
    greetings: ['Hello'], groupNames: ['gremlins'], statements: ['Go'],
    dailyStarting: ['The daily begins'], trackerPhrases: ['Summoning the tracker'],
    dailyFinishing: ['All done here'], compliments: ['Spectacular work'],
  };
  await manager.launch('https://zoom.us/j/1');
  await manager.handleWebhook(hook('bot.state_change', { new_state: 'joined_recording' }));
  await manager.handleWebhook(hook('participant_events.join_leave', { event_type: 'join', participant_uuid: 'u1', participant_name: 'Kathryn Minor' }));
  await manager.handleWebhook(hook('chat_messages.update', { sender_name: 'Kathryn Minor', text: 'start' }));
  assert.ok(calls.some((c) => c[0] === 'chat' && c[1] === 'The daily begins! Summoning the tracker.'));
  await manager.handleWebhook(hook('chat_messages.update', { sender_name: 'Kathryn Minor', text: 'Kat - gone' }));
  await manager.tick();
  assert.ok(calls.some((c) => c[0] === 'chat' && c[1] === 'All done here! Spectacular work, gremlins.'));
});

test('without the new lists the original wording is used', async () => {
  const { manager, calls } = setup();
  await manager.launch('https://zoom.us/j/1');
  await manager.handleWebhook(hook('bot.state_change', { new_state: 'joined_recording' }));
  await manager.handleWebhook(hook('chat_messages.update', { sender_name: 'Kathryn Minor', text: 'start' }));
  assert.ok(calls.some((c) => c[0] === 'chat' && c[1] === "Daily's on! Starting the tracker now."));
});

test('real call: a long caption line that arrives in one piece (no duration) still counts, estimated from its words', async () => {
  const { manager } = setup();
  await manager.launch('https://zoom.us/j/1');
  await manager.handleWebhook(hook('bot.state_change', { new_state: 'joined_recording' }));
  await manager.handleWebhook(hook('participant_events.join_leave', { event_type: 'join', participant_uuid: 'u1', participant_name: 'Kathryn Minor' }));
  await manager.handleWebhook(hook('chat_messages.update', { sender_name: 'Kathryn Minor', text: 'start' }));
  const kat = () => manager.view().teams.find((t) => t.name === 'EPD').people[0];
  await manager.handleWebhook(hook('transcript.update', { speaker_uuid: 'u1', speaker_name: 'Kathryn Minor', timestamp_ms: 1, duration_ms: 0, transcription: { transcript: 'yeah ok' } }));
  assert.equal(kat().current, false); // two words is a quick reply
  await manager.handleWebhook(hook('transcript.update', { speaker_uuid: 'u1', speaker_name: 'Kathryn Minor', timestamp_ms: 2, duration_ms: 0, transcription: { transcript: 'so today I am working on the tracker and the new greeting messages' } }));
  assert.equal(kat().current, true);
});

test('an unknown person is asked privately who they are, and recognized once they answer', async () => {
  const { manager, calls } = setup();
  await manager.launch('https://zoom.us/j/1?pwd=x');
  await manager.handleWebhook(hook('bot.state_change', { new_state: 'joined_recording' }));
  const join = (uuid, name) => manager.handleWebhook(hook('participant_events.join_leave', { event_type: 'join', participant_uuid: uuid, participant_name: name }));
  const dm = (uuid, text) => manager.handleWebhook(hook('chat_messages.update', { sender_uuid: uuid, sender_name: 'x', to: 'only_bot', text }));
  const dms = () => calls.filter((c) => c[0] === 'dm');

  await join('u9', "Sid's MacBook");
  assert.equal(dms().length, 1);
  assert.equal(dms()[0][2], 'u9'); // sent privately to that participant
  assert.match(dms()[0][1], /^Hi there! I don't recognize you/);

  await join('u9', "Sid's MacBook"); // a second join event does not ask again
  assert.equal(dms().length, 1);

  await dm('u9', 'Sid'); // Sid / Sidney Lane / Sidney Archer: ask which
  assert.match(dms()[1][1], /^Did you mean Sidney Archer or Sidney Lane\? Please reply with your first and last name/);
  await dm('u9', 'Sid Nobody'); // not on the roster
  assert.match(dms()[2][1], /^Sorry, I don't recognize that name/);
  await dm('u9', "I'm the office"); // never
  assert.match(dms()[3][1], /^Sorry, I don't recognize that name/);
  await dm('u9', 'office');
  assert.match(dms()[4][1], /^Sorry, I don't recognize that name/);
  await dm('u9', 'Sidney Lane');
  assert.equal(dms()[5][1], "Great! I'll make sure you're present in the daily.");
  assert.equal(manager.session.engine.participants.get('u9').person.full, 'Sidney Lane');
  assert.equal(calls.some((c) => c[0] === 'chat' && /recognize/.test(c[1])), false); // nothing about it in the public chat

  // a quick rejoin in the same meeting is not asked again
  await manager.handleWebhook(hook('participant_events.join_leave', { event_type: 'leave', participant_uuid: 'u9', participant_name: "Sid's MacBook" }));
  await join('u10', "Sid's MacBook");
  assert.equal(dms().length, 6);
  assert.equal(manager.session.engine.participants.get('u10').person.full, 'Sidney Lane');
});

test('a first name only is enough when it can only be one person', async () => {
  const { manager, calls } = setup();
  await manager.launch('https://zoom.us/j/1?pwd=x');
  await manager.handleWebhook(hook('bot.state_change', { new_state: 'joined_recording' }));
  await manager.handleWebhook(hook('participant_events.join_leave', { event_type: 'join', participant_uuid: 'h', participant_name: "Phone 1" }));
  await manager.handleWebhook(hook('chat_messages.update', { sender_uuid: 'h', sender_name: 'x', to: 'only_bot', text: 'hazel' }));
  assert.equal(calls.filter((c) => c[0] === 'dm').at(-1)[1], "Great! I'll make sure you're present in the daily.");
  assert.equal(manager.session.engine.participants.get('h').person.full, 'Hazel Burke');
});

test('similar first names ask which one (Kat/Kathy, Jenn/Jenny, Nate)', () => {
  const roster = new Roster(rosterData);
  const names = (t) => roster.identify(t).options?.map((p) => p.full).sort();
  assert.deepEqual(names('Kat'), ['Kathleen Fox', 'Kathryn Minor']);
  assert.deepEqual(names('Jenn'), ['Jenn Carter', 'Jenny Alder']);
  assert.deepEqual(names('Nate'), ['Nate Moore', 'Nate Ross']);
  assert.equal(roster.identify('Nate M').person.full, 'Nate Moore');
  assert.equal(roster.identify('Dex').person.full, 'Dexter Marsh');
  assert.deepEqual(roster.identify('office'), {});
});

test('what a Zoom name was taken to be is listed for Kat, but never used to recognize anyone', async () => {
  const { manager } = setup();
  const written = {};
  manager.previousNames = { get: (k, f) => written[k] ?? f, set: (k, v) => { written[k] = v; } };
  await manager.launch('https://zoom.us/j/1?pwd=x');
  await manager.handleWebhook(hook('bot.state_change', { new_state: 'joined_recording' }));
  await manager.handleWebhook(hook('participant_events.join_leave', { event_type: 'join', participant_uuid: 'm', participant_name: 'Conference Mac' }));
  await manager.handleWebhook(hook('chat_messages.update', { sender_uuid: 'm', sender_name: 'x', to: 'only_bot', text: 'Hazel Burke' }));
  assert.equal(written['Conference Mac'].recognizedAs, 'Hazel Burke');
  assert.equal(written['Conference Mac'].times, 1);
  const next = new Roster(rosterData);
  assert.equal(next.matchDisplayName('Conference Mac'), null); // nothing is remembered as an alias
});

test('private messages are never commands', async () => {
  const { manager, calls } = setup();
  await manager.launch('https://zoom.us/j/1?pwd=x');
  await manager.handleWebhook(hook('bot.state_change', { new_state: 'joined_recording' }));
  await manager.handleWebhook(hook('participant_events.join_leave', { event_type: 'join', participant_uuid: 'k', participant_name: 'Kathryn Minor' }));
  await manager.handleWebhook(hook('chat_messages.update', { sender_uuid: 'k', sender_name: 'Kathryn Minor', to: 'only_bot', text: 'start' }));
  assert.equal(manager.session.engine.phase, 'lobby');
  const last = calls.filter((c) => c[0] === 'dm').at(-1);
  assert.deepEqual([last[1], last[2]], ['Please say these in the public Zoom chat.', 'k']);
  await manager.handleWebhook(hook('chat_messages.update', { sender_uuid: 'k', sender_name: 'Kathryn Minor', to: 'only_bot', text: 'Hazel Burke - office' }));
  assert.equal(calls.filter((c) => c[0] === 'dm').at(-1)[1], 'Please say these in the public Zoom chat.');
});

test('"Colonel." and "Start the Daily!" as two caption lines still starts the daily', async () => {
  const { manager } = setup();
  await manager.launch('https://zoom.us/j/1?pwd=x');
  await manager.handleWebhook(hook('bot.state_change', { new_state: 'joined_recording' }));
  await manager.handleWebhook(hook('participant_events.join_leave', { event_type: 'join', participant_uuid: 'z', participant_name: 'Zora Jones' }));
  const say = (ts, transcript) => manager.handleWebhook(hook('transcript.update', { speaker_uuid: 'z', speaker_name: 'Zora Jones', timestamp_ms: ts, duration_ms: 0, transcription: { transcript } }));
  await say(1000, 'Okay, I can think I think I can say, Colonel.');
  assert.equal(manager.session.engine.phase, 'lobby');
  await say(3000, 'Start the Daily!');
  assert.equal(manager.session.engine.phase, 'running');
});

test('people the roster recognizes, note takers and the bot are never asked', async () => {
  const { manager, calls } = setup();
  await manager.launch('https://zoom.us/j/1?pwd=x');
  await manager.handleWebhook(hook('bot.state_change', { new_state: 'joined_recording' }));
  for (const [uuid, name] of [['a', 'Kathryn Minor'], ['b', "Ava's Fathom Notetaker"], ['c', 'Standup Bot']]) {
    await manager.handleWebhook(hook('participant_events.join_leave', { event_type: 'join', participant_uuid: uuid, participant_name: name }));
  }
  assert.equal(calls.filter((c) => c[0] === 'dm').length, 0);
});

test('an answer is accepted even when Attendee cannot tell it was private (Zoom web mode labels everything "everyone")', async () => {
  const { manager, calls } = setup();
  await manager.launch('https://zoom.us/j/1?pwd=x');
  await manager.handleWebhook(hook('bot.state_change', { new_state: 'joined_recording' }));
  await manager.handleWebhook(hook('participant_events.join_leave', { event_type: 'join', participant_uuid: 'n', participant_name: 'Mystery Laptop' }));
  const say = (text) => manager.handleWebhook(hook('chat_messages.update', { sender_uuid: 'n', sender_name: 'Mystery Laptop', to: 'everyone', text }));
  const dms = () => calls.filter((c) => c[0] === 'dm');

  await say('The colonels background today is a vibe'); // ordinary chat from someone we asked: ignored, no scolding
  assert.equal(dms().length, 1); // only the original question
  await say('Thanks thanks'); // looks like a name but isn't: one gentle retry...
  assert.equal(dms().length, 2);
  await say('Thanks thanks'); // ...but not another within a minute
  assert.equal(dms().length, 2);
  await say('Hazel Burke'); // an actual name
  assert.equal(dms().at(-1)[1], "Great! I'll make sure you're present in the daily.");
  assert.equal(manager.session.engine.participants.get('n').person.full, 'Hazel Burke');
  await say('Hello again'); // nothing more once identified
  assert.equal(dms().length, 3);
});
