# c3-findings

Search and browse OSINT findings (domains, IPs, e-mail addresses, handles,
aliases, crypto wallets) collected during investigations. One Node.js process
serves a JSON API, an MCP endpoint and a small web UI.

## Run with Podman

```bash
podman build -t c3-findings .
podman run --rm -p 127.0.0.1:3000:3000 --read-only --cap-drop ALL c3-findings
# open http://localhost:3000, MCP at http://localhost:3000/mcp
```

or `podman compose up --build`, which uses `compose.yaml` with the same
hardening and a health check.

- **Image:** `node:24-alpine`, production dependencies only (~190 MB). It runs
  as the unprivileged `node` user and works with a read-only root
  filesystem, because the app writes nothing.
- **Tests in the container:** `podman build --target test .` runs the full
  suite on the image's Node version as a separate build stage, so test-only
  dependencies never reach the runtime image.
- **Health check:** `GET /healthz`. To keep `HEALTHCHECK` in the image itself,
  build with `--format docker`, because the OCI format drops it.
- **Shutdown:** `podman stop` sends SIGTERM and the server exits at once,
  without waiting for the 10 s kill.
- **Behind a proxy or another hostname:** add the hostname to
  `MCP_ALLOWED_HOSTS` and, if a browser calls `/mcp`, to
  `MCP_ALLOWED_ORIGINS`. Otherwise `/mcp` answers `403`, which is the DNS
  rebinding protection working as intended.
- **macOS:** start the VM first with `podman machine start`. `podman compose`
  may delegate to `docker-compose`, which is why `compose.yaml` names the
  `Containerfile` explicitly.

Verified with Podman 5.4 (applehv, arm64): image build, the test stage
(52/52), a read-only and non-root run, the health check, an MCP round trip
from the official client negotiating 2026-07-28, and `podman compose up`.

## Run without a container

Requires Node.js 20 or newer.

```bash
npm install
npm start          # UI at http://127.0.0.1:3000, API under /api, MCP at /mcp
npm test           # node:test, no extra tooling
```

| Variable    | Default               | Meaning                          |
|-------------|-----------------------|----------------------------------|
| `PORT`      | `3000`                |                                  |
| `HOST`      | `127.0.0.1`           | the container sets `0.0.0.0`     |
| `DATA_PATH` | `data/findings.json`  | the source file, read at startup |
| `MCP_ALLOWED_HOSTS` | `localhost,127.0.0.1,[::1]` | `Host` header hostnames accepted on `/mcp` |
| `MCP_ALLOWED_ORIGINS` | `localhost,127.0.0.1,[::1]` | `Origin` hostnames accepted on `/mcp` (requests without `Origin` pass) |

## API

All responses are JSON.

### `GET /api/findings`

| Parameter | Example | Notes |
|-----------|---------|-------|
| `q` | `õngitsus 198.51` | free text, terms are AND-ed, `"quotes"` keep a phrase, max 200 chars |
| `type` | `ip,email` or `type=ip&type=email` | `domain`, `ip`, `email`, `handle`, `alias`, `wallet` |
| `caseId` | `C-104` | one or more, case-insensitive |
| `from`, `to` | `2026-10-01`, `2026-10-09T12:00:00Z` | inclusive; a bare date covers the whole day |
| `sort` | `relevance` \| `newest` \| `oldest` | default `relevance` with `q`, otherwise `newest` |
| `limit`, `offset` | `25`, `0` | `limit` is capped at 100 |

```jsonc
{
  "query":  { "q": "õngitsus", "terms": ["õngitsus"], "type": [], "caseId": [], "from": null, "to": null, "sort": "relevance", "limit": 25, "offset": 0 },
  "total":  127,
  "facets": { "type": { "domain": 20, "ip": 22, "email": 18, "handle": 21, "alias": 23, "wallet": 23 } },
  "items": [{
    "key": "F-10300", "id": "F-10300", "caseIds": ["C-138"],
    "entity": "lumen_pixel11", "type": "handle",
    "observedAt": "2026-10-30T15:12:42.000Z",
    "sourceUrl": "https://chat.example/69001",
    "notes": "Kasutaja märgiti õngitsuskampaanias.",
    "issues": [],
    "score": 12,
    "highlights": { "entity": [], "notes": [[17, 25]] }
  }]
}
```

