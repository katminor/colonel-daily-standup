// Roster: who is on which team, and how a Zoom display name maps to a person.

import { editDistance } from './commands.js';

export function normalize(text) {
  return String(text ?? '')
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/\([^)]*\)/g, ' ') // "(she/her)", "(Host)"
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function slugify(text) {
  return normalize(text).replace(/\s+/g, '-');
}

export class Roster {
  constructor(data) {
    this.teams = data.teams.map((t) => ({ name: t.name, slug: t.slug ?? slugify(t.name) }));
    this.people = [];
    for (const team of data.teams) {
      for (const p of team.people) {
        const nameTokens = normalize(p.name).split(' ');
        const fullTokens = normalize(p.full ?? p.name).split(' ');
        const first = nameTokens[0];
        this.people.push({
          id: slugify(`${team.name} ${p.name}`),
          name: p.name,
          team: team.name,
          full: p.full ?? p.name,
          email: p.email ?? null,
          first, // what they go by: "kat"
          firstNames: new Set([first, fullTokens[0], ...(p.aliases ?? []).map(normalize)]), // kat, kathryn, ...
          lastNames: fullTokens.slice(1), // minor
          zoomNames: (p.zoomNames ?? []).map(normalize),
        });
      }
    }
    const office = data.office ?? { name: 'The Office', slug: 'the-office' };
    this.office = { id: 'office', name: office.name, team: office.name, first: 'office', firstNames: new Set(), lastNames: [], zoomNames: [], isOffice: true };
    this.teams.push({ name: office.name, slug: office.slug ?? slugify(office.name) });
    this.notetakerRegex = new RegExp((data.notetakerPatterns ?? []).join('|'), 'i');
  }

  isNotetaker(displayName) {
    return this.notetakerRegex.source !== '(?:)' && this.notetakerRegex.test(displayName);
  }

  #score(person, norm, tokens) {
    if (person.zoomNames.includes(norm)) return 10;
    const first = tokens[0];
    if (!person.firstNames.has(first)) return 0;
    if (tokens.length === 1) return first === person.first ? 3 : 2; // just "Kat" / "Kathryn"
    const lastOk = tokens.slice(1).some((t) => person.lastNames.some((l) => l === t || (t.length === 1 && l.startsWith(t))));
    if (!lastOk) return 0; // "Kat Smith" is not Kat Minor
    return first === person.first ? 5 : 4;
  }

  /** Zoom display name -> roster person, or null when unknown or ambiguous (a bare "Nate"). */
  matchDisplayName(displayName) {
    const norm = normalize(displayName);
    if (!norm) return null;
    const tokens = norm.split(' ');
    let best = null;
    let bestScore = 0;
    let tied = false;
    for (const person of this.people) {
      const score = this.#score(person, norm, tokens);
      if (score > bestScore) { best = person; bestScore = score; tied = false; }
      else if (score === bestScore && score > 0) tied = true;
    }
    return best && !tied ? best : null;
  }

  /**
   * What someone typed when asked who they are:
   *   { person }   one person it can only be ("Jenny Alder", or just "Hazel")
   *   { options }  a first name that fits several people (Sid / Sidney, Kat / Kathy, Nate): ask which
   *   {}           not recognized
   * "The office" is never a person here.
   */
  identify(text) {
    const norm = normalize(text);
    const tokens = norm.split(' ').filter(Boolean);
    if (tokens.length === 0 || tokens.includes('office')) return {};
    if (tokens.length >= 2) {
      const person = this.matchDisplayName(text);
      return person ? { person } : {};
    }
    const like = (a, b) => a === b || (Math.min(a.length, b.length) >= 3 && (a.startsWith(b) || b.startsWith(a))) || (a.length >= 4 && b.length >= 4 && editDistance(a, b) <= 1);
    const found = this.people.filter((p) => [...p.firstNames].some((n) => like(n, norm)));
    if (found.length === 1) return { person: found[0] };
    return found.length > 1 ? { options: found } : {};
  }

  allPeople() {
    return [...this.people, this.office];
  }
}
