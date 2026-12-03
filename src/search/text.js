// Text folding for matching. The folded string has exactly the same UTF-16
// length as the input, so a match offset in the folded text is also the
// offset in the original. Highlighting relies on that.
//
// Folding is lowercase + strip diacritics: "Öökull" -> "öökull" -> "ookull",
// "Žurnaal" -> "zurnaal". An analyst without an Estonian keyboard still finds
// it, and someone typing the exact form gets an extra score (see engine.js).

export function fold(text) {
  let out = '';
  for (const ch of text) {
    if (ch.length !== 1) {
      out += ch; // astral (emoji etc.): leave as is, 2 code units in and out
      continue;
    }
    let c = ch.toLowerCase();
    if (c.length !== 1) c = ch; // e.g. "İ" lowercases to 2 code units
    out += c.normalize('NFD')[0];
  }
  return out;
}

// Lowercase only, length-preserving the same way.
export function lower(text) {
  let out = '';
  for (const ch of text) {
    const c = ch.toLowerCase();
    out += c.length === ch.length ? c : ch;
  }
  return out;
}

const WORD_CHAR = /[\p{L}\p{N}]/u;

export function isWordStart(text, index) {
  return index === 0 || !WORD_CHAR.test(text[index - 1]);
}

export const MAX_QUERY_LENGTH = 200;
export const MAX_TERMS = 12;

// Splits a query into terms. "double quotes" keep a phrase together.
// Terms are AND-ed by the engine.
export function parseQuery(query) {
  if (typeof query !== 'string') return [];
  const terms = [];
  const re = /"([^"]*)"|(\S+)/g;
  let m;
  while ((m = re.exec(query.slice(0, MAX_QUERY_LENGTH))) && terms.length < MAX_TERMS) {
    const raw = (m[1] ?? m[2]).trim();
    // Strip punctuation an analyst may paste around a value: "(198.51.100.4)," -> 198.51.100.4
    const term = raw.replace(/^[\s"'([{<,;]+|[\s"')\]}>,;:!?]+$/g, '');
    if (term) terms.push({ text: term, lower: lower(term), folded: fold(term), phrase: m[1] !== undefined });
  }
  return terms;
}

// All start offsets of `needle` in `haystack`.
export function indexesOf(haystack, needle) {
  const out = [];
  if (!needle) return out;
  let i = haystack.indexOf(needle);
  while (i !== -1) {
    out.push(i);
    i = haystack.indexOf(needle, i + 1);
  }
  return out;
}

// Merges overlapping or touching [start, end) ranges.
export function mergeRanges(ranges) {
  const sorted = [...ranges].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const out = [];
  for (const r of sorted) {
    const last = out[out.length - 1];
    if (last && r[0] <= last[1]) last[1] = Math.max(last[1], r[1]);
    else out.push([r[0], r[1]]);
  }
  return out;
}
