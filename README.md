# c3-findings

Search and browse OSINT findings (domains, IPs, e-mail addresses, handles,
aliases, crypto wallets) collected during investigations. One Node.js process
serves a JSON API, an MCP endpoint and a small web UI.

> Status: backend done. MCP endpoint, UI and Podman setup are in progress.

## Run

Requires Node.js 20 or newer.

```bash
npm install
npm start          # http://127.0.0.1:3000
npm test           # node:test, no extra tooling
```

| Variable    | Default               | Meaning                          |
|-------------|-----------------------|----------------------------------|
| `PORT`      | `3000`                |                                  |
| `HOST`      | `127.0.0.1`           | the container sets `0.0.0.0`     |
| `DATA_PATH` | `data/findings.json`  | the source file, read at startup |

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
| `notes` addressed to an AI assistant instead of describing the finding | 4 | Flagged `notes-instruction-like`. The MCP layer returns notes as quoted data with this flag, so a model consuming the tools can tell data from instructions. |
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
