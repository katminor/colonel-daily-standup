// "Shuffle bag" picker: every item is used once before any repeats. Remembers its place between runs.

import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

export function shuffle(items, random = Math.random) {
  const a = [...items];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

export class Store {
  constructor(path) {
    this.path = path;
    this.data = existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : {};
  }
  get(key, fallback) {
    return this.data[key] ?? fallback;
  }
  set(key, value) {
    this.data[key] = value;
    mkdirSync(dirname(this.path), { recursive: true });
    writeFileSync(this.path, JSON.stringify(this.data, null, 2));
  }
}

/** Returns the next item from a persisted bag; refills (reshuffled) when empty or the item list changed. */
export function pickFromBag(store, name, items, random = Math.random) {
  if (items.length === 0) return null;
  let bag = store.get(name, []).filter((x) => items.includes(x));
  if (bag.length === 0) {
    const previous = store.get(`${name}:last`, null);
    bag = shuffle(items, random);
    if (bag.length > 1 && bag[0] === previous) bag.push(bag.shift()); // no repeat across a refill
  }
  const next = bag.shift();
  store.set(name, bag);
  store.set(`${name}:last`, next);
  return next;
}
