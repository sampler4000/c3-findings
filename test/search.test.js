import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { fold, parseQuery, mergeRanges } from '../src/search/text.js';
import { synonymsFor } from '../src/search/synonyms.js';
import { FindingIndex, FilterError } from '../src/search/engine.js';
import { loadFindings } from '../src/data/load.js';

let index;
before(async () => {
  const { findings } = await loadFindings(new URL('../data/findings.json', import.meta.url));
  index = new FindingIndex(findings);
});

const slice = (text, [s, e]) => text.slice(s, e);

test('fold keeps the length and strips diacritics', () => {
  for (const s of ['Öökull', 'Žurnaal näitas', 'Šokolaadimees', 'İstanbul', 'a😀b', 'ÕUNAVARAS']) {
    assert.equal(fold(s).length, s.length, s);
  }
  assert.equal(fold('Öökull'), 'ookull');
  assert.equal(fold('Žiletiterav'), 'ziletiterav');
});

test('parseQuery: words, phrases and pasted punctuation', () => {
  assert.deepEqual(parseQuery('  "kaks korda"  (198.51.100.4), ').map((t) => t.text), ['kaks korda', '198.51.100.4']);
  assert.deepEqual(parseQuery(''), []);
  assert.deepEqual(parseQuery(undefined), []);
});

test('mergeRanges merges overlaps', () => {
  assert.deepEqual(mergeRanges([[5, 8], [0, 2], [1, 3], [8, 9]]), [[0, 3], [5, 9]]);
});

test('synonyms bridge Estonian and English, short stems only as whole words', () => {
  assert.ok(synonymsFor(fold('domeeni')).includes('domain'));
  assert.ok(synonymsFor('phish').includes(fold('õngitsus')));
  assert.deepEqual(synonymsFor('ipsum'), []);
  assert.deepEqual(synonymsFor(fold('Öökull')), [], 'an alias must not pull in "öösel"');
});

test('alias without diacritics finds the Estonian spelling, exact spelling ranks first', () => {
  const plain = index.search({ q: 'ookull', type: 'alias' });
  assert.ok(plain.total > 0);
  assert.ok(plain.items.every((i) => i.entity === 'Öökull'));
  const exact = index.search({ q: 'Öökull' });
  const top = exact.items[0];
  assert.equal(top.entity, 'Öökull');
  assert.ok(top.score > plain.items[0].score);
});

test('matches in notes are highlighted on the original (unfolded) text', () => {
  const r = index.search({ q: 'sokolaadimees', limit: 100 });
  const inNotes = r.items.filter((i) => i.notes?.includes('Šokolaadimees'));
  assert.ok(inNotes.length >= 1);
  for (const i of inNotes) {
    assert.ok(i.highlights.notes.length);
    assert.equal(slice(i.notes, i.highlights.notes[0]), 'Šokolaadimees');
  }
});

test('Estonian query matches English notes and the other way round', () => {
  const et = index.search({ q: 'õngitsus', limit: 100 });
  assert.ok(et.items.some((i) => /phishing/i.test(i.notes ?? '')));
  assert.ok(et.items.some((i) => /õngitsus/i.test(i.notes ?? '')));
  const en = index.search({ q: 'password', limit: 100 });
  assert.ok(en.total > 0);
  const enc = index.search({ q: 'encrypted', limit: 100 });
  assert.ok(enc.items.some((i) => /Šifreeritud/.test(i.notes ?? '')), 'encrypted -> šifreeritud');
});

test('fragments of IPs and wallets match anywhere in the entity', () => {
  const ip = index.search({ q: '100.46' });
  assert.ok(ip.items.some((i) => i.entity === '198.51.100.46'));
  const wallet = index.search({ q: 'b102a0507088' });
  assert.equal(wallet.items[0].entity, '0xb102a0507088360300ae70ab6ba2f2ed83b367a6');
  assert.deepEqual(wallet.items[0].highlights.entity, [[2, 14]]);
});

