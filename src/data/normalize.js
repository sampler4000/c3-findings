// Turns one raw record from findings.json into a clean, predictable shape.
// Nothing is silently dropped: every correction is recorded in `issues`
// and the untouched input is kept in `raw`.

export const TYPES = ['domain', 'ip', 'email', 'handle', 'alias', 'wallet'];

// Declared types that mean the same thing as one of TYPES.
const TYPE_ALIASES = {
  ipv4: 'ip',
  ipv6: 'ip',
  'ip-address': 'ip',
  mail: 'email',
  'e-mail': 'email',
  username: 'handle',
  nickname: 'alias',
  pseudonym: 'alias',
};

// Types whose value has a recognisable shape. handle and alias are free text,
// so they can never be inferred and are never overridden.
const SHAPED_TYPES = new Set(['domain', 'ip', 'email', 'wallet']);

const IPV4 = /^(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(\.(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}$/;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const EVM_WALLET = /^0x[0-9a-fA-F]{40}$/;
const DOMAIN = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{1,62}$/i;
const CASE_ID = /^C-\d+$/;

// Text that addresses an AI tool rather than describing the finding.
// Flagged so the UI and the MCP layer can warn; the text itself is kept.
const INSTRUCTION_LIKE =
  /\b(ignore (all |the )?(previous|prior|above|user'?s?)\b|assistant\s*:|system\s*:|note to (an? )?ai\b|do not mention|<\/?important>)/i;
const MARKUP = /<\/?[a-z][^>]*>|&[a-z]+;|&#\d+;/i;

export function inferType(entity) {
  if (IPV4.test(entity)) return 'ip';
  if (EVM_WALLET.test(entity)) return 'wallet';
  if (EMAIL.test(entity)) return 'email';
  if (DOMAIN.test(entity)) return 'domain';
  return null;
}

export function normalizeType(rawType, entity, issues) {
  if (typeof rawType !== 'string' || rawType.trim() === '') {
    issues.push('type-missing');
    return inferType(entity) ?? 'unknown';
  }
  let type = rawType.trim().toLowerCase();
  if (type !== rawType) issues.push('type-format');
  if (TYPE_ALIASES[type]) {
    issues.push('type-alias');
    type = TYPE_ALIASES[type];
  }
  const inferred = inferType(entity);
  if (!TYPES.includes(type)) {
    issues.push('type-unknown');
    return inferred ?? 'unknown';
  }
  if (SHAPED_TYPES.has(type) && inferred && inferred !== type) {
    issues.push('type-mismatch');
    return inferred;
  }
  if (SHAPED_TYPES.has(type) && !inferred) issues.push('type-unverified');
  return type;
}

export function normalizeCaseIds(rawCase, issues) {
  if (rawCase === null || rawCase === undefined || rawCase === '') {
    issues.push('case-missing');
    return [];
  }
  const list = Array.isArray(rawCase) ? rawCase : [rawCase];
  if (list.length > 1) issues.push('case-multiple');
  const out = [];
  for (const item of list) {
    if (typeof item !== 'string') {
      issues.push('case-invalid');
      continue;
    }
    const id = item.trim().toUpperCase();
    if (id !== item) issues.push('case-format');
    if (!CASE_ID.test(id)) issues.push('case-invalid');
    if (!out.includes(id)) out.push(id);
  }
  return out;
}

// Epoch values below this are taken to be seconds, above it milliseconds.
const EPOCH_MS_THRESHOLD = 1e11;

export function normalizeTimestamp(raw, issues) {
  if (raw === null || raw === undefined || raw === '') {
    issues.push('timestamp-missing');
    return null;
  }
  let date;
  if (typeof raw === 'number' || (typeof raw === 'string' && /^\d{9,13}$/.test(raw.trim()))) {
    const n = Number(raw);
    date = new Date(n < EPOCH_MS_THRESHOLD ? n * 1000 : n);
    issues.push('timestamp-epoch');
  } else if (typeof raw === 'string') {
    const s = raw.trim();
    // Without an explicit zone, Date would use the server's local time.
    if (!/(Z|[+-]\d{2}:?\d{2})$/i.test(s)) issues.push('timestamp-no-zone');
    date = new Date(s);
  }
  if (!date || Number.isNaN(date.getTime())) {
    issues.push('timestamp-invalid');
    return null;
  }
  return date.toISOString();
}

// Only http(s) links are ever handed to a browser.
export function normalizeSourceUrl(raw, issues) {
  if (typeof raw !== 'string' || raw.trim() === '') {
    issues.push('source-missing');
    return null;
  }
  const s = raw.trim();
  try {
    const url = new URL(s);
    if (url.protocol === 'http:' || url.protocol === 'https:') return url.href;
    issues.push('source-unsafe');
    return null;
  } catch {
    // "forum.example/thread/88": a host and path without a scheme.
    if (/^[a-z0-9-]+(\.[a-z0-9-]+)+(\/\S*)?$/i.test(s)) {
      issues.push('source-no-scheme');
      return new URL(`https://${s}`).href;
    }
    issues.push('source-invalid');
    return null;
  }
}

export function normalizeNotes(raw, issues) {
  if (raw === null || raw === undefined) {
    issues.push('notes-missing');
    return null;
  }
  if (typeof raw !== 'string') {
    issues.push('notes-invalid');
    return String(raw);
  }
  if (MARKUP.test(raw)) issues.push('notes-markup');
  if (INSTRUCTION_LIKE.test(raw)) issues.push('notes-instruction-like');
  return raw;
}

export function normalizeRecord(raw) {
  const issues = [];
  const rawEntity = typeof raw.entity === 'string' ? raw.entity : String(raw.entity ?? '');
  const entity = rawEntity.trim();
  if (entity !== rawEntity) issues.push('entity-whitespace');
  if (entity === '') issues.push('entity-missing');

  const id = typeof raw.id === 'string' ? raw.id.trim() : String(raw.id ?? '');
  if (id === '') issues.push('id-missing');

  const record = {
    id,
    caseIds: normalizeCaseIds(raw.caseId, issues),
    entity,
    type: normalizeType(raw.type, entity, issues),
    observedAt: normalizeTimestamp(raw.observedAt, issues),
    sourceUrl: normalizeSourceUrl(raw.sourceUrl, issues),
    notes: normalizeNotes(raw.notes, issues),
  };
  if (!('notes' in raw)) {
    // Absent key and explicit null are reported separately.
    issues[issues.indexOf('notes-missing')] = 'notes-absent';
  }
  return { ...record, issues: [...new Set(issues)], raw };
}
