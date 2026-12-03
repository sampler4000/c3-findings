import { fileURLToPath } from 'node:url';
import { readFile } from 'node:fs/promises';
import { loadFindings } from './data/load.js';
import { FindingIndex } from './search/engine.js';
import { createApp } from './app.js';

const DATA_PATH = process.env.DATA_PATH ?? fileURLToPath(new URL('../data/findings.json', import.meta.url));
const PORT = Number(process.env.PORT ?? 3000);
// Local default is loopback only; the container sets HOST=0.0.0.0.
const HOST = process.env.HOST ?? '127.0.0.1';
// Host and Origin hostnames accepted on /mcp (DNS rebinding protection).
const list = (v, d) => (v ? v.split(',').map((s) => s.trim()).filter(Boolean) : d);
const LOCALHOST = ['localhost', '127.0.0.1', '[::1]'];
const allowedHosts = list(process.env.MCP_ALLOWED_HOSTS, LOCALHOST);
const allowedOrigins = list(process.env.MCP_ALLOWED_ORIGINS, LOCALHOST);
const { version } = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'));

const { findings, skipped } = await loadFindings(DATA_PATH);
const index = new FindingIndex(findings);
const withIssues = findings.filter((f) => f.issues.length).length;
console.log(`loaded ${findings.length} findings from ${DATA_PATH} (${withIssues} with data issues, ${skipped} skipped)`);

const server = createApp({ index, version, allowedHosts, allowedOrigins }).listen(PORT, HOST, () => {
  console.log(`listening on http://${HOST}:${PORT}`);
});

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    console.log(`${signal}, shutting down`);
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(1), 5000).unref();
  });
}
