# Architecture, data flow, security

## Shape

```
GEDCOM file ──► POST /api/import/preview ──► gedcom.ts (decode, tokenize, map) ──► ParsedDataset (in memory, 15 min)
                                                                                       │ user confirms
                                                                                       ▼
                                                     POST /api/import/commit ──► db.ts commitImport (one transaction)
                                                                                       │
                     ┌─────────────────────────────────────────────────────────────────┤ SQLite file (data/recordsift.db)
                     ▼                                                                 ▼
   src/server/http.ts (loopback HTTP + UI)                              src/mcp/server.ts (stdio, read-only DB handle)
                     │                                                                 │
                     └──────────────► src/core/service.ts + src/core/rules.ts ◄────────┘
```

Both front doors call the same functions in `src/core`. Nothing in `src/core` knows about HTTP or MCP.

Two more ways in use the same core:

- The MCP server can be pointed straight at a `.ged` or `.zip` file instead of the app's database. It then imports the file into an in-memory database at startup and writes nothing (`treeOptions` in `src/mcp/server.ts`). The Claude Desktop extension uses this.
- The browser build runs the same route table in a Web Worker on SQLite WebAssembly, with no server. See `docs/BROWSER.md`.

| File | Role |
| --- | --- |
| `src/shared/types.ts` | Domain model shared by server, MCP and UI. |
| `src/core/dates.ts` | GEDCOM date parser, including Julian, Hebrew and French Republican conversion to Gregorian bounds. Every date keeps `raw`, a `kind` and `lo`/`hi` bounds. |
| `src/core/phonetic.ts` | Daitch-Mokotoff Soundex for name-variant search. |
| `src/core/ansel.ts` | ANSEL (MARC-8 Extended Latin) byte decoder. |
| `src/core/gedcom.ts` | Decoder, tokenizer, record mapper, limits, warnings. |
| `src/core/gedzip.ts` | Reads the GEDCOM out of a `.zip` (Ancestry export or GEDZIP) with size, ratio and path checks. Other entries are counted, never opened. |
| `src/core/db.ts` | SQLite schema, transactional import, delete. |
| `src/core/service.ts` | Search (with the name-variant index), person, family, timeline, evidence, graph neighbourhood, relationships, coverage. |
| `src/core/rules.ts` | Deterministic research checks. |
| `src/core/checkup.ts`, `src/core/checkupText.ts` | Tree checkup: sourced-fact counts, findings by person, review marks kept apart from imported data, the research to-do export. |
| `src/core/geocode.ts` | Optional place lookup: allowlist, queue, cache, decisions. See `docs/GEOCODING.md`. |
| `src/shared/living.ts` | The "possibly living" rule. `livingAmong` in `src/core/service.ts` gathers a person's events, marriages and close relatives' births for it; the UI, the research to-do list and the MCP server all use that answer. |
| `src/server/route.ts`, `src/server/routes/checkup.ts` | The API route table and dispatcher, shared by the HTTP server and the browser build. |
| `src/server/http.ts` | What only a network server needs: Host and Origin checks, the client header, static files, response headers. |
| `src/mcp/tree.ts` | Opens the file chosen for the MCP server (GEDCOM, zip or app database) lazily, and turns every failure into a sentence the user can act on. |
| `src/mcp/server.ts`, `src/mcp/living.ts` | The eight read-only MCP tools, and the filter that withholds possibly-living people from their results. |
| `src/core/adapter.ts` | `RecordSourceAdapter` boundary; the GEDCOM file adapter is the only implementation. |
| `web/src` | React UI. All personal text passes through the mask in `mask.ts` (React context in `privacy.tsx`). |
| `web/src/local/` | Browser build only: the Web Worker, the SQLite WebAssembly wrapper and the storage bar. |
| `web/src/research/` | Relationship path diagram (`PathDiagram.tsx`), connecting path diagram (`ConnectionDiagram.tsx`, layout in `layout.ts`) and research view styles. |

## Storage model

Each person, family and source is stored as a JSON document (with every name, event, citation, note and unsupported line inside it) plus a few indexed columns for search (`names_norm`, `places_norm`, `birth_lo`, `birth_hi`). Parent links are a separate table, one row per child-parent pair, so a child can have a birth father, a step father and an adoptive mother at the same time. Places are a separate table because coordinates are editable. Name-variant codes live in their own table, built on first use (see "Search").

