import { TYPES } from '../data/normalize.js';
import { fold, lower, indexesOf, isWordStart, mergeRanges, parseQuery } from './text.js';
import { synonymsFor } from './synonyms.js';
import { stem } from './stem.js';

// In-memory index over the normalised findings.
//
// Why in memory: ~1000 read-only records fit in well under a megabyte, a full
// scan per query takes about a millisecond, and the ranking (field weights,
// substring matches inside IPs and wallets, ET/EN synonyms, diacritic
// folding) is easier to reason about and test as plain code than as an
// FTS configuration. SQLite FTS5 or OpenSearch would be the next step once
// the data grows or needs to be written to; see README.

// Score for the best match of one term in one field.
const WEIGHTS = {
  entity: { exact: 100, prefix: 60, word: 40, infix: 20 },
  caseId: { exact: 80, prefix: 30 },
  notes: { word: 12, infix: 4 },
  type: { exact: 6 },
};
const SYNONYM_FACTOR = 0.6;
const STEM_FACTOR = 0.8;
const EXACT_DIACRITICS_BONUS = 2;

// Labels used when the query names a type ("wallet", "domeen").
const TYPE_LABELS = {
  domain: ['domain', 'domeen'],
  ip: ['ip', 'ip-aadress'],
  email: ['email', 'e-mail', 'e-post'],
  handle: ['handle', 'kasutajanimi'],
  alias: ['alias', 'varjunimi', 'pseudonüüm'],
  wallet: ['wallet', 'rahakott', 'krüptorahakott'],
};

export const MAX_LIMIT = 100;
export const DEFAULT_LIMIT = 25;

function prepare(f) {
  return {
    f,
    entity: { folded: fold(f.entity), lower: lower(f.entity) },
    notes: f.notes ? { folded: fold(f.notes), lower: lower(f.notes) } : null,
    caseIds: f.caseIds.map((c) => c.toLowerCase()),
    typeLabels: (TYPE_LABELS[f.type] ?? [f.type]).map(fold),
    time: f.observedAt ? Date.parse(f.observedAt) : null,
  };
}

// Best score of `needle` in `field` (folded text) plus the ranges it covers.
// Synonyms only count at the start of a word, so the stem "ip" does not
// match the middle of "ship".
function matchText(field, needle, weights, { synonym }) {
  let score = 0;
  const ranges = [];
  for (const i of indexesOf(field.folded, needle)) {
    let s;
    if (i === 0 && needle.length === field.folded.length) s = weights.exact ?? weights.prefix ?? weights.word;
    else if (i === 0) s = weights.prefix ?? weights.word;
    else if (isWordStart(field.folded, i)) s = weights.word ?? weights.infix;
    else if (synonym) continue;
    else s = weights.infix;
    if (!s) continue;
    ranges.push([i, i + needle.length]);
    score = Math.max(score, s);
  }
  return { score, ranges };
}

// The literal term, its stem and the synonyms of both. Computed once per
// query term, not per finding.
export function expandTerm(term) {
  const alternatives = [{ needle: term.folded, synonym: false, factor: 1 }];
  const s = stem(term.folded);
  if (s) alternatives.push({ needle: s, synonym: true, factor: STEM_FACTOR });
  const seen = new Set(alternatives.map((a) => a.needle));
  for (const source of [term.folded, s].filter(Boolean)) {
    for (const needle of synonymsFor(source)) {
      if (!seen.has(needle)) {
        seen.add(needle);
        alternatives.push({ needle, synonym: true, factor: SYNONYM_FACTOR });
      }
    }
  }
  return { ...term, alternatives };
}

function matchTerm(p, term) {
  const { alternatives } = term;
  let best = 0;
  const entityRanges = [];
  const notesRanges = [];
  for (const alt of alternatives) {
    const { factor } = alt;

    const e = matchText(p.entity, alt.needle, WEIGHTS.entity, alt);
    if (e.score) {
      let s = e.score * factor;
      // "Öökull" typed with its letters ranks above "ookull" typed without.
      if (!alt.synonym && p.entity.lower.includes(term.lower)) s += EXACT_DIACRITICS_BONUS;
      best = Math.max(best, s);
      entityRanges.push(...e.ranges);
    }

    if (p.notes) {
      const n = matchText(p.notes, alt.needle, WEIGHTS.notes, alt);
      if (n.score) {
        best = Math.max(best, n.score * factor);
        notesRanges.push(...n.ranges);
      }
    }

    for (const c of p.caseIds) {
      if (c === alt.needle) best = Math.max(best, WEIGHTS.caseId.exact * factor);
      else if (!alt.synonym && alt.needle.length >= 3 && c.startsWith(alt.needle)) {
        best = Math.max(best, WEIGHTS.caseId.prefix);
      }
    }

    if (p.typeLabels.includes(alt.needle)) best = Math.max(best, WEIGHTS.type.exact * factor);
  }
  return { score: best, entityRanges, notesRanges };
}

