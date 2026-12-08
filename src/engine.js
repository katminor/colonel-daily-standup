// The standup state machine. No network, no timers of its own: callers feed it events and call tick().
// That keeps it easy to test.

import { normalize } from './roster.js';
import { parseCommand } from './commands.js';

export const DEFAULT_MESSAGES = {
  started: () => "Daily's on! Starting the tracker now.",
  finished: () => "That's everyone! Nice daily, team.",
};

export const DEFAULTS = { thresholdMs: 2000, windowMs: 30000, finishMs: 5000 };

export class Engine {
  constructor({ roster, thresholdMs = DEFAULTS.thresholdMs, windowMs = DEFAULTS.windowMs, finishMs = DEFAULTS.finishMs, botName = '', messages = DEFAULT_MESSAGES }) {
    this.roster = roster;
    this.thresholdMs = thresholdMs;
    this.windowMs = windowMs;
    this.finishMs = finishMs;
    this.botName = normalize(botName);
    this.messages = { ...DEFAULT_MESSAGES, ...messages }; // what the bot says when the daily starts and finishes
    this.phase = 'lobby'; // lobby -> running <-> paused
    this.participants = new Map(); // uuid -> { uuid, name, person }
    this.gone = new Set(); // person ids; survives leave/rejoin
    this.talk = new Map(); // uuid -> Map(caption line id -> { at, ms }): recent caption lines (from Zoom's captions)
    this.lineCounter = 0;
    this.lastSpoke = new Map(); // uuid -> when we last heard them
    this.holder = null; // uuid of whoever holds the crown
    this.officeName = null; // normalized Zoom name of the office room
    this.pendingOffice = null; // a change of office waiting for somebody to confirm it
    this.announcedDone = false;
  }

  // ---- participants ----

  join({ uuid, name }) {
    if (this.roster.isNotetaker(name)) return;
    this.participants.set(uuid, { uuid, name, person: this.#resolve(name) });
  }

  /** Someone the roster did not recognize told us who they are. */
  identify(uuid, person) {
    const p = this.participants.get(uuid);
    if (p) p.person = person;
    return !!p;
  }

  leave(uuid) {
    this.participants.delete(uuid);
    this.talk.delete(uuid);
    this.lastSpoke.delete(uuid);
    if (this.holder === uuid) this.holder = null;
  }

  #resolve(name) {
    const norm = normalize(name);
    if (this.officeName && norm === this.officeName) return this.roster.office;
    return this.roster.matchDisplayName(name);
  }

  #presentIds() {
    const ids = new Set();
    for (const p of this.participants.values()) if (p.person) ids.add(p.person.id);
    return ids;
  }

  // ---- who is speaking: the crown is a baton ----
  // Zoom's live captions say who is talking and for how long. Someone who has talked for a few seconds takes the
  // crown and keeps it while they are talking. Handing the crown on, or going quiet for a few seconds, is what
  // crosses them off.

  /**
   * Zoom's captions say `uuid` has been talking for `ms` (this caption line so far). A line is sent again and again
   * as it grows, so `lineId` identifies it and each line counts once, at its latest length.
   */
  heard(uuid, ms, now, lineId = `auto-${this.lineCounter++}`) {
    const person = this.participants.get(uuid)?.person;
    if (!person) return;
    if (this.phase !== 'running') return;
    if (this.gone.has(person.id)) return; // someone already crossed off talking again doesn't bring the crown back
    this.lastSpoke.set(uuid, now);
    const lines = this.talk.get(uuid) ?? new Map();
    lines.set(lineId, { at: now, ms: Math.max(ms, lines.get(lineId)?.ms ?? 0) });
    for (const [id, line] of lines) if (now - line.at > this.windowMs) lines.delete(id);
    this.talk.set(uuid, lines);
    let total = 0;
    for (const line of lines.values()) total += line.ms;
    if (total >= this.thresholdMs) this.#takeCrown(uuid, person);
  }

