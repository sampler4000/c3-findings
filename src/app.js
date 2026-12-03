import express from 'express';
import { apiRouter } from './http/api.js';

export function createApp({ index, logger = console }) {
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

  app.use((err, req, res, next) => {
    if (err.type === 'entity.parse.failed') return res.status(400).json({ error: 'bad_request', message: 'invalid JSON' });
    logger.error(err);
    res.status(500).json({ error: 'internal', message: 'internal error' });
  });

  return app;
}
