// Analyst UI. No framework and no HTML parsing: every value from the API is put
// into the page as a text node, and matches are wrapped in <mark> elements
// built from the highlight ranges the API returns.

const PAGE_SIZE = 25;

const TYPE_LABELS = {
  domain: 'Domeen',
  ip: 'IP-aadress',
  email: 'E-post',
  handle: 'Kasutajanimi',
  alias: 'Varjunimi',
  wallet: 'Rahakott',
};

// [label, severity] for every issue code the backend can attach.
const ISSUES = {
  'id-duplicate': ['Sama id on lähteandmetes mitmel kirjel', 'warn'],
  'id-missing': ['Id puudub', 'warn'],
  'entity-whitespace': ['Väärtuse ümbert eemaldati tühikud', 'info'],
  'entity-missing': ['Väärtus puudub', 'warn'],
  'type-format': ['Tüübi kirjapilt ühtlustati', 'info'],
  'type-alias': ['Tüüp ühtlustati (nt ipv4 → ip)', 'info'],
  'type-mismatch': ['Tüüp ei vastanud väärtusele ja parandati', 'warn'],
  'type-unknown': ['Tundmatu tüüp, tuletati väärtusest', 'warn'],
  'type-unverified': ['Väärtus ei näe välja nagu see tüüp — kontrolli', 'warn'],
  'type-missing': ['Tüüp puudus', 'warn'],
  'case-missing': ['Juhtum puudub', 'warn'],
  'case-multiple': ['Kuulub mitmesse juhtumisse', 'info'],
  'case-format': ['Juhtumi tunnus ühtlustati', 'info'],
  'case-invalid': ['Juhtumi tunnus on vigane', 'warn'],
  'timestamp-epoch': ['Aeg oli epohh-ajana', 'info'],
  'timestamp-no-zone': ['Ajal puudus ajavöönd', 'warn'],
  'timestamp-invalid': ['Aeg on loetamatu', 'warn'],
  'timestamp-missing': ['Aeg puudub', 'warn'],
  'source-missing': ['Allika link puudub', 'warn'],
  'source-unsafe': ['Ohtlik allika link (javascript:/data:) eemaldati', 'warn'],
  'source-no-scheme': ['Allika lingile lisati https://', 'info'],
  'source-invalid': ['Allika link on vigane', 'warn'],
  'notes-absent': ['Märkmete väli puudub', 'info'],
  'notes-missing': ['Märkmed on tühjad', 'info'],
  'notes-invalid': ['Märkmed polnud tekst', 'warn'],
  'notes-markup': ['Märkmetes on HTML-i — näidatakse tekstina', 'info'],
  'notes-instruction-like': ['Märkmetes on AI-le suunatud käsk — kahtlane sisu', 'warn'],
};

const $ = (id) => document.getElementById(id);
const els = {
  form: $('search-form'),
  q: $('q'),
  types: $('type-filters'),
  caseSel: $('case'),
  from: $('from'),
  to: $('to'),
  sort: $('sort'),
  reset: $('reset'),
  results: $('results'),
  status: $('status'),
  list: $('result-list'),
  pager: $('pager'),
  detail: $('detail'),
};

// ---- tiny DOM helper -------------------------------------------------------

function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else el.setAttribute(k, v === true ? '' : String(v));
  }
  for (const c of children.flat(Infinity)) {
    if (c === null || c === undefined || c === false) continue;
    el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return el;
}

// Text with [start, end) ranges wrapped in <mark>. Ranges come from the API
// and index into this exact string.
function highlighted(text, ranges = []) {
  const frag = document.createDocumentFragment();
  let pos = 0;
  for (const [start, end] of ranges) {
    if (start < pos || end > text.length) continue;
    if (start > pos) frag.append(text.slice(pos, start));
    frag.append(h('mark', {}, text.slice(start, end)));
    pos = end;
  }
  if (pos < text.length) frag.append(text.slice(pos));
  return frag;
}

const dateFmt = new Intl.DateTimeFormat('et-EE', { dateStyle: 'medium', timeStyle: 'short' });
function timeEl(iso) {
  if (!iso) return h('span', { class: 'muted' }, 'aeg teadmata');
  return h('time', { datetime: iso, title: `${iso} (UTC)` }, dateFmt.format(new Date(iso)));
}