Identifiers are `dataset id` + original GEDCOM xref, for example `ds_255ffedb6db1:I9`. The dataset id is the first 12 hex characters of the file's SHA-256, so importing the same bytes again replaces that dataset instead of adding a copy. An edited file is a different dataset; nothing is merged. Names are never used as identifiers and people are never merged.

The original GEDCOM lines for every record are stored and shown in the UI and over MCP.

## Parser selection

Candidates checked on npm on 2026-12-09:

| Package | License | Last publish | Notes |
| --- | --- | --- | --- |
| `read-gedcom` 0.3.2 | MIT | 2022-06 | Typed, handles ANSEL; unmaintained for 4 years. |
| `parse-gedcom` 2.0.1 | ISC | 2022-06 | Superseded by `gedcom`. |
| `gedcom` 3.0.9 (tmcw) | ISC | 2025-12 | Maintained, string input only; its README says ANSEL is not handled. |
| `gedcom-ts` | "SEE LICENSE IN LICENSE" | 2026-09 | Non-standard license; not evaluated further. |

I wrote a small tokenizer instead (`gedcom.ts`, about 80 lines for the line grammar). Reasons: the importer needs line numbers on every warning, limits enforced before tree building, CONC/CONT joining under our control, and every uninterpreted line preserved. None of the maintained options offer those together, and the GEDCOM line grammar is small.

## What import supports

Supported and interpreted (GEDCOM 5.5.1, plus the GEDCOM 7.0 constructs listed below). Fixtures: `fixtures/demo.ged` (5.5.1), `fixtures/gedcom7.ged` (7.0), `fixtures/malformed.ged`, `fixtures/name-variants.ged` (spelling variants for search tests). All synthetic.

