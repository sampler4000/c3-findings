import { readFile } from 'node:fs/promises';
import { normalizeRecord } from './normalize.js';

// Accepts the file as shipped ({ _meta, findings: [...] }) or a bare array.
export function extractRecords(json) {
  if (Array.isArray(json)) return json;
  if (json && Array.isArray(json.findings)) return json.findings;
  throw new Error('findings file must be an array or an object with a "findings" array');
}

// The source ids are not unique. Every finding gets a `key` that is: the id
// itself when it is unique, otherwise `<id>~<n>` in file order.
export function normalizeAll(rawRecords) {
  const findings = rawRecords
    .filter((r) => r && typeof r === 'object' && !Array.isArray(r))
    .map(normalizeRecord);

  const counts = new Map();
  for (const f of findings) counts.set(f.id, (counts.get(f.id) ?? 0) + 1);

  const seen = new Map();
  for (const f of findings) {
    if (counts.get(f.id) > 1) {
      const n = (seen.get(f.id) ?? 0) + 1;
      seen.set(f.id, n);
      f.key = `${f.id}~${n}`;
      f.issues.push('id-duplicate');
    } else {
      f.key = f.id;
    }
  }
  return { findings, skipped: rawRecords.length - findings.length };
}

export async function loadFindings(path) {
  const json = JSON.parse(await readFile(path, 'utf8'));
  const { findings, skipped } = normalizeAll(extractRecords(json));
  return { findings, skipped, meta: json?._meta ?? null };
}