function typeBadge(type) {
  return h('span', { class: `type type-${type}` }, TYPE_LABELS[type] ?? type);
}

function issueBadges(issues) {
  const warn = issues.filter((c) => ISSUES[c]?.[1] === 'warn');
  if (!warn.length) return null;
  return h('span', { class: 'flag', title: warn.map((c) => ISSUES[c]?.[0] ?? c).join('\n') }, `⚠ ${warn.length}`);
}

// ---- state <-> URL ---------------------------------------------------------

function readState(search = location.search) {
  const p = new URLSearchParams(search);
  return {
    q: p.get('q') ?? '',
    type: (p.get('type') ?? '').split(',').filter((t) => t in TYPE_LABELS),
    caseId: p.get('case') ?? '',
    from: p.get('from') ?? '',
    to: p.get('to') ?? '',
    sort: p.get('sort') ?? '',
    page: Math.max(1, Number.parseInt(p.get('page') ?? '1', 10) || 1),
    f: p.get('f') ?? '',
  };
}

function writeState(state, { push = false } = {}) {
  const p = new URLSearchParams();
  if (state.q) p.set('q', state.q);
  if (state.type.length) p.set('type', state.type.join(','));
  if (state.caseId) p.set('case', state.caseId);
  if (state.from) p.set('from', state.from);
  if (state.to) p.set('to', state.to);
  if (state.sort) p.set('sort', state.sort);
  if (state.page > 1) p.set('page', String(state.page));
  if (state.f) p.set('f', state.f);
  const url = `${location.pathname}${p.size ? `?${p}` : ''}`;
  if (url === `${location.pathname}${location.search}`) return;
  history[push ? 'pushState' : 'replaceState'](null, '', url);
}

let state = readState();

function update(patch, opts) {
  state = { ...state, ...patch };
  writeState(state, opts);
  render();
}

// ---- data ------------------------------------------------------------------

let searchAbort;
async function api(path, signal) {
  const res = await fetch(path, { signal, headers: { Accept: 'application/json' } });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(body.message ?? `HTTP ${res.status}`);
    err.status = res.status;
    err.body = body;
    throw err;
  }
  return body;
}

function searchUrl(s) {
  const p = new URLSearchParams({ limit: String(PAGE_SIZE), offset: String((s.page - 1) * PAGE_SIZE) });
  if (s.q.trim()) p.set('q', s.q.trim());
  if (s.type.length) p.set('type', s.type.join(','));
  if (s.caseId) p.set('caseId', s.caseId);
  if (s.from) p.set('from', s.from);
  if (s.to) p.set('to', s.to);
  if (s.sort) p.set('sort', s.sort);
  return `/api/findings?${p}`;
}

// ---- rendering -------------------------------------------------------------

function syncControls() {
  if (document.activeElement !== els.q) els.q.value = state.q;
  els.caseSel.value = state.caseId;
  els.from.value = state.from;
  els.to.value = state.to;
  els.sort.value = state.sort;
  for (const input of els.types.querySelectorAll('input')) input.checked = state.type.includes(input.value);
}

// Built once; later renders only update the counts, so a keyboard user
// toggling a checkbox keeps focus on it.
const typeCounts = {};
function buildTypeFilters() {
  els.types.replaceChildren(
    ...Object.entries(TYPE_LABELS).map(([type, label]) => {
      typeCounts[type] = h('span', { class: 'count' }, '');
      return h('label', { class: 'type-option' },
        h('input', { type: 'checkbox', value: type, checked: state.type.includes(type) }),
        h('span', {}, label),
        typeCounts[type],
      );
    }),
  );
}

function renderTypeCounts(counts = {}) {
  for (const [type, el] of Object.entries(typeCounts)) el.textContent = counts[type] ?? 0;
}

function resultItem(item) {
  const href = `?${new URLSearchParams({ ...Object.fromEntries(new URLSearchParams(location.search)), f: item.key })}`;
  return h('li', { class: `result${state.f === item.key ? ' selected' : ''}` },
    h('a', { href, class: 'result-link', 'data-key': item.key },
      h('div', { class: 'result-head' },
        typeBadge(item.type),
        h('span', { class: 'entity' }, highlighted(item.entity, item.highlights?.entity)),
        issueBadges(item.issues),
      ),
      item.notes
        ? h('p', { class: 'notes' }, highlighted(item.notes, item.highlights?.notes))
        : h('p', { class: 'notes muted' }, 'märkmed puuduvad'),
      h('div', { class: 'result-meta' },
        h('span', {}, item.caseIds.length ? item.caseIds.join(', ') : 'juhtumita'),
        timeEl(item.observedAt),
        h('span', { class: 'key' }, item.key),
      ),
    ),
  );
}