`highlights` holds `[start, end)` ranges in the returned `entity` and `notes`
strings, so a client can mark matches without parsing or injecting HTML.
Type facets ignore the `type` filter, so a filter UI can show what every type
would return.

### Other routes

- `GET /api/findings/:key` returns one finding with its `raw` source record and
  `related` findings (the same entity seen elsewhere). It accepts a key or a
  unique source id. An id shared by several records returns
  `409 {"error":"ambiguous_id","keys":[…]}`.
- `GET /api/cases` returns each case with its finding count, type breakdown and
  first and last observation.
- `GET /api/types` returns the count per type.
- `GET /api/quality` returns every data-quality issue code with the affected keys.
- `GET /healthz`

Bad parameters return `400 {"error":"bad_request","message":…}`.

## MCP

`POST /mcp` serves MCP over Streamable HTTP, following specification
**2026-07-28**. It uses the official TypeScript SDK v2
(`@modelcontextprotocol/server`, `createMcpHandler`), which implements that
revision.

| Tool | Input | Returns |
|------|-------|---------|
| `search_findings` | `query?`, `type?[]`, `caseId?[]`, `from?`, `to?`, `sort?`, `limit?` (1–50, default 10), `offset?` | `{ total, offset, nextOffset, typeCounts, items[] }` |
| `get_finding` | `key` (key or unique source id) | the finding plus `related` findings of the same entity |
| `list_cases` | none | `{ cases[], unassignedFindings }` |

The tools call the same `FindingIndex` as the HTTP API, so the two cannot
give different answers. Each tool declares an input schema and an output
schema, and is annotated `readOnlyHint: true`, `idempotentHint: true` and
`openWorldHint: false`. Results come back as `structuredContent` plus a text
version for clients that only read `content`. Invalid input, such as an
unknown type or an unparseable date, returns `isError: true` with a message
the model can act on. A duplicated source id returns an error that lists the
keys to use instead.

### What 2026-07-28 changes and how this server handles it

- **No sessions and no `initialize` handshake.** Each request carries its
  protocol version and client capabilities in `params._meta`. The server
  creates a fresh `McpServer` per request over the shared read-only index,
  which fits this stateless model with no extra work.
- **`server/discover`** returns `supportedVersions`, the `tools` capability
  and `instructions`.
- **Request headers** (`MCP-Protocol-Version`, `Mcp-Method`, `Mcp-Name`) must
  match the body. A mismatch gets `400` with code `-32020` and an unknown
  version gets `400`. The SDK enforces both, and the tests check them on the
  wire.
- **`GET` and `DELETE` on `/mcp` return `405`.** This revision has no GET
  stream and no session to delete.
- **2025-era clients** (`initialize`, `2025-11-25` and older) are still served
  by the SDK's stateless fallback. Many MCP clients have not moved to
  2026-07-28 yet. Note that the SDK's own `Client` also defaults to 2025 and
  needs `versionNegotiation: { mode: { pin: '2026-07-28' } }`; the tests pin it
  and assert the negotiated version.
- **DNS rebinding protection.** `Host` and `Origin` are checked against an
  allow-list (localhost by default) and anything else gets `403`.

### Untrusted data in tool results

Notes, entities and source links are scraped text. Some notes in this data
are written to an AI assistant rather than describing a finding. The server
does not try to filter or rewrite them, because silently changing evidence
would be worse. It makes the boundary explicit instead:

- The server `instructions` and every text result state that the data is
  untrusted and quoted.
- In the text channel each untrusted value is `JSON.stringify`-ed on a single
  line, so a note cannot start a new line or fake a header or another finding.
- Such notes carry the issue code `notes-instruction-like`, which the model
  sees next to the note.