function toList(value) {
  if (value === undefined || value === null || value === '') return [];
  return (Array.isArray(value) ? value : [value])
    .flatMap((v) => String(v).split(','))
    .map((v) => v.trim())
    .filter(Boolean);
}

export class FindingIndex {
  constructor(findings) {
    this.items = findings.map(prepare);
    this.byKey = new Map(findings.map((f) => [f.key, f]));
    this.byId = new Map();
    this.byEntity = new Map();
    for (const f of findings) {
      if (!this.byId.has(f.id)) this.byId.set(f.id, []);
      this.byId.get(f.id).push(f);
      const ek = `${f.type}:${fold(f.entity)}`;
      if (!this.byEntity.has(ek)) this.byEntity.set(ek, []);
      this.byEntity.get(ek).push(f);
    }
  }

  get size() {
    return this.items.length;
  }

  // Validates and normalises filters. Throws a FilterError for bad input.
  static parseFilters({ type, caseId, from, to } = {}) {
    const types = toList(type).map((t) => t.toLowerCase());
    const unknown = types.filter((t) => !TYPES.includes(t));
    if (unknown.length) throw new FilterError(`unknown type: ${unknown.join(', ')} (one of ${TYPES.join(', ')})`);
    const caseIds = toList(caseId).map((c) => c.toUpperCase());
    const parseDate = (v, name, endOfDay) => {
      if (v === undefined || v === null || v === '') return null;
      const s = String(v);
      // A bare date means the whole day: from=2026-09-01 & to=2026-09-01 is that day.
      const t = /^\d{4}-\d{2}-\d{2}$/.test(s) ? Date.parse(`${s}T${endOfDay ? '23:59:59.999' : '00:00:00.000'}Z`) : Date.parse(s);
      if (Number.isNaN(t)) throw new FilterError(`${name} is not a date: ${s}`);
      return t;
    };
    return {
      types,
      caseIds,
      from: parseDate(from, 'from', false),
      to: parseDate(to, 'to', true),
    };
  }

  /**
   * @param {object} params
   * @param {string} [params.q] free text; terms are AND-ed, "quotes" keep a phrase
   * @param {string|string[]} [params.type] one or more types (comma separated or repeated)
   * @param {string|string[]} [params.caseId] one or more case ids
   * @param {string} [params.from] ISO date or datetime, inclusive
   * @param {string} [params.to] ISO date or datetime, inclusive
   * @param {'relevance'|'newest'|'oldest'} [params.sort]
   * @param {number} [params.limit]
   * @param {number} [params.offset]
   */
  search(params = {}) {
    const filters = FindingIndex.parseFilters(params);
    const terms = parseQuery(params.q).map(expandTerm);
    const limit = clampInt(params.limit, DEFAULT_LIMIT, 1, MAX_LIMIT, 'limit');
    const offset = clampInt(params.offset, 0, 0, Number.MAX_SAFE_INTEGER, 'offset');
    const sort = params.sort ?? (terms.length ? 'relevance' : 'newest');
    if (!['relevance', 'newest', 'oldest'].includes(sort)) throw new FilterError(`unknown sort: ${sort}`);

    const typeCounts = Object.fromEntries(TYPES.map((t) => [t, 0]));
    const hits = [];
    for (const p of this.items) {
      const f = p.f;
      if (filters.caseIds.length && !f.caseIds.some((c) => filters.caseIds.includes(c))) continue;
      if (filters.from !== null && (p.time === null || p.time < filters.from)) continue;
      if (filters.to !== null && (p.time === null || p.time > filters.to)) continue;

      let score = 0;
      const entityRanges = [];
      const notesRanges = [];
      let matched = true;
      for (const term of terms) {
        const m = matchTerm(p, term);
        if (!m.score) {
          matched = false;
          break;
        }
        score += m.score;
        entityRanges.push(...m.entityRanges);
        notesRanges.push(...m.notesRanges);
      }
      if (!matched) continue;

      // Type counts ignore the type filter, so the UI can show what each
      // type would give.
      typeCounts[f.type] = (typeCounts[f.type] ?? 0) + 1;
      if (filters.types.length && !filters.types.includes(f.type)) continue;

      hits.push({
        f,
        time: p.time,
        score,
        highlights: { entity: mergeRanges(entityRanges), notes: mergeRanges(notesRanges) },
      });
    }

    const byTime = (a, b) => (b.time ?? -Infinity) - (a.time ?? -Infinity);
    if (sort === 'relevance') hits.sort((a, b) => b.score - a.score || byTime(a, b) || a.f.key.localeCompare(b.f.key));
    else if (sort === 'newest') hits.sort((a, b) => byTime(a, b) || a.f.key.localeCompare(b.f.key));
    else hits.sort((a, b) => -byTime(a, b) || a.f.key.localeCompare(b.f.key));

    return {
      query: { q: params.q ?? '', terms: terms.map((t) => t.text), ...publicFilters(filters), sort, limit, offset },
      total: hits.length,
      facets: { type: typeCounts },
      items: hits.slice(offset, offset + limit).map((h) => ({
        ...summary(h.f),
        score: terms.length ? Math.round(h.score * 10) / 10 : null,
        highlights: h.highlights,
      })),
    };
  }

