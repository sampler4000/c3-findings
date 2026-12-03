import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { loadFindings } from '../src/data/load.js';
import { FindingIndex } from '../src/search/engine.js';
import { createApp } from '../src/app.js';

let server;
let base;

before(async () => {
  const { findings } = await loadFindings(new URL('../data/findings.json', import.meta.url));
  const app = createApp({ index: new FindingIndex(findings), logger: { error() {} } });
  await new Promise((resolve) => {
    server = app.listen(0, '127.0.0.1', resolve);
  });
  base = `http://127.0.0.1:${server.address().port}`;
});

after(() => new Promise((resolve) => server.close(resolve)));

const get = async (path) => {
  const res = await fetch(base + path);
  return { status: res.status, headers: res.headers, body: await res.json() };
};

test('GET /healthz', async () => {
  const r = await get('/healthz');
  assert.equal(r.status, 200);
  assert.equal(r.body.findings, 1032);
});

test('GET /api/findings searches with filters and paging', async () => {
  const r = await get('/api/findings?q=phishing&type=ip,email&limit=5&offset=2');
  assert.equal(r.status, 200);
  assert.equal(r.body.items.length, 5);
  assert.equal(r.body.query.offset, 2);
  assert.deepEqual(r.body.query.type, ['ip', 'email']);
  assert.ok(r.body.items.every((i) => ['ip', 'email'].includes(i.type)));
  assert.equal(r.body.total, r.body.facets.type.ip + r.body.facets.type.email);
});

test('repeated type parameters are accepted too', async () => {
  const r = await get('/api/findings?type=ip&type=wallet&limit=100');
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.query.type, ['ip', 'wallet']);
});

test('Estonian characters in the URL work', async () => {
  const r = await get(`/api/findings?q=${encodeURIComponent('õngitsus')}`);
  assert.equal(r.status, 200);
  assert.ok(r.body.total > 0);
});

test('notes come back as plain JSON strings, never rendered', async () => {
  const r = await get('/api/findings/F-10062');
  assert.equal(r.status, 200);
  assert.match(r.headers.get('content-type'), /^application\/json/);
  assert.equal(r.body.notes, "<script>alert('escape your output')</script>");
  assert.ok(r.body.issues.includes('notes-markup'));
});

test('unsafe source URLs are not returned as links', async () => {
  const r = await get('/api/findings/F-10968');
  assert.equal(r.body.sourceUrl, null);
  assert.ok(r.body.issues.includes('source-unsafe'));
  assert.equal(r.body.raw.sourceUrl, "javascript:alert('check your links')");
});

test('GET /api/findings/:key handles duplicate ids', async () => {
  const dup = await get('/api/findings/F-10401');
  assert.equal(dup.status, 409);
  assert.deepEqual(dup.body.keys, ['F-10401~1', 'F-10401~2']);
  const one = await get('/api/findings/F-10401~2');
  assert.equal(one.status, 200);
  assert.equal(one.body.entity, 'pixel_ember17');
  assert.equal((await get('/api/findings/F-0')).status, 404);
});

test('bad parameters give 400 with a message', async () => {
  for (const path of [
    '/api/findings?type=url',
    '/api/findings?from=yesterday',
    '/api/findings?limit=abc',
    '/api/findings?q=a&q=b',
    `/api/findings?q=${'x'.repeat(201)}`,
  ]) {
    const r = await get(path);
    assert.equal(r.status, 400, path);
    assert.equal(r.body.error, 'bad_request');
    assert.ok(r.body.message);
  }
});

test('GET /api/cases, /api/types, /api/quality', async () => {
  const cases = await get('/api/cases');
  assert.ok(cases.body.cases.length > 10);
  const types = await get('/api/types');
  assert.equal(Object.values(types.body).reduce((a, b) => a + b, 0), 1032);
  const quality = await get('/api/quality');
  assert.equal(quality.body.findings, 1032);
  assert.equal(quality.body.issues['timestamp-epoch'].count, 122);
});

test('unknown API routes are JSON 404s and security headers are set', async () => {
  const r = await get('/api/nope');
  assert.equal(r.status, 404);
  assert.equal(r.headers.get('x-content-type-options'), 'nosniff');
  assert.match(r.headers.get('content-security-policy'), /script-src 'self'/);
  assert.equal(r.headers.get('x-powered-by'), null);
});

test('the UI is served with a strict CSP', async () => {
  const res = await fetch(`${base}/`);
  assert.equal(res.status, 200);
  assert.match(await res.text(), /<script type="module" src="\/app.js">/);
  const csp = res.headers.get('content-security-policy');
  assert.match(csp, /script-src 'self'/);
  assert.doesNotMatch(csp, /unsafe-inline|unsafe-eval/);
});

test('the UI never turns strings into HTML', async () => {
  const { readFile } = await import('node:fs/promises');
  const source = await readFile(new URL('../public/app.js', import.meta.url), 'utf8');
  assert.doesNotMatch(source, /innerHTML|outerHTML|insertAdjacentHTML|document\.write|eval\(|new Function/);
});