- The tools are read-only and cannot change anything, so a model that follows
  injected text anyway can only read more findings.

### Try it

```bash
npx @modelcontextprotocol/inspector   # Streamable HTTP, URL http://localhost:3000/mcp
```

Claude Code: `claude mcp add --transport http c3-findings http://localhost:3000/mcp`

## UI

`/` is a single page in Estonian for analysts, built from plain HTML, CSS and
one ES module (`public/`). It has no build step and no framework.

- A search box that updates as you type (200 ms debounce) and focuses on
  <kbd>/</kbd>. Matches are highlighted in the entity and the notes.
- Type filters show how many results each type would give for the current
  query. There are also filters for case, date range and sort order.
- A detail panel shows every field, a link to the source (http(s) only,
  opened with `rel="noopener noreferrer nofollow"`), the data-quality notes in
  plain language, other findings of the same entity, and the raw source
  record. A duplicated source id offers a choice between the records.
- The whole view state is in the URL (`?q=…&type=ip&case=C-104&f=F-10327`), so
  results can be linked and the back button works.
- Findings with a warning-level issue are marked ⚠ in the list, for example
  a type that does not fit the value, an unsafe source link, or a note
  addressed to an AI.

**Untrusted text.** No API value ever goes through an HTML parser. Elements
are built with `createElement` and filled through text nodes, and highlights
are `<mark>` elements built from the API's highlight ranges. A
`<script>` or `<img onerror>` in the notes therefore shows up as text. On top
of that, the CSP forbids inline script, and a test fails if `app.js` uses
`innerHTML` or a similar API.

## Architecture

```
src/
  data/normalize.js   raw record -> clean record + issue codes
  data/load.js        read file, normalise, unique keys
  search/text.js      folding, query parsing, highlight ranges
  search/synonyms.js  Estonian <-> English stems
  search/stem.js      light Estonian suffix stripper
  search/engine.js    FindingIndex: search, get, cases, quality report
  http/api.js         Express routes
  mcp/server.js       MCP tools and the /mcp handler
public/               UI: index.html, app.js, styles.css
  app.js, server.js
```

### Storage and search: in memory

The data set is about 1000 read-only records (290 KB). The server normalises
them once at startup and keeps them in memory. Every query scans all records,
which takes 1–9 ms.

I picked this over SQLite FTS5 or Elasticsearch/OpenSearch because the hard
part here is matching, not volume:

- Analysts paste fragments of IPs and wallets (`100.46`, `b102a0507088`).
  Those are substring matches, which word-based full-text indexes handle badly
  or need an n-gram setup for.
- Estonian and English sit in the same field, and Estonian is heavily
  inflected.
- Diacritics: `Öökull` should be found by `ookull`, and the exact spelling
  should still rank first.

Plain code makes these rules visible and testable (`test/search.test.js`).
The trade-off is that a scan grows linearly with the data and there is no
persistence or writing. Past roughly 100k records, or once findings arrive
continuously, the next step is SQLite FTS5 (trigram tokenizer for fragments
and `unicode61 remove_diacritics` for folding) or OpenSearch with Estonian and
English analysers. `FindingIndex` is the only place that would change.

### Ranking

Per term, the best match across fields counts. Terms are AND-ed and their
scores add up.

| Field | Exact | Start | Word start | Inside |
|-------|-------|-------|------------|--------|
| entity | 100 | 60 | 40 | 20 |
| case id | 80 | 30 | | |
| notes | | 12 | 12 | 4 |
| type name (`wallet`, `rahakott`) | 6 | | | |

Synonym matches score ×0.6 and stem matches ×0.8, and both only count at the
start of a word. An exact match with diacritics gets +2. Ties go to the newer
finding.

### Two languages

- **Folding**: lowercase and strip diacritics, keeping the string length
  unchanged so match offsets stay valid for highlighting.
- **Prefix matching** covers most Estonian inflection in one direction
  (`domeen` → `domeenid`).
