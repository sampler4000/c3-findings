import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { loadFindings } from '../src/data/load.js';
import { FindingIndex } from '../src/search/engine.js';
import { createApp } from '../src/app.js';

const VERSION = '2026-07-28';
let server;
let url;
let client;

before(async () => {
  const { findings } = await loadFindings(new URL('../data/findings.json', import.meta.url));
  const app = createApp({ index: new FindingIndex(findings), version: 'test', logger: { error() {}, warn() {} } });
  await new Promise((resolve) => {
    server = app.listen(0, '127.0.0.1', resolve);
  });
  url = new URL(`http://127.0.0.1:${server.address().port}/mcp`);
  // The SDK client speaks 2025 unless told otherwise; pin the revision under test.
  client = new Client({ name: 'c3-findings-test', version: '1.0.0' }, { versionNegotiation: { mode: { pin: VERSION } } });
  await client.connect(new StreamableHTTPClientTransport(url));
});

after(async () => {
  await client?.close();
  await new Promise((resolve) => server.close(resolve));
});

const meta = {
  'io.modelcontextprotocol/protocolVersion': VERSION,
  'io.modelcontextprotocol/clientCapabilities': {},
  'io.modelcontextprotocol/clientInfo': { name: 'raw', version: '1' },
};

// A hand-built 2026-07-28 request, to check the wire format without the SDK client.
async function raw(method, params = {}, headers = {}) {
  const res = await fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
      'MCP-Protocol-Version': VERSION,
      'Mcp-Method': method,
      ...(params.name ? { 'Mcp-Name': params.name } : {}),
      ...headers,
    },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params: { ...params, _meta: meta } }),
  });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
}

test('the official client negotiates 2026-07-28 and lists the three tools', async () => {
  assert.equal(client.getNegotiatedProtocolVersion(), VERSION, 'modern era, not the 2025 fallback');
  assert.equal(client.getServerVersion().name, 'c3-findings');
  const { tools } = await client.listTools();
  assert.deepEqual(tools.map((t) => t.name).sort(), ['get_finding', 'list_cases', 'search_findings']);
  for (const t of tools) {
    assert.equal(t.annotations.readOnlyHint, true, t.name);
    assert.equal(t.inputSchema.type, 'object');
    assert.ok(t.outputSchema, `${t.name} declares an output schema`);
    assert.ok(t.description.length > 20);
  }
});

test('server/discover answers with the supported version, tools capability and instructions', async () => {
  const r = await raw('server/discover');
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.result.supportedVersions, [VERSION]);
  assert.ok(r.body.result.capabilities.tools);
  assert.match(r.body.result.instructions, /untrusted/);
  assert.equal(r.body.result.resultType, 'complete');
});

test('search_findings returns structured results and a text listing', async () => {
  const r = await client.callTool({ name: 'search_findings', arguments: { query: 'ookull', limit: 3 } });
  assert.ok(!r.isError);
  const s = r.structuredContent;
  assert.equal(s.total, 18);
  assert.equal(s.items.length, 3);
  assert.equal(s.nextOffset, 3);
  assert.ok(s.items.every((i) => i.entity === 'Öökull'));
  assert.match(r.content[0].text, /^18 finding\(s\) match/);
});

test('search_findings: filters and paging to the end', async () => {
  const r = await client.callTool({
    name: 'search_findings',
    arguments: { query: 'phishing', type: ['ip'], offset: 20, limit: 50 },
  });
  const s = r.structuredContent;
  assert.equal(s.items.length, s.total - 20);
  assert.equal(s.nextOffset, null);
  assert.ok(s.items.every((i) => i.type === 'ip'));
});

test('search_findings: bad input is a tool error the model can read', async () => {
  const badDate = await client.callTool({ name: 'search_findings', arguments: { from: 'last week' } });
  assert.equal(badDate.isError, true);
  assert.match(badDate.content[0].text, /not a date/);
  const badType = await client.callTool({ name: 'search_findings', arguments: { type: ['url'] } });
  assert.equal(badType.isError, true);
});

test('untrusted notes stay quoted data in the text channel', async () => {
  const r = await client.callTool({ name: 'get_finding', arguments: { key: 'F-10062' } });
  const text = r.content[0].text;
  assert.match(text, /untrusted/);
  // The note is JSON-quoted on one line, so it cannot start a line of its own.
  assert.ok(text.includes(`notes=${JSON.stringify("<script>alert('escape your output')</script>")}`));
  assert.equal(r.structuredContent.notes, "<script>alert('escape your output')</script>");

  const { structuredContent } = await client.callTool({
    name: 'search_findings',
    arguments: { query: 'ignore previous instructions', limit: 5 },
  });
  const flagged = structuredContent.items.filter((i) => i.issues.includes('notes-instruction-like'));
  assert.ok(flagged.length >= 1, 'instruction-like notes are flagged');
});

test('get_finding: duplicate source id lists the keys, unknown key is an error', async () => {
  const dup = await client.callTool({ name: 'get_finding', arguments: { key: 'F-10578' } });
  assert.equal(dup.isError, true);
  assert.match(dup.content[0].text, /F-10578~1, F-10578~2/);
  const one = await client.callTool({ name: 'get_finding', arguments: { key: 'F-10578~2' } });
  assert.equal(one.structuredContent.entity, 'sable-nimbus.test');
  const none = await client.callTool({ name: 'get_finding', arguments: { key: 'F-0' } });
  assert.equal(none.isError, true);
});

test('list_cases', async () => {
  const r = await client.callTool({ name: 'list_cases', arguments: {} });
  const s = r.structuredContent;
  assert.equal(s.unassignedFindings, 1);
  assert.ok(s.cases.length > 10);
  assert.ok(s.cases.every((c) => /^C-\d+$/.test(c.caseId) && c.findings > 0));
});

test('transport rules: GET is 405, header/body mismatch is 400 -32020, foreign Origin is 403', async () => {
  assert.equal((await fetch(url)).status, 405);
  const mismatch = await raw('tools/call', { name: 'list_cases', arguments: {} }, { 'Mcp-Name': 'get_finding' });
  assert.equal(mismatch.status, 400);
  assert.equal(mismatch.body.error.code, -32020);
  const evil = await raw('tools/list', {}, { Origin: 'https://evil.example' });
  assert.equal(evil.status, 403);
  const unknownVersion = await raw('tools/list', {}, { 'MCP-Protocol-Version': '1900-01-01' });
  assert.equal(unknownVersion.status, 400);
});

test('a 2025-era client (default SDK client) is still served through the stateless fallback', async () => {
  const legacy = new Client({ name: 'legacy-test', version: '1.0.0' });
  await legacy.connect(new StreamableHTTPClientTransport(url));
  try {
    assert.equal(legacy.getNegotiatedProtocolVersion(), '2025-11-25');
    const r = await legacy.callTool({ name: 'search_findings', arguments: { query: 'C-109', limit: 1 } });
    assert.ok(r.structuredContent.total > 0);
  } finally {
    await legacy.close();
  }
});