function renderPager(total) {
  const pages = Math.ceil(total / PAGE_SIZE);
  if (pages <= 1) return els.pager.replaceChildren();
  const btn = (label, page, disabled) =>
    h('button', { type: 'button', disabled, onclick: () => update({ page }, { push: true }) }, label);
  els.pager.replaceChildren(
    btn('← Eelmine', state.page - 1, state.page <= 1),
    h('span', {}, `Leht ${state.page} / ${pages}`),
    btn('Järgmine →', state.page + 1, state.page >= pages),
  );
}

async function renderResults() {
  searchAbort?.abort();
  searchAbort = new AbortController();
  els.results.setAttribute('aria-busy', 'true');
  try {
    const r = await api(searchUrl(state), searchAbort.signal);
    renderTypeCounts(r.facets.type);
    const first = r.total ? r.query.offset + 1 : 0;
    const last = r.query.offset + r.items.length;
    els.status.textContent = r.total
      ? `${r.total} leidu${state.q.trim() ? ` päringule „${state.q.trim()}”` : ''} · näidatakse ${first}–${last}`
      : 'Midagi ei leitud. Proovi vähem sõnu, sõna algust või eemalda filtrid.';
    els.status.classList.toggle('error', false);
    els.list.replaceChildren(...r.items.map(resultItem));
    renderPager(r.total);
    if (r.total && r.query.offset >= r.total) update({ page: 1 });
  } catch (err) {
    if (err.name === 'AbortError') return;
    els.status.textContent = `Otsing ebaõnnestus: ${err.message}`;
    els.status.classList.toggle('error', true);
    els.list.replaceChildren();
    els.pager.replaceChildren();
  } finally {
    els.results.setAttribute('aria-busy', 'false');
  }
}

function field(label, ...value) {
  return [h('dt', {}, label), h('dd', {}, ...value)];
}

function sourceLink(f) {
  if (f.sourceUrl) {
    return h('a', { href: f.sourceUrl, target: '_blank', rel: 'noopener noreferrer nofollow', class: 'source' }, f.sourceUrl);
  }
  const raw = f.raw?.sourceUrl;
  return h('span', { class: 'muted' },
    raw ? ['link pole avatav: ', h('code', {}, String(raw))] : 'allikas puudub');
}

async function renderDetail() {
  if (!state.f) {
    els.detail.hidden = true;
    document.body.classList.remove('has-detail');
    return;
  }
  els.detail.hidden = false;
  document.body.classList.add('has-detail');
  const close = h('button', { type: 'button', class: 'close', 'aria-label': 'Sulge', onclick: closeDetail }, '×');
  els.detail.replaceChildren(close, h('p', { class: 'muted' }, 'Laen…'));
  let f;
  try {
    f = await api(`/api/findings/${encodeURIComponent(state.f)}`);
  } catch (err) {
    const body = [close, h('h2', {}, state.f)];
    if (err.status === 409) {
      body.push(
        h('p', {}, 'Seda id-d kasutab lähteandmetes mitu erinevat kirjet. Vali üks:'),
        h('ul', {}, err.body.keys.map((k) => h('li', {}, h('a', { href: `?f=${encodeURIComponent(k)}`, 'data-key': k }, k)))),
      );
    } else {
      body.push(h('p', { class: 'error' }, err.status === 404 ? 'Sellist leidu ei ole.' : `Viga: ${err.message}`));
    }
    els.detail.replaceChildren(...body);
    return;
  }

  const issues = f.issues.map((code) => {
    const [label, severity] = ISSUES[code] ?? [code, 'info'];
    return h('li', { class: `issue ${severity}` }, label, ' ', h('code', {}, code));
  });

  const parts = [
    close,
    h('div', { class: 'detail-head' }, typeBadge(f.type), h('h2', { class: 'entity' }, f.entity)),
    h('dl', { class: 'fields' },
      field('Võti', h('code', {}, f.key), f.key !== f.id ? h('span', { class: 'muted' }, ` (lähte-id ${f.id})`) : null),
      field('Juhtum', f.caseIds.length ? f.caseIds.map((c, i) => [i ? ', ' : '', h('a', { href: `?case=${encodeURIComponent(c)}` }, c)]) : h('span', { class: 'muted' }, 'juhtumita')),
      field('Vaadeldud', timeEl(f.observedAt)),
      field('Allikas', sourceLink(f)),
      field('Märkmed', f.notes !== null ? h('p', { class: 'notes-full' }, f.notes) : h('span', { class: 'muted' }, 'puuduvad')),
    ),
    issues.length ? h('section', {}, h('h3', {}, 'Andmete märkused'), h('ul', { class: 'issues' }, issues)) : null,
    f.related.length
      ? h('section', {},
          h('h3', {}, `Sama olem mujal (${f.related.length})`),
          h('ul', { class: 'related' }, f.related.map((r) =>
            h('li', {}, h('a', { href: `?f=${encodeURIComponent(r.key)}`, 'data-key': r.key }, r.key), ' · ', r.caseIds.join(', ') || 'juhtumita', ' · ', timeEl(r.observedAt)))),
        )
      : null,
    h('details', { class: 'raw' }, h('summary', {}, 'Algne kirje'), h('pre', {}, JSON.stringify(f.raw, null, 2))),
  ];
  els.detail.replaceChildren(...parts.filter(Boolean));
  close.focus({ preventScroll: true });
}

