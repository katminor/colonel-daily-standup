// One standup session = one bot in one meeting. Glue between Attendee webhooks and the Engine.

import { Engine } from './engine.js';
import { pickFromBag } from './rotation.js';
import { isStartPhrase, parseCommand } from './commands.js';
import { normalize } from './roster.js';

/** Two chat messages: the greeting, then the commands right below it (Zoom's chat has no real threads for bots). */
export function composeGreeting({ greeting, groupName, statement, voiceStart = false }) {
  return [
    `${greeting}${groupName ? `, ${groupName}` : ''}! ${statement}.`,
    [
      'Bot commands:',
      voiceStart
        ? '`Start` - Begin the daily, or say "Colonel Daily, start the daily" aloud.'
        : '`Start` - Begin the daily.',
      "`<Zoom name> - office` - Whoever is sharing the daily from the office.",
      '`<Name> - gone` - For people who went but were missed',
      "`<Name> - not gone` - For people who haven't gone, but were marked off",
      '`pause` - Pause the daily',
      '`resume` - Resume a paused daily',
    ].join('\n'),
  ];
}

export const ASK_WHO = "Hi there! I don't recognize you and want to make sure you're accurately reflected in the daily. Could you please tell me your first and last name?";
export const ASK_WHO_THANKS = "Great! I'll make sure you're present in the daily.";
export const COMMAND_IN_DM = 'Please say these in the public Zoom chat.';
export const ASK_WHO_RETRY = "Sorry, I don't recognize that name, could you double check you told me the right one? If you did, message Kat Minor. If you didn't please retype it.";

export class SessionManager {
  constructor({ roster, store, previousNames = null, phrases, attendee, config, kernels = { list: () => [], read: () => null }, avatar = { read: () => null }, now = Date.now, log = console }) {
    Object.assign(this, { roster, store, previousNames, phrases, attendee, config, kernels, avatar, now, log });
    this.session = null;
  }

  // ---- lifecycle ----

  #create({ botId = null }) {
    const greeting = pickFromBag(this.store, 'greetings', this.phrases.greetings);
    const groupName = pickFromBag(this.store, 'groupNames', this.phrases.groupNames ?? []);
    const statement = pickFromBag(this.store, 'statements', this.phrases.statements);
    this.session = {
      botId,
      engine: new Engine({ roster: this.roster, thresholdMs: this.config.thresholdMs, botName: this.config.botName, messages: this.#dailyMessages() }),
      messages: composeGreeting({ greeting: greeting ?? 'Good morning', groupName: groupName ?? (greeting ? null : 'team'), statement: statement ?? "Let's go", voiceStart: !!this.config.voiceStart }),
      greeted: false,
      ended: false,
      chatLog: [],
      askedWho: new Map(), // participant uuid -> Zoom name: people we have privately asked who they are, still waiting
      recentLines: new Map(), // participant uuid -> their last two caption lines
      introduced: new Map(), // normalized Zoom name -> person: who told us who they are, for the rest of this meeting only
      lastRetry: new Map(), // participant uuid -> when we last said "I don't recognize that name"
      asked: new Set(), // participant uuids we have already asked, so nobody is asked twice
    };
    return this.session;
  }

  /**
   * What the bot says when the daily starts and finishes, mixed from the lists in data/phrases.json:
   *   started:  {dailyStarting}! {trackerPhrases}.
   *   finished: {dailyFinishing}! {compliments}, {groupNames}.
   */
  #dailyMessages() {
    const pick = (bag, list) => pickFromBag(this.store, bag, list ?? []);
    return {
      started: () => `${pick('dailyStarting', this.phrases.dailyStarting) ?? "Daily's on"}! ${pick('trackerPhrases', this.phrases.trackerPhrases) ?? 'Starting the tracker now'}.`,
      finished: () => {
        const group = pick('groupNames', this.phrases.groupNames);
        return `${pick('dailyFinishing', this.phrases.dailyFinishing) ?? "That's everyone"}! ${pick('compliments', this.phrases.compliments) ?? 'Nice daily'}${group ? `, ${group}` : ''}.`;
      },
    };
  }