  #takeCrown(uuid, person) {
    if (this.holder === uuid) return;
    const previous = this.holder && this.participants.get(this.holder)?.person;
    this.holder = uuid;
    // Handing the crown on crosses off whoever had it.
    if (previous) this.gone.add(previous.id);
  }

  /** Call every few hundred ms. Whoever holds the crown and has been quiet for a few seconds is done. */
  tick(now) {
    if (this.phase !== 'running' || !this.holder) return;
    const person = this.participants.get(this.holder)?.person;
    if (!person) return;
    if (now - (this.lastSpoke.get(this.holder) ?? now) >= this.finishMs) {
      this.gone.add(person.id);
      this.holder = null;
    }
  }

  // ---- phases ----

  start() {
    if (this.phase !== 'lobby') return false;
    this.phase = 'running';
    this.talk.clear(); // chit-chat before "start" never counts
    this.holder = null;
    return true;
  }

  // ---- chat ----

  /** Returns the chat lines the bot should send back. */
  handleChat({ senderName, text }, now = Date.now()) {
    if (this.botName && normalize(senderName) === this.botName) return [];
    const cmd = parseCommand(text);
    if (!cmd) return [];

    switch (cmd.type) {
      case 'start':
        return this.start() ? [this.messages.started()] : [];
      case 'pause':
        if (this.phase !== 'running') return [];
        this.phase = 'paused';
        return ['Paused. Say `resume` when we are back.'];
      case 'resume':
        if (this.phase !== 'paused') return [];
        this.phase = 'running';
        return ['Back at it.'];
      case 'office':
        return [this.#registerOffice(cmd.zoomName, now)];
      case 'confirm':
        return this.pendingOffice && now <= this.pendingOffice.expires ? [this.#applyOffice(this.pendingOffice.typed, this.pendingOffice.chosen)] : [];
      case 'mark':
        return this.#mark(cmd.who, cmd.gone);
      case 'crown':
        return this.#giveCrown(cmd.who);
    }
    return [];
  }

  /** A first name that belongs to more than one person on the roster ("Nate" is Nate M and Nate R), even if only one is on the call. */
  #ambiguousFirstName(typed) {
    const key = normalize(typed);
    if (!key || key.includes(' ')) return null;
    const people = this.roster.people.filter((p) => p.first === key || p.firstNames.has(key));
    if (people.length < 2 || people.some((p) => normalize(p.name) === key)) return null; // "Sidney" is exactly one person's name
    return people;
  }

  /** Who a chat command means among `list`: the exact roster name, the name they go by, or any way the roster knows them (full name, nickname like "Nathaniel"). */
  #find(list, who) {
    const key = normalize(who);
    let matches = list.filter((p) => normalize(p.name) === key);
    if (matches.length === 0) matches = list.filter((p) => p.first === key);
    if (matches.length === 0) {
      const known = this.roster.matchDisplayName(who);
      if (known && !known.isOffice) matches = list.filter((p) => p.id === known.id);
    }
    return matches;
  }

  /** "Arlo - office" (or "Office - Arlo"): the Zoom name of whoever speaks for the office; a word or two of it is enough when only one person on the call has it. */
  #registerOffice(zoomName, now = Date.now()) {
    const typed = normalize(zoomName);
    const unclear = this.#ambiguousFirstName(zoomName);
    if (unclear) {
      const here = [...this.participants.values()].filter((p) => unclear.some((u) => u.id === p.person?.id) || normalize(p.name).split(' ').includes(typed));
      const example = here[0]?.name ?? unclear[0].name;
      return `"${zoomName}" could be ${unclear.map((p) => p.name).join(' or ')}. Please use the full Zoom name, like "${example} - office".`;
    }
    const typedWords = typed.split(' ');
    const everyone = [...this.participants.values()];
    let matches = everyone.filter((p) => normalize(p.name) === typed);
    if (matches.length === 0) {
      matches = everyone.filter((p) => {
        const words = normalize(p.name).split(' ');
        return typedWords.every((w) => words.includes(w));
      });
    }
    if (matches.length > 1) {
      const names = matches.map((p) => p.name);
      return `Which one is the office, ${names.join(' or ')}? Type the full Zoom name, like "Office - ${names[0]}".`;
    }
    const chosen = matches[0];
    const next = chosen ? normalize(chosen.name) : typed;
    // Changing the office when there already is one (and that computer is still on the call) needs a second say-so.
    const current = this.officeName && everyone.find((p) => normalize(p.name) === this.officeName);
    if (current && next !== this.officeName) {
      const again = this.pendingOffice && this.pendingOffice.next === next && now <= this.pendingOffice.expires;
      if (!again) {
        this.pendingOffice = { next, typed: zoomName, chosen: chosen ?? null, expires: now + 60000 };
        return `${current.name} is already the office. Switch to "${chosen?.name ?? zoomName}"? Reply \`yes\` (or type the same command again) within a minute.`;
      }
    }
    return this.#applyOffice(zoomName, chosen);
  }

  #applyOffice(zoomName, chosen) {
    this.pendingOffice = null;
    this.officeName = chosen ? normalize(chosen.name) : normalize(zoomName);
    for (const p of this.participants.values()) {
      if (normalize(p.name) === this.officeName) p.person = this.roster.office;
      else if (p.person?.isOffice) p.person = this.roster.matchDisplayName(p.name); // an earlier, different office
    }
    return chosen
      ? `Got it, "${chosen.name}" is the office.`
      : `Got it, I'll treat "${zoomName}" as the office once they join.`;
  }

  /** "Arlo - speaking": hand the crown to someone by hand (the speaker before them is crossed off). */
  #giveCrown(who) {
    if (this.phase !== 'running') return [];
    const present = this.roster.allPeople().filter((p) => this.#presentIds().has(p.id));
    const key = normalize(who);
    let matches = this.#find(present, who);
    if (key === 'office') matches = present.filter((p) => p.isOffice);
    if (matches.length > 1) return [`Which ${who}? ${matches.map((p) => p.name).join(' or ')}. Try the full name, like "${matches[0].name} - speaking".`];
    if (matches.length === 0) return [`I don't see ${who} on the call right now.`];
    const person = matches[0];
    const entry = [...this.participants.entries()].find(([, p]) => p.person?.id === person.id);
    this.gone.delete(person.id); // they are up now
    this.#takeCrown(entry[0], person);
    return [`${person.name} has the crown.`];
  }

  #mark(who, gone) {
    const present = this.roster.allPeople().filter((p) => this.#presentIds().has(p.id));
    const key = normalize(who);

    const unclear = this.#ambiguousFirstName(who);
    if (unclear) return [`"${who}" could be ${unclear.map((p) => p.name).join(' or ')}. Please use the exact name, like "${unclear[0].name} - ${gone ? 'gone' : 'not gone'}".`];
    let matches = this.#find(present, who);
    if (key === 'office') matches = present.filter((p) => p.isOffice);

    if (matches.length > 1) {
      return [`Which ${who}? ${matches.map((p) => p.name).join(' or ')}. Try the full name, like "${matches[0].name} - ${gone ? 'gone' : 'not gone'}".`];
    }
    if (matches.length === 0) {
      const known = this.#find(this.roster.allPeople(), who).length > 0;
      return [known ? `I don't see ${who} on the call right now.` : `I don't have a "${who}" on the roster.`];
    }
    const person = matches[0];
    if (gone) {
      this.gone.add(person.id);
      if (this.holder && this.participants.get(this.holder)?.person?.id === person.id) this.holder = null;
    } else this.gone.delete(person.id);
    return [gone ? `${person.name} is marked as gone.` : `${person.name} is back on the list.`];
  }

  // ---- view ----

  /** One line the bot should say when the last person finishes (once). */
  takeDoneAnnouncement() {
    const v = this.view(Date.now());
    if (this.phase === 'running' && v.allDone && !this.announcedDone) {
      this.announcedDone = true;
      return this.messages.finished();
    }
    if (!v.allDone) this.announcedDone = false;
    return null;
  }

  view(now = Date.now()) {
    const presentIds = this.#presentIds();
    const holderPerson = this.phase !== 'lobby' && this.holder ? this.participants.get(this.holder)?.person : null;
    const speakingIds = new Set(holderPerson ? [holderPerson.id] : []);

    const byTeam = new Map(this.roster.teams.map((t) => [t.name, { name: t.name, slug: t.slug, people: [] }]));
    for (const person of this.roster.allPeople()) {
      if (!presentIds.has(person.id)) continue;
      byTeam.get(person.team).people.push({
        name: person.name,
        gone: this.gone.has(person.id),
        current: speakingIds.has(person.id),
      });
    }
    // Every team always gets a scroll; one with nobody on the call is simply empty (and never counts as "all gone").
    const teams = [...byTeam.values()].map((t) => {
      t.people.sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));
      const allGone = t.people.length > 0 && t.people.every((p) => p.gone);
      // `closed` = rolled up: a team nobody is here for, or a finished team (which stays open while someone on it holds the crown).
      return { ...t, allGone, closed: t.people.length === 0 || (allGone && !t.people.some((p) => p.current)) };
    });

    const total = teams.reduce((n, t) => n + t.people.length, 0);
    const goneCount = teams.reduce((n, t) => n + t.people.filter((p) => p.gone).length, 0);
    return {
      phase: this.phase,
      teams,
      total,
      goneCount,
      allDone: this.phase !== 'lobby' && total > 0 && goneCount === total,
    };
  }
}
