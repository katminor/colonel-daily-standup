// Parses chat messages into commands. Plain words, Slack/Discord-ish, forgiving about case and punctuation.

const CROWN_WORDS = new Set(['speaking', 'up', 'next', 'up next', 'is speaking', 'has the floor', 'crown']);
const GONE_WORDS = new Set(['gone', 'already gone', 'went', 'done', 'has gone', 'already went']);
const NOT_GONE_WORDS = new Set(['not gone', 'not yet', 'undo', 'not gone yet', 'hasnt gone', "hasn't gone", 'has not gone']);

function clean(text) {
  return String(text ?? '')
    .trim()
    .replace(/[.!?\s]+$/g, '')
    .replace(/\s+/g, ' ');
}

// Speech-to-text spells names however it likes ("Colonel Daley", "Kernel Daly"), so compare by sound-alike distance.
export function editDistance(a, b) {
  const row = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    let prev = row[0];
    row[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const cur = row[j];
      row[j] = Math.min(row[j] + 1, row[j - 1] + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1));
      prev = cur;
    }
  }
  return row[b.length];
}
const isColonel = (w) => w.length >= 5 && (editDistance(w, 'colonel') <= 2 || editDistance(w, 'kernel') <= 2);
const isDaily = (w) => w.length >= 4 && editDistance(w, 'daily') <= 2;
// For the shorter phrases ("Colonel, start") be pickier, so "the kernels" in a Kernel of Hope chat doesn't start the daily.
const isStrictColonel = (w) => w.length >= 6 && editDistance(w, 'colonel') <= 1;
const isStrictDaily = (w) => w.length >= 4 && w[0] === 'd' && editDistance(w, 'daily') <= 2;
const START_WORDS = new Set(['start', 'starts', 'begin']);

/**
 * Said out loud (from Zoom's captions). Any of:
 *   "Colonel Daily, start the daily"   the name, then "start" within a few words
 *   "Colonel, start" / "Colonel start the daily" / "Start the daily, Colonel"
 *   "Daily start" / "Daily, start"
 * Tolerates how captions spell it ("Colonel Daley", "Kernel Daly").
 */
export function isStartPhrase(rawText) {
  const words = String(rawText ?? '').toLowerCase().replace(/[^a-z\s]/g, ' ').split(/\s+/).filter(Boolean);
  const hasStart = (list) => list.some((w) => START_WORDS.has(w));
  for (let i = 0; i < words.length; i++) {
    const w = words[i];
    if (isColonel(w) && isDaily(words[i + 1] ?? '') && hasStart(words.slice(i + 2, i + 7))) return true; // Colonel Daily, start...
    if (isStrictColonel(w) && hasStart(words.slice(i + 1, i + 5))) return true; // Colonel, start...
    if (isStrictColonel(w) && hasStart(words.slice(Math.max(0, i - 4), i))) return true; // ...start the daily, Colonel
    if (isStrictDaily(w) && (words[i + 1] === 'start' || words[i + 1] === 'begin')) return true; // Daily start
  }
  return false;
}

export function parseCommand(rawText) {
  const text = clean(rawText);
  const lower = text.toLowerCase();
  if (!lower) return null;

  if (lower === 'start' || lower === 'start daily' || lower === 'start the daily') return { type: 'start' };
  if (lower === 'pause') return { type: 'pause' };
  if (lower === 'resume') return { type: 'resume' };
  if (lower === 'yes' || lower === 'confirm') return { type: 'confirm' }; // only means something right after the bot asked a question

  // "<left> - <right>"
  const spaced = text.match(/^(.+?)\s+[-–—]\s+(.+)$/);
  const tight = text.match(/^([^-–—]+?)\s*[-–—]\s*(.+)$/);
  const m = spaced ?? tight;
  if (!m) return null;
  const left = clean(m[1]);
  const right = clean(m[2]);
  const rightLower = right.toLowerCase();

  if (CROWN_WORDS.has(rightLower)) return { type: 'crown', who: left };
  if (GONE_WORDS.has(rightLower)) return { type: 'mark', who: left, gone: true };
  if (NOT_GONE_WORDS.has(rightLower)) return { type: 'mark', who: left, gone: false };
  if (rightLower === 'office') return { type: 'office', zoomName: left }; // "Arlo - office", like "Arlo - gone"
  if (left.toLowerCase() === 'office') return { type: 'office', zoomName: right }; // the older "Office - Arlo" still works
  return null;
}
