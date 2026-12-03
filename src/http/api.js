import { Router } from 'express';
import { FilterError } from '../search/engine.js';
import { MAX_QUERY_LENGTH } from '../search/text.js';

// JSON API used by the web UI.
//
//   GET /api/findings?q=&type=&caseId=&from=&to=&sort=&limit=&offset=
//   GET /api/findings/:key
//   GET /api/cases
//   GET /api/types
//   GET /api/quality
export function apiRouter(index) {
  const api = Router();

  api.get('/findings', (req, res) => {
    const { q, type, caseId, from, to, sort, limit, offset } = req.query;
    for (const [name, value] of Object.entries({ q, from, to, sort, limit, offset })) {
      if (Array.isArray(value)) throw new FilterError(`${name} may be given only once`);
    }
    if (typeof q === 'string' && q.length > MAX_QUERY_LENGTH) {
      throw new FilterError(`q is longer than ${MAX_QUERY_LENGTH} characters`);
    }
    res.json(index.search({ q, type, caseId, from, to, sort, limit, offset }));
  });

  api.get('/findings/:key', (req, res) => {
    const result = index.get(req.params.key);
    if (!result) return res.status(404).json({ error: 'not_found', message: `no finding ${req.params.key}` });
    if (result.ambiguous) {
      return res.status(409).json({
        error: 'ambiguous_id',
        message: `${req.params.key} is used by ${result.ambiguous.length} different findings in the source data; ask for one of the keys`,
        keys: result.ambiguous,
      });
    }
    res.json(result.finding);
  });

  api.get('/cases', (req, res) => res.json(index.listCases()));
  api.get('/types', (req, res) => res.json(index.types()));
  api.get('/quality', (req, res) => res.json(index.qualityReport()));

  api.use((req, res) => res.status(404).json({ error: 'not_found', message: `no route ${req.method} ${req.path}` }));

  // Express 5 forwards thrown errors and rejected promises here.
  api.use((err, req, res, next) => {
    if (err instanceof FilterError) return res.status(400).json({ error: 'bad_request', message: err.message });
    next(err);
  });

  return api;
}