test('terms are AND-ed', () => {
  const both = index.search({ q: 'beaconing 198.51', limit: 100 });
  assert.ok(both.total > 0);
  for (const i of both.items) {
    assert.match(i.notes, /beaconing/);
    assert.match(i.entity + ' ' + i.notes, /198\.51/);
  }
  assert.equal(index.search({ q: 'beaconing zzzznothing' }).total, 0);
});

test('a case id in the query finds that case', () => {
  const r = index.search({ q: 'C-109', limit: 100 });
  assert.ok(r.total > 0);
  assert.ok(r.items.slice(0, 5).every((i) => i.caseIds.includes('C-109')));
});

test('filters: type, case, date range; type facets ignore the type filter', () => {
  const all = index.search({ q: 'phishing' });
  const ips = index.search({ q: 'phishing', type: 'ip' });
  assert.equal(ips.total, all.facets.type.ip);
  assert.deepEqual(ips.facets, all.facets);
  assert.ok(ips.items.every((i) => i.type === 'ip'));

  const c = index.search({ caseId: 'c-104', limit: 100 });
  assert.ok(c.items.every((i) => i.caseIds.includes('C-104')));
  assert.ok(c.items.some((i) => i.caseIds.length === 2), 'multi-case record shows up in its cases');

  const day = index.search({ from: '2026-10-09', to: '2026-10-09', limit: 100 });
  assert.ok(day.total > 0);
  assert.ok(day.items.every((i) => i.observedAt.startsWith('2026-10-09')));
});

test('no query lists everything newest first', () => {
  const r = index.search({ limit: 5 });
  assert.equal(r.total, 1032);
  const times = r.items.map((i) => Date.parse(i.observedAt));
  assert.deepEqual(times, [...times].sort((a, b) => b - a));
  assert.equal(r.items[0].score, null);
});

test('bad filters raise FilterError', () => {
  assert.throws(() => index.search({ type: 'url' }), FilterError);
  assert.throws(() => index.search({ from: 'yesterday' }), FilterError);
  assert.throws(() => index.search({ limit: 'many' }), FilterError);
  assert.throws(() => index.search({ sort: 'random' }), FilterError);
  assert.equal(index.search({ limit: 10_000 }).query.limit, 100, 'limit is capped');
});

test('get: by key, by unique id, ambiguous duplicate id, missing', () => {
  assert.equal(index.get('F-10327').finding.entity, '198.51.100.237');
  assert.deepEqual(index.get('F-10578').ambiguous, ['F-10578~1', 'F-10578~2']);
  assert.equal(index.get('F-10578~2').finding.id, 'F-10578');
  assert.equal(index.get('F-00000'), null);
  const d = index.get('F-10327').finding;
  assert.ok(Array.isArray(d.related));
  assert.ok(d.raw);
});

test('listCases counts findings per case, including multi-case records', () => {
  const { cases, unassignedFindings } = index.listCases();
  assert.equal(unassignedFindings, 1);
  const total = cases.reduce((n, c) => n + c.findings, 0);
  assert.equal(total, 1032 - 1 + 1, 'one record is unassigned, one belongs to two cases');
  assert.ok(cases.every((c) => /^C-\d+$/.test(c.caseId)));
});

test('inflected Estonian queries find the base form', async () => {
  const { stem } = await import('../src/search/stem.js');
  assert.equal(stem(fold('rünnakut')), 'runnak');
  assert.equal(stem('kontrolli'), 'kontroll');
  assert.equal(stem('ip'), null);
  assert.equal(stem('198.51.100.4'), null);
  assert.ok(index.search({ q: 'rünnakut' }).items.some((i) => /rünnakut/.test(i.notes)));
  assert.ok(index.search({ q: 'kontrollida' }).items.some((i) => /kontrolli/.test(i.notes)));
});

test('a quoted Estonian phrase reaches its English counterpart', () => {
  const r = index.search({ q: '"kaks korda"' });
  assert.ok(r.total > 0);
  assert.ok(r.items.every((i) => /twice/i.test(i.notes)));
});
