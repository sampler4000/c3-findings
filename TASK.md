# C3 kodutöö — leidude otsing

Allikas: https://cyber.politsei.ee/kuulutused/ (avatud 2026-12-03, 4/5 flagi)
Kandideerimine: https://talendipank.ee/toopakkumine/tarkvaraarendaja-Z2Tjaj
(märkuste lahtrisse: avaliku Git-repo link + avamiskood)

## Ülesanne

Analüütik otsib ja sirvib uurimistes kogutud leide (domeen, IP, e-post,
kasutajanimi, pseudonüüm, krüptorahakott). Igal leiul on allikas, ajatempel,
märkmed ja juhtum.

1. **Backend (Node.js)**: laadi `data/findings.json`, vabatekstiotsing olemi
   ja märkmete järgi (eesti + inglise keel). HTTP API otsinguks, filtrid,
   üks kirje id järgi. Põhjenda andmete hoidmise/otsingu valikut.
2. **MCP**: tööriistad `search_findings`, `get_finding`, `list_cases`;
   Streamable HTTP otspunktil `/mcp`, spec 2026-07-28.
3. **UI**: otsingukast, tulemuste loend vaste esiletõstuga, filter tüübi järgi,
   detailvaade lingiga allikale. Kasutatav ja korrektne, ei pea olema ilus.
4. **Podman**: lahendus peab jooksma Podmaniga.

Saata: avalik Git-repo, **ära squashi** (töö käik peab näha olema).
README: seadistus ja käivitus, arhitektuuriotsused, andmetega seotud eeldused
ja kompromissid. AI-tööriistad lubatud. Ülesandes ja andmetes on teadlikult
ebaselgusi — märka ja dokumenteeri.

## Andmete esmane ülevaade (1032 kirjet)

`{ _meta: {description, generatedWithSeed: 1337, count}, findings: [...] }`
Väljad: `id, caseId, entity, type, sourceUrl, observedAt, notes`.

- **type**: 6 põhitüüpi (wallet, domain, email, ip, alias, handle) + kõrvalekalded:
  `ipv4`, `" email "`, `Domain`, `IP`, `ALIAS`, `Handle`; `url` (tegelikult e-post);
  `ipv4` kirjel on olemiks domeen → tüüp ja olem ei klapi.
- **id**: duplikaadid `F-10578` ja `F-10401` (kumbki 2 eri kirjega).
- **caseId**: 1 massiiv (`["C-104","C-122"]`), 1 `null`, 1 `" c-1xx"` (tühik + väiketäht).
- **observedAt**: 730× ISO `Z`, 180× ISO `+03:00`, 122× epohh-millisekundid (number).
- **notes**: 4 puudu, 3 `null`; eesti ja inglise segamini; mõnes märkmes on
  HTML/skriptid (`<script>`, `<img onerror>`, `<a href="javascript:">`, `<mark>`, `<b>`)
  ja tekst, mis on mõeldud MCP kaudu mudelit mõjutama → väljund alati escape'ida,
  MCP vastustes käsitleda märkmeid andmena.
- **sourceUrl**: `javascript:` URL, `data:text/html` URL, tühi string, skeemita
  `forum.example/...` → allika link ainult http(s) puhul klikitav.
- **entity**: 4 kirjel ümbritsevad tühikud; 85 (tüüp, olem) paari korduvad
  (sama olem mitmes juhtumis/allikas — mitte tingimata viga).
- Täpitähed olemites (nt `Öökull`) → otsing peab olema diakriitikutundlik/-tundetu
  teadlikult valitud.