- Encodings: UTF-8 (with or without BOM), UTF-16 LE/BE with BOM, Windows-1252 / ANSI. Invalid UTF-8 falls back to Windows-1252 with a warning.
- ANSEL (ANSI Z39.47, MARC-8 Extended Latin): decoded in `ansel.ts`. Spacing characters 0xA1-0xC8 (Ł Ø Đ Þ Æ Œ ʹ · ♭ ® ± Ơ Ư ʼ ʻ ł ø đ þ æ œ ʺ ı £ ð ơ ư ° ℓ ℗ © ♯ ¿ ¡ ß €) and combining diacritics 0xE0-0xFE are mapped. ANSEL writes a diacritic before its letter; the decoder moves it after the letter and normalises to NFC, so `Zo 0xE8 e` becomes `Zoë`. The table was checked row by row against the Library of Congress MARC-8 "Extended Latin (ANSEL)" code table. The two-letter ligature and double tilde (0xEB/0xEC, 0xFA/0xFB) become one U+0361 or U+0360 after the first letter, as that table prefers. 0xCF is read as ß, following the GEDCOM 5.5.1 appendix.
- ANSEL bytes left undecoded: the other GEDCOM-only additions 0xBE, 0xBF, 0xCD, 0xCE and 0xFC (their code points could not be verified against a published table), any unassigned byte, and a diacritic with no letter after it. Each becomes U+FFFD and the `ansel_not_decoded` warning gives the count. A fully decodable file gets no warning.
- Records: INDI, FAM, SOUR, NOTE / SNOTE (as note text; `NOTE @N1@` and GEDCOM 7 `SNOTE @N1@` pointers are resolved to that text wherever notes are read), REPO (name only, attached to sources).
- Names: NAME with slashes, GIVN, SURN, TYPE, citations. NPFX, NSFX, NICK, SPFX, TRAN are kept verbatim but not interpreted.
- Events and attributes: BIRT CHR BAPM DEAT BURI CREM ADOP BARM BASM BLES CHRA CONF FCOM ORDN NATU EMIG IMMI CENS PROB WILL GRAD RETI RESI OCCU EDUC RELI NATI TITL DSCR PROP FACT EVEN; family MARR MARB MARC MARL MARS ENGA DIV DIVF ANUL plus EVEN/FACT/CENS/RESI. Sub-tags DATE, PLAC (with MAP/LATI/LONG), TYPE, AGE, CAUS, SOUR, NOTE.
- Relationships: HUSB/WIFE/CHIL, INDI.FAMC/FAMS (both directions merged, one-sided links warned), FAMC.PEDI, `_FREL`/`_MREL` (per-parent, Family Tree Maker and Legacy style), ADOP.FAMC with ADOP BOTH/HUSB/WIFE.
- Citations: pointer (`SOUR @S1@`) with PAGE, QUAY, DATA.TEXT, NOTE; inline text citations.
- Dates: exact (day, month or year precision), ABT/CAL/EST, BEF, AFT, BET…AND, FROM…TO, INT with phrase, phrase only, dual years (1750/51), and lenient spellings (Abt., about, circa) with a note.
- Real-world export shapes (each reading is recorded in the date's note): month names in Spanish, French, German, Italian and Portuguese, month-day-year order (`Feb 14 1902`), missing spaces (`14Feb1902`), hyphenated year ranges (`1890 - 1895`, read as between), and words like `Unknown` (recorded as no date).
- Julian calendar: `@#DJULIAN@` (5.5.1) and `JULIAN` (7.0), alone or inside ABT, BEF, AFT, BET and FROM/TO. See "Date model".
- Hebrew calendar (`@#DHEBREW@`, `HEBREW`) and French Republican calendar (`@#DFRENCH R@`, `FRENCH_R`), at day, month or year precision and inside the same qualifiers. See "Date model" for what is deliberately left unconverted.
- The `@@` escape. A value that starts with `@@` starts with a literal `@` (GEDCOM 7 and 5.x), and is never read as a pointer, so `NOTE @@N1@` is the text `@N1@`. In a 5.x file every `@@` in a value is one `@` (`me@@example.org`); in a 7.0 file only the leading one is an escape. The stored original lines are unchanged.
- GEDCOM 7 `@VOID@` pointers: never warned about. `HUSB`, `WIFE` or `CHIL @VOID@` is recorded on the family as `explicitUnknown` (the file says the person exists but gives no record), `FAMC`/`FAMS @VOID@` on the person, and `getFamily` returns it. No placeholder person is created. `SOUR @VOID@` keeps the citation and its PAGE with no source.
- Zip containers: an Ancestry `.zip` export or a GEDCOM 7 GEDZIP. The GEDCOM inside is read (`gedzip.ts`); the other files are counted in the preview and never opened. One GEDCOM per archive unless a root `gedcom.ged` exists. Password-protected, multi-part and zip64 archives are refused with a message.
- GEDCOM 7 `PHRASE`: `DATE.PHRASE` is kept as the date's `phrase` (an empty DATE with only a PHRASE is kind `unparsed` with the phrase, and is not reported as a parse problem). `FAMC.PEDI.PHRASE` is appended to the link's `pedigreeRaw`, for example `OTHER (Raised by her godparents)`.

Kept but not interpreted (shown under "Imported fields not interpreted" and counted in the preview): CHAN, `_UID`, GEDCOM 7 `UID` and `EXID` (with EXID.TYPE), RIN, REFN, OBJE, ASSO, ADDR, SUBM, GEDCOM 7 `NO` assertions, DATE.TIME, PHRASE on anything other than dates and pedigrees, any `_CUSTOM` tag, and anything else not listed above.

Not supported: B.C. dates in any calendar, Hebrew years before 1 CE, French Republican years after 14, calendars other than the four above (all kept as written, kind `unparsed`, with a note and the calendar name), and media files (links are kept as written; the files themselves are never opened or shown).

## Date model

Every date carries `raw`, `kind` (exact, approximate, before, after, range, period, unknown, unparsed), `lo`/`hi` decimal-year bounds (`null` = open), and a label. A year-only date spans the whole year, so `1880` is never drawn or compared as 1 Jan 1880.

Julian dates are converted through the Julian Day Number. `raw`, `calendar: 'JULIAN'` and `start`/`end` stay as written, the label reads `4 Oct 1582 (Julian)`, and `lo`/`hi` are the Gregorian bounds, so Julian and Gregorian dates sort and plot on one axis. The note says "Julian date, converted (Gregorian 14 Oct 1582)". A Julian month or year becomes the Gregorian interval it covers. Dual years (`11 FEB 1731/32`) use the later year as before; they are converted only when the Julian calendar is stated. Covered in `tests/julian.test.ts` with the 1582 and 1752 changeovers.

Hebrew and French Republican dates go through the Julian Day Number as well. `raw` and `calendar` (`HEBREW`, `FRENCH_R`) stay as written and the label reads `1 Tishrei 5785 (Hebrew)` or `18 Brumaire year 8 (French Republican)`. Unlike Julian dates, `start`/`end` hold the Gregorian equivalent, because a Hebrew year number is not a Gregorian year and every consumer of `start.y` expects one. The note gives the conversion: "Hebrew date, converted (Gregorian 3 Oct 2024; the Hebrew day begins at sunset the evening before)". A month or year becomes the Gregorian interval it covers, so Hebrew 5785 runs from 3 Oct 2024 to 22 Sep 2025 and is never one point.

- Hebrew: the arithmetic calendar from Dershowitz and Reingold, "Calendrical Calculations" (molad of Tishrei, the postponement rules, variable Cheshvan and Kislev). Month codes TSH CSH KSL TVT SHV ADR ADS NSN IYR SVN TMZ AAV ELL. In a leap year ADR is Adar I, as GEDCOM defines it, and the note says so. `ADS` (Adar II) in a year that is not a leap year is ambiguous (the wrong month or the wrong year), so the date stays `unparsed` with a note. Nothing is guessed.
- French Republican: years 1 to 14 only, with leap years 3, 7 and 11 as observed, 30-day months VEND to FRUC and 5 or 6 complementary days (`COMP`). The leap-year rule for later years was never settled, so a later year stays `unparsed` rather than being projected.
- Checked in `tests/calendars.test.ts` against known equivalences: 1 Tishrei 5785 = 3 Oct 2024, 5 Iyar 5708 = 14 May 1948, 14 Adar II 5784 = 24 Mar 2024, 1 Vendémiaire year 1 = 22 Sep 1792, 18 Brumaire year 8 = 9 Nov 1799, 10 Nivôse year 14 = 31 Dec 1805, and the first day of each Republican year.

Research checks widen approximate dates by ±10 years (`APPROX_TOLERANCE`) and only flag an ordering problem when it holds under every reading of both dates (`a.lo >= b.hi`, bounds exclusive). Open-ended and unparsed dates never trigger chronology findings. Parent ages are the one exception to widening alone: when a parent-age check fails only at the dates as written (a mother born "about 1880" with a child in 1885), it is still reported, with severity `info`, which the checkup shows as "doubtful, not impossible", and wording that says it holds only if the approximate date is close to right.

## Search

`searchPeople` matches each query word as an accent-insensitive substring of any recorded name (`names_norm`), optionally filtered by a birth-year window and a place substring. Primary-name matches rank above alternate-name matches, then by distance from the birth year.

Similar spellings are opt-in: `phonetic: true` in `SearchParams` and on the MCP `search_people` tool, or a leading `~` in the query (`~Novak`), which works through every front door. The "Similar spellings" checkbox in the UI sends the `~` form together with `phonetic=1`, and the HTTP search route accepts either. Each query word then also matches people who have a name word with the same Daitch-Mokotoff Soundex code, so "Sullivan" finds "Sullavan" and "Nowak" finds "Novak". Every exact match ranks above every sounds-like match. A sounds-like result has `match: "phonetic"` and a `matchReasons` entry that starts with "sounds like". It is a lead to check, never a statement that two names or two people are the same, and nothing is merged.

- `src/core/phonetic.ts` holds the coding table: three codes per letter group (start of name, before a vowel, elsewhere), longest group first, adjacent equal codes written once, MN and NM always 66, six digits. Groups with two sounds (CH, CK, C, J, RZ, RS, Polish ą and ę, Romanian ţ) branch, so one name can have several codes. `tests/phonetic.test.ts` checks it against the examples printed with the chart (Auerbach 097400 097500, Peters 734000 739400, Przemysl 746480 794648, Rosochowaciec with eight codes, and others).
- One fold is added on top: a word with "qu" before a vowel is also coded as if written "kv", because the chart treats U as a vowel and V as 7, which keeps Lindquist apart from Lindqvist and Lindkvist. Words of one letter are not coded.
- Storage: table `name_codes (dataset_id, code, person_id)` with that primary key, so a lookup is a key range scan, plus `name_codes_state` with the import stamp and coding version. The tables are not in the base schema. `indexNameCodes` creates and fills them the first time similar spellings are used on a dataset (about a second for 20,000 people), so a database from an older version works without migration. A re-import or a coding change rebuilds them, and deleting a dataset removes its rows. On a read-only handle (the MCP server) the codes are computed in memory instead and nothing is written.
- `PersonRef.surname` is the surname of the primary name as the file gives it (SURN, or the text between slashes), or null. It is read from the stored document, and the last word of a name is never assumed to be a surname.

## Research rules

`rules.ts` runs six rules: `chronology`, `parent_child_dates`, `missing_citation`, `conflicting_values`, `reused_given_name`, `import_problem`. The MCP tool description is built from the `RULES` table, so it lists whatever is there.

- `chronology` also reports an event dated more than a year after a burial or cremation when no death date already covers it. Probate, burial and cremation are expected after death and are skipped.
- `reused_given_name` looks at each family record once. Two children with the same given name (case and accents folded, whole given name, so "Johann Georg" and "Johann Peter" do not match) are reported unless one child's death or burial is certainly before the other's birth. Missing or approximate dates do not clear a pair. The wording says this is often a later child named after one who died and sometimes a duplicate entry; it never says which.

The response carries a `facts` map (label, date, place, citation count for every fact a finding points at) so the UI can show the evidence without more requests.

## Research view

- Relationship path diagram (`web/src/research/PathDiagram.tsx`): one SVG per connection. Common ancestor(s) on the top row, one column per line of descent, rows are generations below the ancestor, the two compared people at the bottom of their columns. Links that are not recorded as birth carry a text label and a dash pattern. Each node is a keyboard-operable button that opens the person; the step list stays available as text.
- Connecting path diagram (`web/src/research/ConnectionDiagram.tsx`): when no common ancestor is recorded, each shortest path over parent, child and partner links is drawn in the same style and tagged "calculated". A parent is one row above its child. Partners sit side by side, joined by a double line labelled "partners", so a partner link cannot be mistaken for a parent or child link. A new column starts at each partner link and wherever the path turns (a shared ancestor or a shared descendant). Parent and child links keep the dash pattern and label of their recorded type.
- Findings are grouped by person, with a rule filter. Each finding expands to the facts involved and buttons to open the people.
- Coverage cells show "n of d" with a bare bar (no track) whose length is n/d.

## Graph layout

Layered (Sugiyama-style) layout through dagre, top to bottom, one row per generation. Each family record becomes a small union node: partners connect into it and children hang from it. That keeps multiple partners readable and avoids a force-directed hairball. Each person is drawn once. A repeated ancestor (pedigree collapse) gets several incoming lines and an "N lines" badge. The server returns a bounded neighbourhood (default 3 up, 2 down, max 400 nodes, depth max 8) and expands one person at a time on request. Each union child carries the merged `pedigree` string and a `links` array with one entry per recorded parent. Each node has `hiddenParents` (allowed by the filter but not shown) and `filteredParents` (recorded but excluded by the `pedigrees` filter), so a client can tell both apart from "not recorded".

Relationship types are encoded by dash pattern and text label, never colour alone: birth solid, type-not-stated thin grey, adopted dashed, step dotted, foster dash-dot, per-parent differences dash-dot with a label.

## Relationship calculation

1. Find common ancestors.
2. Keep a common ancestor only when a line from each person reaches it without passing through any other shared person (vertex-disjoint except the ancestor). Repeated ancestors can give several independent lines, so up to three per ancestor are found.
3. Couples reached through the same people, with the same link types, are one connection.
4. The kinship term comes from the two generation counts (`kinshipTerm`, tested in `tests/kinship.test.ts`). "Half" is used only when the two lines leave the ancestor through different family records; if the family lists one partner, the result says full versus half cannot be determined.
5. Every result is marked `basis: calculated` and says whether every link is a recorded birth link. Adopted, step and foster links make it "not a biological relationship"; unspecified links make it "as recorded, not confirmed biological".

Separately, shortest paths over parent, child and partner edges are listed and drawn so in-law and step connections show up. The response includes a `people` map for every person named in a step.

## Security and privacy

- **Network.** The HTTP server binds to 127.0.0.1 by default and prints a warning for any other `HOST`. No telemetry. Two optional network features, both off by default and explained in the UI: the OpenStreetMap basemap (browser loads tiles; CSP `img-src` allows only `tile.openstreetmap.org`) and per-place lookup through Nominatim (the server contacts only `nominatim.openstreetmap.org`, rate limited, cached; details in `docs/GEOCODING.md`).
- **Localhost is not treated as trusted.** Every request must have an allowed `Host` (blocks DNS rebinding). If an `Origin` is present it must match. Every `/api` request must carry `x-recordsift-client: 1`, which a cross-site page cannot send without a CORS preflight the server never approves. `Sec-Fetch-Site: cross-site` is refused. Covered in `tests/http.test.ts`.
- **Out of scope:** other programs or users on the same computer. They can read the database file, which is created with mode 600 inside a 700 directory.
- **Input limits.** 50 MB upload (`RECORDSIFT_MAX_IMPORT_BYTES`), 3 million lines, 32 KB per line, nesting depth 64, 2,000 listed warnings. For a zip: 20,000 directory entries, the same size limit on the GEDCOM inside, and a refusal when that entry is over 1 MB and claims to expand more than 200 times. Graph, path and ancestor searches have node caps and visited sets, so loops in the data cannot hang them. Loops are reported at import.
- **Imported text is data.** React renders it as text, never as HTML. There is no `dangerouslySetInnerHTML`. Leaflet popups are built with `textContent`. The CSP has no inline scripts. MCP results carry a notice that notes and source text are data, not instructions.
- **MCP.** Opens the app's database read-only, or imports a `.ged` or `.zip` into memory and writes nothing. People who may still be living are withheld from results unless `RECORDSIFT_INCLUDE_LIVING` is an explicit yes (`src/mcp/living.ts`). Eight tools, all read-only, all inputs validated with zod, results bounded (max 100 search results, depth 30, 500 findings, 200,000 characters per response). No SQL, file path, shell or URL inputs. Diagnostics go to stderr only.
- **Logging.** The server logs the error type and the path without the query string. It never logs request bodies or names.
- **Deletion.** Deleting a dataset requires typing its name in the UI and the server checks it again. Rows cascade.
- **Privacy levels.** One mask (`web/src/mask.ts`, provided to components by `web/src/privacy.tsx`) with three levels. Off changes nothing. Hide living people is the default: in exports, share images and printed pages, anyone who counts as possibly living (`src/shared/living.ts`) becomes "Living person" with no dates, places or text. Mask everyone is the screenshot mode described in the rest of this paragraph, called privacy mode elsewhere in the docs. It is used by search results, graph, timeline tooltips, map popups, inspector, research findings and CSV export. It replaces names with stable pseudonyms such as `Person 3K9QZA`, places with `Place 0XW1TB`, drops day and month from dates, and hides notes, source text and raw GEDCOM. The map is hidden until revealed because marker positions identify places. Typed search text is drawn masked as well. Privacy mode is for screenshots and screen sharing, not for hiding data from someone at the keyboard: typing a real name into search still finds the matching (masked) people.
- **Git.** `.gitignore` excludes `data/`, `*.db`, every `.ged` except the synthetic fixtures, and `.env*`.

## Future Ancestry adapter (not built)

`src/core/adapter.ts` defines `RecordSourceAdapter`. A live Ancestry adapter would implement it. Nothing exists yet, and nothing in this repo contacts Ancestry. Before any implementation:

1. Read Ancestry's current terms of service and decide whether automated access is permitted at all. If it is not, stop.
2. Sign-in is interactive in a real browser window that the user drives. Passwords never go into MCP config, environment variables or files.
3. The session lives in an OS-protected store (macOS Keychain or equivalent) or an encrypted profile directory with mode 700. It is never logged or returned to MCP clients.
4. The browser context has an explicit allowlist of destinations, checks every redirect against it, and blocks private and loopback ranges (127/8, 10/8, 172.16/12, 192.168/16, ::1, fc00::/7, link-local) to prevent SSRF through the browser.
5. Run the browser in a separate process with network isolation and no access to the app database. It hands back records through the same preview-then-commit flow as a GEDCOM file.
6. One browser operation at a time, through a queue, with rate limits.
7. Before each operation, confirm the session is authenticated as the expected account, and fail closed if not.
8. Start read-only: tree and record reads only. No DNA data, no messages, no purchases, no edits to the online tree.
9. Before use on a real account: an independent security review and runtime testing against a throwaway account.
10. Do not reuse code from unofficial Ancestry client projects. None was installed or run for this project.