  // Lookup by key, or by the original id when that id is unique.
  // Returns { finding } | { ambiguous: [keys] } | null
  get(keyOrId) {
    const f = this.byKey.get(keyOrId);
    if (f) return { finding: this.detail(f) };
    const same = this.byId.get(keyOrId);
    if (same?.length === 1) return { finding: this.detail(same[0]) };
    if (same?.length > 1) return { ambiguous: same.map((x) => x.key) };
    return null;
  }

  detail(f) {
    const related = (this.byEntity.get(`${f.type}:${fold(f.entity)}`) ?? [])
      .filter((x) => x !== f)
      .map((x) => ({ key: x.key, caseIds: x.caseIds, observedAt: x.observedAt }));
    return { ...summary(f), raw: f.raw, related };
  }

  listCases() {
    const cases = new Map();
    let unassigned = 0;
    for (const { f, time } of this.items) {
      if (!f.caseIds.length) unassigned++;
      for (const id of f.caseIds) {
        if (!cases.has(id)) cases.set(id, { caseId: id, findings: 0, types: {}, firstObservedAt: null, lastObservedAt: null, _min: Infinity, _max: -Infinity });
        const c = cases.get(id);
        c.findings++;
        c.types[f.type] = (c.types[f.type] ?? 0) + 1;
        if (time !== null) {
          c._min = Math.min(c._min, time);
          c._max = Math.max(c._max, time);
        }
      }
    }
    const list = [...cases.values()]
      .map(({ _min, _max, ...c }) => ({
        ...c,
        firstObservedAt: Number.isFinite(_min) ? new Date(_min).toISOString() : null,
        lastObservedAt: Number.isFinite(_max) ? new Date(_max).toISOString() : null,
      }))
      .sort((a, b) => a.caseId.localeCompare(b.caseId, 'en', { numeric: true }));
    return { cases: list, unassignedFindings: unassigned };
  }

  types() {
    const counts = Object.fromEntries(TYPES.map((t) => [t, 0]));
    for (const { f } of this.items) counts[f.type] = (counts[f.type] ?? 0) + 1;
    return counts;
  }

  qualityReport() {
    const issues = {};
    for (const { f } of this.items) {
      for (const code of f.issues) (issues[code] ??= []).push(f.key);
    }
    return {
      findings: this.items.length,
      withIssues: this.items.filter(({ f }) => f.issues.length).length,
      issues: Object.fromEntries(
        Object.entries(issues)
          .sort((a, b) => b[1].length - a[1].length)
          .map(([code, keys]) => [code, { count: keys.length, keys }]),
      ),
    };
  }
}

function summary(f) {
  return {
    key: f.key,
    id: f.id,
    caseIds: f.caseIds,
    entity: f.entity,
    type: f.type,
    observedAt: f.observedAt,
    sourceUrl: f.sourceUrl,
    notes: f.notes,
    issues: f.issues,
  };
}

function publicFilters(f) {
  return {
    type: f.types,
    caseId: f.caseIds,
    from: f.from === null ? null : new Date(f.from).toISOString(),
    to: f.to === null ? null : new Date(f.to).toISOString(),
  };
}

function clampInt(value, fallback, min, max, name) {
  if (value === undefined || value === null || value === '') return fallback;
  const n = Number(value);
  if (!Number.isInteger(n)) throw new FilterError(`${name} must be an integer`);
  return Math.min(Math.max(n, min), max);
}

export class FilterError extends Error {
  constructor(message) {
    super(message);
    this.name = 'FilterError';
  }
}
