import express from 'express';
import { fileURLToPath } from 'node:url';
import { apiRouter } from './http/api.js';
import { mcpHandler } from './mcp/server.js';

const PUBLIC_DIR = fileURLToPath(new URL('../public', import.meta.url));
const LOCALHOST = ['localhost', '127.0.0.1', '[::1]'];

export function createApp({ index, logger = console, version = '0.0.0', allowedHosts = LOCALHOST, allowedOrigins = LOCALHOST }) {
  const app = express();
  app.disable('x-powered-by');
  app.set('query parser', 'simple');

  app.use((req, res, next) => {
    res.set({
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
      'X-Frame-Options': 'DENY',
      // The UI renders untrusted text; no inline scripts, nothing from elsewhere.
      'Content-Security-Policy':
        "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
    });
    next();
  });

  app.get('/healthz', (req, res) => res.json({ ok: true, findings: index.size }));
  app.use('/api', apiRouter(index));
  // MCP Streamable HTTP (spec 2026-07-28). The SDK reads the body itself and
  // answers GET/DELETE with 405, as the stateless revision requires.
  app.all('/mcp', mcpHandler(index, {
    version,
    allowedHosts,
    allowedOrigins,
    // The SDK reports requests it rejected (bad headers, unknown version) here
    // as well as real failures. The former are the client's problem: one line.
    onerror: (e) => (/^Rejected inbound request/.test(e.message) ? logger.warn?.(`mcp: ${e.message}`) : logger.error(e)),
  }));

  app.use(express.static(PUBLIC_DIR, { index: 'index.html' }));

  app.use((err, req, res, next) => {
    if (err.type === 'entity.parse.failed') return res.status(400).json({ error: 'bad_request', message: 'invalid JSON' });
    logger.error(err);
    res.status(500).json({ error: 'internal', message: 'internal error' });
  });

  return app;
}