  async launch(meetingUrl) {
    const bot = await this.attendee.createBot({
      meetingUrl,
      botName: this.config.botName,
      webhookUrl: `${this.config.publicBaseUrl}/webhooks/attendee`,
      recordingFormat: this.config.recordingFormat,
    });
    this.#create({ botId: bot.id });
    this.log.log(`[bot] created ${bot.id}`);
    return bot;
  }

  async leave() {
    if (this.session?.botId) await this.attendee.leave(this.session.botId);
  }

  // ---- inbound ----

  async handleWebhook(payload) {
    const s = this.session;
    if (!s || payload.bot_id !== s.botId) {
      this.log.log(`[webhook] ignoring event for unknown bot ${payload.bot_id}`);
      return;
    }
    const d = payload.data ?? {};
    switch (payload.trigger) {
      case 'bot.state_change':
        return this.#onState(d.new_state);
      case 'chat_messages.update':
        // Zoom's web mode (the one we use) doesn't tell Attendee who a message was sent to, so a private reply looks like
        // public chat. Someone we asked "who are you?" is listened to either way.
        if ((d.to === 'only_bot' || this.session.askedWho.has(d.sender_uuid)) && (await this.#onPossibleAnswer(d))) return;
        if (d.timestamp_ms) this.log.log(`[latency] "${String(d.text).slice(0, 30)}" reached the bot ${this.now() - d.timestamp_ms} ms after it was sent`);
        return this.#onChat(d.sender_name, d.text);
      case 'transcript.update':
        return this.#onSpeech(d);
      case 'participant_events.join_leave':
      case 'participant_events.speech_start_stop':
        return this.#onParticipantEvent(d.event_type, d.participant_uuid, d.participant_name);
    }
  }

  async #onState(state) {
    const s = this.session;
    if (state === 'joined_recording' || state === 'joined_not_recording') {
      if (state === 'joined_not_recording') {
        this.log.warn('[bot] joined but not recording yet. The host may need to allow recording (see README).');
      }
      await this.#greet();
    } else if (['ended', 'fatal_error', 'post_processing'].includes(state)) {
      s.ended = true;
    }
  }

  async #greet() {
    const s = this.session;
    if (s.greeted) return;
    s.greeted = true;
    await this.#backfillParticipants();
    await this.#showKernel();
    for (const message of s.messages) await this.#say(message);
  }