function closeDetail() {
  update({ f: '' }, { push: true });
}

let lastSearchKey = '';
function render() {
  syncControls();
  const { f, ...search } = state;
  const key = JSON.stringify(search);
  if (key !== lastSearchKey) {
    lastSearchKey = key;
    renderResults();
  } else {
    for (const li of els.list.children) {
      li.classList.toggle('selected', li.querySelector('a')?.dataset.key === state.f);
    }
  }
  renderDetail();
}

// ---- events ----------------------------------------------------------------

let typing;
els.q.addEventListener('input', () => {
  clearTimeout(typing);
  typing = setTimeout(() => update({ q: els.q.value, page: 1 }), 200);
});
els.form.addEventListener('submit', (e) => {
  e.preventDefault();
  clearTimeout(typing);
  update({ q: els.q.value, page: 1 }, { push: true });
});
els.types.addEventListener('change', () => {
  const type = [...els.types.querySelectorAll('input:checked')].map((i) => i.value);
  update({ type, page: 1 }, { push: true });
});
els.caseSel.addEventListener('change', () => update({ caseId: els.caseSel.value, page: 1 }, { push: true }));
els.from.addEventListener('change', () => update({ from: els.from.value, page: 1 }, { push: true }));
els.to.addEventListener('change', () => update({ to: els.to.value, page: 1 }, { push: true }));
els.sort.addEventListener('change', () => update({ sort: els.sort.value, page: 1 }, { push: true }));
els.reset.addEventListener('click', () => update({ type: [], caseId: '', from: '', to: '', sort: '', page: 1 }, { push: true }));

// In-app links (results, related, case) update state instead of reloading.
document.addEventListener('click', (e) => {
  const a = e.target.closest('a');
  if (!a || a.target === '_blank' || e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
  const url = new URL(a.href, location.href);
  if (url.origin !== location.origin || url.pathname !== location.pathname) return;
  e.preventDefault();
  const p = url.searchParams;
  if (a.dataset.key) update({ f: a.dataset.key }, { push: true });
  else if (p.has('case')) update({ caseId: p.get('case'), page: 1, f: '' }, { push: true });
  else update(readState(url.search), { push: true });
});

document.addEventListener('keydown', (e) => {
  const typingInField = ['INPUT', 'SELECT', 'TEXTAREA'].includes(document.activeElement?.tagName);
  if (e.key === '/' && !typingInField) {
    e.preventDefault();
    els.q.focus();
    els.q.select();
  } else if (e.key === 'Escape' && state.f) {
    closeDetail();
  }
});

window.addEventListener('popstate', () => {
  state = readState();
  render();
});

// ---- start -----------------------------------------------------------------

buildTypeFilters();
api('/api/cases')
  .then(({ cases }) => {
    els.caseSel.append(...cases.map((c) => h('option', { value: c.caseId }, `${c.caseId} (${c.findings})`)));
    els.caseSel.value = state.caseId;
  })
  .catch(() => {});
render();
