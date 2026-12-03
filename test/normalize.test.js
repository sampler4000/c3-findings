import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  inferType,
  normalizeRecord,
  normalizeSourceUrl,
  normalizeTimestamp,
} from '../src/data/normalize.js';
import { normalizeAll, loadFindings } from '../src/data/load.js';

const base = {
  id: 'F-1',
  caseId: 'C-101',
  entity: 'example.test',
  type: 'domain',
  sourceUrl: 'https://forum.example/1',
  observedAt: '2026-09-10T14:11:30+03:00',
  notes: 'Registered three days before the incident.',
};

test('a clean record passes through without issues', () => {
  const f = normalizeRecord(base);
  assert.deepEqual(f.issues, []);
  assert.equal(f.observedAt, '2026-09-10T11:11:30.000Z');
  assert.deepEqual(f.caseIds, ['C-101']);
});

test('inferType recognises the shaped types', () => {
  assert.equal(inferType('198.51.100.7'), 'ip');
  assert.equal(inferType('0x502ed0bf2a35bc83220658a70a09f2d4b69fc2d0'), 'wallet');
  assert.equal(inferType('a.b@c.test'), 'email');
  assert.equal(inferType('tundra-ember.test'), 'domain');
  assert.equal(inferType('pixel_ember17'), null);
  assert.equal(inferType('Öökull'), null);
});

test('type: case, whitespace and aliases are normalised', () => {
  assert.equal(normalizeRecord({ ...base, type: ' email ', entity: 'a@b.test' }).type, 'email');
  assert.equal(normalizeRecord({ ...base, type: 'IP', entity: '198.51.100.1' }).type, 'ip');
  const ipv4 = normalizeRecord({ ...base, type: 'ipv4', entity: '198.51.100.1' });
  assert.equal(ipv4.type, 'ip');
  assert.ok(ipv4.issues.includes('type-alias'));
});

test('type: a shaped type that contradicts the entity is corrected', () => {
  const f = normalizeRecord({ ...base, type: 'ipv4', entity: 'tundra-ember.test' });
  assert.equal(f.type, 'domain');
  assert.ok(f.issues.includes('type-mismatch'));
});

test('type: an unknown type falls back to the inferred one', () => {
  const f = normalizeRecord({ ...base, type: 'url', entity: 'zephyr.nimbus@salt-flat.test' });
  assert.equal(f.type, 'email');
  assert.ok(f.issues.includes('type-unknown'));
});

test('type: free-text types are never overridden', () => {
  assert.equal(normalizeRecord({ ...base, type: 'handle', entity: 'x.test' }).type, 'handle');
});

test('caseId: whitespace/case, arrays and null', () => {
  const lower = normalizeRecord({ ...base, caseId: ' c-120' });
  assert.deepEqual(lower.caseIds, ['C-120']);
  assert.ok(lower.issues.includes('case-format'));
  const many = normalizeRecord({ ...base, caseId: ['C-104', 'C-122'] });
  assert.deepEqual(many.caseIds, ['C-104', 'C-122']);
  assert.ok(many.issues.includes('case-multiple'));
  const none = normalizeRecord({ ...base, caseId: null });
  assert.deepEqual(none.caseIds, []);
  assert.ok(none.issues.includes('case-missing'));
});

test('timestamps: ISO with zone, epoch ms and epoch s become UTC ISO', () => {
  const issues = [];
  assert.equal(normalizeTimestamp('2026-10-02T12:32:07Z', issues), '2026-10-02T12:32:07.000Z');
  assert.equal(normalizeTimestamp(1789082402000, issues), '2026-09-10T23:20:02.000Z');
  assert.equal(normalizeTimestamp(1789082402, issues), '2026-09-10T23:20:02.000Z');
  assert.equal(normalizeTimestamp('not a date', []), null);
  const noZone = [];
  normalizeTimestamp('2026-10-02T12:32:07', noZone);
  assert.ok(noZone.includes('timestamp-no-zone'));
});

test('source URLs: only http(s) survive', () => {
  assert.equal(normalizeSourceUrl("javascript:alert('x')", []), null);
  assert.equal(normalizeSourceUrl('data:text/html,<h1>hi</h1>', []), null);
  assert.equal(normalizeSourceUrl('', []), null);
  const issues = [];
  assert.equal(normalizeSourceUrl('forum.example/thread/88', issues), 'https://forum.example/thread/88');
  assert.deepEqual(issues, ['source-no-scheme']);
});

test('notes: missing key, null and markup are told apart', () => {
  const { notes, ...noNotes } = base;
  assert.ok(normalizeRecord(noNotes).issues.includes('notes-absent'));
  assert.ok(normalizeRecord({ ...base, notes: null }).issues.includes('notes-missing'));
  const html = normalizeRecord({ ...base, notes: '<script>alert(1)</script>' });
  assert.equal(html.notes, '<script>alert(1)</script>', 'kept verbatim, escaping is the renderer\'s job');
  assert.ok(html.issues.includes('notes-markup'));
});

test('entity whitespace is trimmed', () => {
  const f = normalizeRecord({ ...base, entity: '  onyx-quill.test ' });
  assert.equal(f.entity, 'onyx-quill.test');
  assert.ok(f.issues.includes('entity-whitespace'));
});

test('duplicate ids get distinct keys', () => {
  const { findings } = normalizeAll([base, { ...base, entity: 'other.test' }, { ...base, id: 'F-2' }]);
  assert.deepEqual(findings.map((f) => f.key), ['F-1~1', 'F-1~2', 'F-2']);
  assert.ok(findings[0].issues.includes('id-duplicate'));
});

test('the shipped dataset loads completely', async () => {
  const { findings, skipped } = await loadFindings(new URL('../data/findings.json', import.meta.url));
  assert.equal(findings.length, 1032);
  assert.equal(skipped, 0);
  assert.equal(new Set(findings.map((f) => f.key)).size, findings.length, 'keys are unique');
  for (const f of findings) {
    assert.ok(['domain', 'ip', 'email', 'handle', 'alias', 'wallet'].includes(f.type), `${f.key}: ${f.type}`);
    assert.ok(f.observedAt, `${f.key} has a timestamp`);
    if (f.sourceUrl) assert.match(f.sourceUrl, /^https?:\/\//);
  }
});