  /** The day's Kernel of Hope goes on the bot's video tile, so it is visible during the chit-chat without a screen share. */
  async #showKernel() {
    const s = this.session;
    const name = pickFromBag(this.store, 'kernels', this.kernels.list());
    if (!name) return this.#showAvatar(); // no Kernel pictures: Colonel Daily's own face
    s.kernel = name;
    if (!s.botId) return;
    try {
      const type = /\.png$/i.test(name) ? 'image/png' : 'image/jpeg';
      await this.attendee.outputImage(s.botId, { type, data: this.kernels.read(name).toString('base64') });
    } catch (err) {
      this.log.error(`[bot] could not show the kernel image: ${err.message}`);
    }
  }

  async #backfillParticipants() {
    try {
      const res = await this.attendee.participantEvents(this.session.botId);
      const events = (res.results ?? res ?? []).filter((e) => e.event_type === 'join' || e.event_type === 'leave');
      events.sort((a, b) => (a.timestamp_ms ?? 0) - (b.timestamp_ms ?? 0));
      for (const e of events) await this.#onParticipantEvent(e.event_type, e.participant_uuid, e.participant_name);
    } catch (err) {
      this.log.warn(`[bot] could not backfill participants: ${err.message}`);
    }
  }

  /** Someone said "Colonel Daily, start the daily" out loud (from Zoom's live captions). */
  async #onSpeech(d) {
    const s = this.session;
    const text = d.transcription?.transcript;
    // who spoke, and for how long: this is what crosses names off
    const uuid = d.speaker_uuid ?? [...s.engine.participants.values()].find((p) => p.name === d.speaker_name)?.uuid;
    // A caption line that arrives in one piece has no duration (0s), so estimate it from the words (about 3 per second).
    const estimate = String(text ?? '').split(/\s+/).filter(Boolean).length * 300;
    s.engine.heard(uuid, Math.max(Number(d.duration_ms) || 0, estimate), this.now(), `${d.speaker_uuid}:${d.timestamp_ms}`);
    if (!this.config.voiceStart || s.engine.phase !== 'lobby') return;
    // Zoom's captions often split a pause into two lines ("Colonel." / "Start the daily!"), so also try the line before this one.
    const lines = s.recentLines.get(uuid) ?? [];
    const id = `${d.speaker_uuid}:${d.timestamp_ms}`;
    if (lines.at(-1)?.id === id) lines.at(-1).text = String(text ?? '');
    else lines.push({ id, text: String(text ?? ''), at: this.now() });
    if (lines.length > 2) lines.shift();
    s.recentLines.set(uuid, lines);
    const before = lines.length === 2 && this.now() - lines[0].at < 10000 ? `${lines[0].text} ` : '';
    if (!isStartPhrase(text) && !isStartPhrase(before + text)) return;
    this.log.log(`[bot] heard the start phrase from ${d.speaker_name}`);
    await this.#onChat(d.speaker_name ?? 'someone', 'start');
  }

  async #onChat(senderName, text) {
    const s = this.session;
    const wasLobby = s.engine.phase === 'lobby';
    const replies = s.engine.handleChat({ senderName, text }, this.now());
    for (const line of replies) await this.#say(line);
    if (wasLobby && s.engine.phase === 'running') {
      await this.#startShare();
      await this.#showAvatar();
    }
  }

  /** The bot stays quiet (no screen share) until the daily starts, so faces stay visible. */
  async #startShare() {
    const s = this.session;
    if (!s.botId) return;
    try {
      await this.attendee.startShare(s.botId, `${this.config.publicBaseUrl}/overlay`);
    } catch (err) {
      this.log.error(`[bot] could not start screen share: ${err.message}`);
      await this.#say("I couldn't start the screen share. The tracker is still counting, so ask Kat to check the bot.");
    }
  }

  /** Colonel Daily's face on the bot's video tile (his "profile picture"): when there is no Kernel to show, and once the daily starts. */
  async #showAvatar() {
    const s = this.session;
    const data = this.avatar.read();
    if (!data || !s?.botId) return;
    try {
      await this.attendee.outputImage(s.botId, { type: 'image/jpeg', data: data.toString('base64') });
    } catch (err) {
      this.log.error(`[bot] could not show the avatar: ${err.message}`);
    }
  }

  async #onParticipantEvent(type, uuid, name) {
    const s = this.session;
    const e = s.engine;
    const now = this.now();
    if (type === 'join') {
      e.join({ uuid, name });
      const joined = e.participants.get(uuid);
      if (!joined) this.log.log(`[roster] ignoring "${name}" (note taker)`);
      else if (!joined.person) {
        this.log.log(`[roster] no match for the Zoom name "${name}": not shown. Add it as a zoomNames entry in data/roster.json if this is one of us.`);
        const known = s.introduced.get(normalize(name));
        if (known) s.engine.identify(uuid, known);
        else await this.#askWho(uuid, name);
      }
    }
    else if (type === 'leave') e.leave(uuid);
    // Zoom's own speech start/stop events are not used: they only say who became the active speaker. The captions do the work.
  }

  // ---- who are you? (private messages to people the roster does not recognize) ----

  async #askWho(uuid, name) {
    const s = this.session;
    if (!this.config.askUnknown || !s.greeted || s.asked.has(uuid)) return;
    if (normalize(name) === s.engine.botName) return; // the bot itself
    s.asked.add(uuid);
    s.askedWho.set(uuid, name);
    this.log.log(`[roster] asked "${name}" privately who they are`);
    await this.#dm(uuid, ASK_WHO);
  }

  /** True when the message was dealt with here and should not be treated as ordinary chat. */
  async #onPossibleAnswer(d) {
    const s = this.session;
    const uuid = d.sender_uuid;
    const asked = s.askedWho.has(uuid);
    const priv = d.to === 'only_bot';
    if (parseCommand(d.text)) {
      if (!priv) return false; // a command in the public chat is a normal command
      await this.#dm(uuid, COMMAND_IN_DM);
      return true;
    }
    if (!asked) {
      this.log.log(`[dm] private message from "${d.sender_name}", not expected, ignored`);
      return true;
    }
    this.log.log(`[dm] "${d.sender_name}" answered "who are you?"${priv ? '' : ' (it looks like public chat to Attendee)'}`);
    return this.#onWhoReply(uuid, d.text, { priv });
  }

  async #onWhoReply(uuid, text, { priv = true } = {}) {
    const s = this.session;
    const zoomName = s.askedWho.get(uuid);
    const { person, options } = this.roster.identify(text);
    if (options) {
      const names = options.map((p) => p.full).sort();
      await this.#dm(uuid, `Did you mean ${names.slice(0, -1).join(', ')} or ${names.at(-1)}? Please reply with your first and last name.`);
      return true;
    }
    if (!person) {
      // Can't tell a private answer from chat, so only scold something that looks like a name, and not more than once a minute
      const looksLikeName = /^[\p{L}'’.\- ]{2,40}$/u.test(String(text).trim()) && String(text).trim().split(/\s+/).length <= 3;
      const recently = this.now() - (s.lastRetry.get(uuid) ?? -Infinity) < 60000;
      if (priv || (looksLikeName && !recently)) {
        s.lastRetry.set(uuid, this.now());
        await this.#dm(uuid, ASK_WHO_RETRY); // they can simply type it again
      }
      return priv; // a public chat line carries on as normal chat
    }
    s.askedWho.delete(uuid);
    s.engine.identify(uuid, person);
    s.introduced.set(normalize(zoomName), person); // so a quick rejoin in this meeting isn't asked again
    this.#rememberName(zoomName, person);
    this.log.log(`[roster] "${zoomName}" told us they are ${person.full} (${person.team})`);
    await this.#dm(uuid, ASK_WHO_THANKS);
    return true;
  }

  /** data/previous-names.json: a list for Kat only. What each unrecognized Zoom name was taken to be, so she can add real aliases. Never used to recognize anyone. */
  #rememberName(zoomName, person) {
    if (!this.previousNames) return;
    const before = this.previousNames.get(zoomName, null);
    const others = new Set(before?.others ?? []);
    if (before && before.recognizedAs !== person.full) others.add(before.recognizedAs);
    this.previousNames.set(zoomName, {
      recognizedAs: person.full,
      team: person.team,
      lastUsed: new Date(this.now()).toISOString().slice(0, 10),
      times: (before?.times ?? 0) + 1,
      ...(others.size ? { others: [...others] } : {}),
    });
  }

  /** A private message. Not added to the chat log, which the shared screen can read. */
  async #dm(uuid, text) {
    const s = this.session;
    if (!s.botId) return;
    try {
      await this.attendee.sendChat(s.botId, text, uuid);
    } catch (err) {
      this.log.error(`[bot] private message failed: ${err.message}`);
    }
  }

  // ---- outbound ----

  async #say(text) {
    const s = this.session;
    s.chatLog.push({ from: 'bot', text, at: this.now() });
    s.chatLog = s.chatLog.slice(-100);
    if (s.botId) {
      try {
        await this.attendee.sendChat(s.botId, text);
      } catch (err) {
        this.log.error(`[bot] chat send failed: ${err.message}`);
      }
    }
  }

  // ---- ticking / view ----

  async tick() {
    const s = this.session;
    if (!s) return;
    s.engine.tick(this.now());
    const done = s.engine.takeDoneAnnouncement();
    if (done) await this.#say(done);
  }

  view() {
    const s = this.session;
    if (!s) return { phase: 'idle', teams: [], total: 0, goneCount: 0, allDone: false };
    return {
      ...s.engine.view(this.now()),
      ended: s.ended,
    };
  }

  /** The screen page's data, plus the bot's chat lines and tile image. */
  snapshot() {
    const kernel = this.session?.kernel;
    return { view: this.view(), chatLog: this.session?.chatLog ?? [], kernel: kernel ? `/assets/kernels/${encodeURIComponent(kernel)}` : null };
  }
}