- **A light suffix stripper** covers the other direction (`rünnakut` →
  `rünnak`, `kontrollida` → `kontroll`). It only applies to alphabetic words
  of 6 or more letters.
- **A curated ET↔EN stem list** (`synonyms.js`): `õngitsus` finds
  "phishing", `encrypted` finds "Šifreeritud", `"kaks korda"` finds "twice".

This is not a morphological analyser. Full coverage would need Vabamorf or
similar and is out of proportion for this data. Extending the list means
adding a line.

## Data: what was found and how it is handled

The source has 1032 records. 151 of them have at least one issue. Each
correction is stored as an issue code on the finding (`issues`), the original
record stays available as `raw`, and `GET /api/quality` lists them all.
Nothing is dropped.

| Issue | Count | Handling |
|-------|-------|----------|
| `observedAt` in three formats: ISO `Z` (730), ISO `+03:00` (180), epoch milliseconds as a number (122) | 122 epoch | Everything becomes UTC ISO 8601. Epoch below 1e11 is read as seconds, otherwise milliseconds. A string without a zone is flagged (none in this data). |
| `type` written inconsistently: `IP`, `Domain`, `ALIAS`, `Handle`, `" email "` | 5 | trimmed and lowercased |
| `type` aliases: `ipv4` | 1 | mapped to `ip` |
| `type` contradicts the entity: `ipv4` on `tundra-ember.test`, `Domain` on `192.0.2.14` | 2 | The entity's shape wins for shaped types (ip, domain, email, wallet). |
| unknown `type`: `url` on an e-mail address | 1 | inferred from the entity |
| `type: "IP"` on `zephyr_raven92` | 1 | **Kept as ip and flagged `type-unverified`.** A handle and an alias cannot be told apart reliably, so I do not guess. |
| duplicate `id`: `F-10578` and `F-10401`, each used by two different records | 4 | Both records are kept with keys `<id>~1` and `<id>~2`. Looking up the bare id returns 409 with both keys. |
| `caseId` as an array `["C-104","C-122"]` | 1 | The finding belongs to both cases. |
| `caseId: null` | 1 | Counted as unassigned in `/api/cases`. |
| `caseId: " c-1xx"` | 1 | trimmed and uppercased |
| `notes` missing (key absent 4, `null` 3) | 7 | `notes: null`; absent and null are flagged separately |
| `notes` with HTML or script (`<script>`, `<img onerror>`, `<a href="javascript:">`, `<b>`, `<mark>`, `&lt;`) | 7 | **Kept verbatim and never interpreted.** The API returns JSON strings, the UI renders text nodes only, and a strict CSP is set. `&lt;` stays literal because the data does not say whether entities were meant to be decoded. |
| `notes` addressed to an AI assistant instead of describing the finding | 4 | Flagged `notes-instruction-like`. The MCP layer returns notes as quoted data with this flag, so a model consuming the tools can tell data from instructions (see [MCP](#untrusted-data-in-tool-results)). |
| `sourceUrl` of `javascript:` or `data:` | 2 | `sourceUrl: null` (no link); the raw value stays in `raw` |
| `sourceUrl` empty | 1 | `null` |
| `sourceUrl` without a scheme (`forum.example/thread/88`) | 1 | Assumed `https://` and flagged. |
| leading or trailing whitespace in `entity` | 4 | trimmed |

Other assumptions:

- The same entity appearing in several records or cases is normal (85 type
  and entity pairs repeat). They are not merged. A finding's detail lists
  them under `related`.
- Notes always refer to their own entity. They never link findings to each
  other, so no graph is built.
- `_meta` (`generatedWithSeed`, `count`) is informational only. The file is
  read as either `{ findings: [...] }` or a bare array.

## Open questions

The task leaves these open. Each is answered here by an assumption.

- Should epoch timestamps be read as UTC? Assumed yes.
- Is `alias` vs `handle` a real distinction for analysts? Kept as separate
  types and not inferred.
- Should a duplicate id be an error or two observations? Treated as two
  separate findings.
