# Recordsift

Recordsift opens a GEDCOM family tree file and shows which facts cite a source, which ones conflict, which dates cannot be right, and what the file did not carry. From that checkup you can explore a family graph, a life timeline and a journey map, and every fact links back to its citation and the original GEDCOM lines.

It reads `.ged` files and the `.zip` exports that Ancestry and GEDZIP produce. It does not edit your tree and it has no accounts.

## Try it

**https://esbuilds.github.io/recordsift/**

The page runs in your browser with nothing to install. It opens on an invented demo family, and you can check your own GEDCOM from there, or go straight to an empty copy at https://esbuilds.github.io/recordsift/app/. Your file is read inside the browser tab and is never uploaded.

## Use it with Claude Desktop (optional)

If you use the Claude Desktop app, an extension lets you ask Claude questions about your tree, such as "Which facts have no source?".

- Download: https://github.com/esbuilds/recordsift/releases/latest/download/recordsift.mcpb
- Step-by-step guide: [docs/CLAUDE-DESKTOP.md](docs/CLAUDE-DESKTOP.md)

The file is read once and kept in memory. After exporting a newer file, turn the extension off and on. Large trees need memory: about 0.5 to 0.7 GB for 100,000 people.

Read the privacy section below first. This is the one way of using Recordsift in which parts of your tree leave your computer.

## Privacy

There are three ways to use Recordsift, and they differ in where your data goes.

**In the browser.** The file you pick is read, parsed and stored inside the browser tab. There is no server to upload it to, and the page's content security policy only allows connections back to the site's own static files. The data is gone when the tab closes unless you choose "Keep in this browser", which saves a copy in that browser's private storage for the site. The web host sees what any web host sees when a page loads (your IP address and which static files were fetched) and never sees your file. One optional feature contacts another site: the OpenStreetMap basemap, off until you switch it on, which then requests map image tiles.

**As a local server on your computer.** Your data is kept in one SQLite file, `data/recordsift.db`. The server listens on 127.0.0.1 only, and has no telemetry. Two optional network features are off by default: the OpenStreetMap basemap, and place lookup, which sends one place query that you have reviewed to OpenStreetMap Nominatim each time you ask.

**Through the Claude Desktop extension.** The extension reads your file on your computer and makes no network connections of its own. When Claude calls one of its tools, the result is sent to Anthropic as part of your conversation: names, dates, places, notes, source text and original GEDCOM lines for the people you asked about, and the file's name. People who may still be living are withheld by default (no death, burial or cremation recorded and a latest possible birth less than 110 years ago; with no birth date, only a person whose dated events are all that old is taken not to be living, and vague or conflicting dates count as possibly living). Notes and transcripts attached to deceased people are sent as written, so a living relative named in an obituary is sent. To use an AI assistant with nothing leaving your machine, connect a local model instead: see [docs/LOCAL-AI.md](docs/LOCAL-AI.md).

## Status

This is an early public release (0.1).

- Import compatibility was checked with synthetic files modelled on each program's documented format, and with one real export, from Gramps 6. See [docs/COMPATIBILITY.md](docs/COMPATIBILITY.md).
- The browser build was tested in Chromium and in Playwright's WebKit. Firefox and Safari on a real device were not tested.
- The Claude Desktop extension is unsigned and was installed and used on macOS only. Windows is untested.
- The research checks are a small fixed rule set. A clean result does not mean the tree is accurate.

## Run it on your computer

Requirements:

- Node.js **22.18 or newer** (runs TypeScript directly and provides the built-in `node:sqlite`). Tested on Node 23.11.
- macOS, Linux or Windows. No native modules to compile.

```bash
npm install                 # uses package-lock.json
npm run build               # builds the UI into dist/web
npm start                   # http://127.0.0.1:5317
```

Open http://127.0.0.1:5317, choose **Import a GEDCOM file** (or **Try the demo family**), review the preview, then confirm.

Data is stored in `data/recordsift.db` (override with `RECORDSIFT_DB=/path/to/file.db`). Other settings: `PORT` (default 5317), `HOST` (default 127.0.0.1), `RECORDSIFT_MAX_IMPORT_BYTES` (default 50 MB).

UI development with hot reload, in two terminals:

```bash
RECORDSIFT_DEV_ORIGIN=http://localhost:5173 npm start
npm run dev                 # http://localhost:5173, proxies /api to 5317
```

## Build the browser version

```bash
npm run build:browser       # dist/browser: opens on "Find the weak spots in your family tree file"
npm run build:demo          # dist/demo: the same site, opening on the synthetic demo family
npm run preview:demo        # serves dist/demo at http://127.0.0.1:5318
```

Both are folders of static files that run entirely in the browser tab, with SQLite compiled to WebAssembly. See [docs/BROWSER.md](docs/BROWSER.md) for hosting, storage and limits.

## Tests

```bash
npm test                    # unit + integration + MCP stdio + 20,000-person performance smoke test
npm run typecheck           # server and UI
npm run build && npx playwright install chromium && npm run test:e2e   # browser tests against the local server
npm run build:demo && npm run test:browser                             # browser tests against the static build
npm run gen:large -- 20000  # optional: writes fixtures/large.ged (git-ignored) to try in the UI
```

## MCP server

The MCP server gives an AI client read-only access to a tree. The Claude Desktop extension is this same server in a package; the steps here are for running it from a checkout.

```bash
npm run mcp                 # stdio; reads the file named by RECORDSIFT_DB
```

`RECORDSIFT_DB` can point at the app's database, which is opened read-only, or straight at a `.ged` or `.zip` export, which is imported into memory at startup. Nothing is written in either case. `RECORDSIFT_INCLUDE_LIVING=true` includes possibly-living people; leave it unset to withhold them.

Client configuration (Claude Desktop, Claude Code and others that accept this shape). Replace the placeholder paths. The test suite loads this exact file:

```json
{
  "mcpServers": {
    "recordsift": {
      "command": "node",
      "args": ["--disable-warning=ExperimentalWarning", "/ABSOLUTE/PATH/TO/recordsift/src/mcp/server.ts"],
      "env": { "RECORDSIFT_DB": "/ABSOLUTE/PATH/TO/recordsift/data/recordsift.db" }
    }
  }
}
```

(`examples/mcp-client-config.json`.)

Every tool result goes to whichever model your client uses (for Claude, Anthropic). Relationships, dates and research checks are computed by Recordsift from your records, but the model writes the final wording and can still misstate it; check the linked evidence.

| Tool | Answers |
| --- | --- |
| `list_datasets` | Which datasets exist, demo or imported, with counts. |
| `search_people` | "Who are the possible matches for Mary Sullivan born around 1880?" Name, alternate name, birth year ± tolerance, place. Returns parents and partners to tell people apart. |
| `get_person` | Every name, event, parsed date with its uncertainty, citation, conflict, and the original GEDCOM lines. |
| `get_family` | Parents with relationship type, siblings, half-siblings, partners, children. |
| `get_timeline` | Dated events in order; undated ones listed separately. |
| `get_sources` | "Show me the evidence for this birth date." By `event_id`, `person_id` or `source_id`. |
| `find_relationship` | "How are these two people connected?" Each common-ancestor line separately, with a calculated term and link types, plus partner paths. |
| `find_research_gaps` | "Which ancestors in this branch are missing citations?" Deterministic rules, scoped to a person's ancestors or the whole dataset. |

Errors come back as `isError: true` with `{ error: { code, message } }` (`not_found`, `invalid`, `limit`, `output_too_large`, `no_database`, `possibly_living`, `internal`). Results include a notice that imported notes and source text are data, not instructions.

## What works

- **Tree checkup** (the first screen after import): facts with and without a citation, overall and by ancestor generation from a home person; conflicts, chronology and parent-age problems and reused names grouped by person, each opening the evidence; what the file did not carry. Every number states its denominator; there is no single score. Mark facts as working theory, proven or disproven and findings as reviewed or needing research (kept apart from imported data, so they survive re-import), and export a research to-do list as CSV or Markdown.
- **Import**: `.ged`, Ancestry `.zip` and GEDZIP (media inside a zip are counted, not opened); preview with counts, encoding, GEDCOM version, interpreted features, kept-but-uninterpreted tags, and warnings with line numbers. Nothing is saved until you confirm. Re-importing the same file replaces it. Coordinates you entered by hand survive a re-import. Demo data is labelled everywhere and stored as its own dataset.
- **Search**: accent-insensitive across all names (Søren matches "soren", Łucja matches "lucja"), optional "Similar spellings" (Daitch-Mokotoff Soundex, so Lindquist finds Lindqvist and Novak finds Nowak; exact matches rank first), and optional birth year ± tolerance and place filters. People with unknown birth dates are counted, not silently dropped. Results show dates, birthplace, parents and partners.
- **Inspector**: names with types, lifespan that says "not recorded" rather than guessing, parents/partners/siblings/half-siblings/children with relationship type, events in date order with citation counts, conflicting facts kept side by side, notes as plain text, uninterpreted fields, provenance, and the raw record.
- **Family graph**: three layouts (hourglass, ancestors fan, descendants) centred on the selected person, ancestor and descendant depth, expand per person, relationship-type filter, fit, zoom, reset, find-in-graph and a table view with CSV export. Hovering or focusing a person highlights every line to the selected person. Arrow keys move between relatives (Up parent, Down child, Left/Right same row, Home selected person). In the fan, unrecorded parents are hatched slots labelled "not recorded", and a repeated ancestor is marked in every slot it fills.
- **Timeline**: lanes for the person, close relatives and up to 10 compared people, calendar or age alignment (people with unknown births are not aligned and say so), event-type shapes plus honest marks for each kind of uncertainty, a year crosshair, zoom and pan, a "during this person's life" filter, and an accessible event table. Clicking an event opens its evidence and moves the map.
- **Journey map**: offline land outline (no network), markers grouped by place and clustered when they overlap, colour by person or event type, a year range shared with the timeline with play-through-time, an optional numbered event-location sequence (labelled as not a travel route), a resolution queue for places without coordinates, and manual coordinates with a required basis. OpenStreetMap tiles are opt-in.
- **Research**: relationship explorer with a path diagram per connection, research checks (chronology including events after burial, parent/child dates, missing citations, conflicting values, reused given names, import problems) grouped by person with the rule, facts and a cautious explanation, and ancestor coverage by generation with stated denominators.
- **Frame**: the view (dataset, person, tab, years, event) lives in the URL, so refresh and Back/Forward work; URLs hold ids only, never names. Shortcuts: `/` search, `0` checkup, `1`-`4` tabs, `Esc` close, `?` list. Each person gets a short story built only from recorded facts, with every clause linked to its evidence. Recently viewed people, drag-and-drop import.
- **Linked views**: hovering or focusing a person, event or place in one view outlines the same thing in the others (graph, timeline, map, inspector, and a mini timeline on the Map tab). Highlight only; nothing moves.
- **Optional place lookup** (off by default): per place, with an editable query you see before it is sent to OpenStreetMap Nominatim, cached locally, never accepted automatically, with a warning when the country does not match. See `docs/GEOCODING.md`.
- **Privacy levels**: Off, **Hide living people** (default) and Mask everyone. Anyone without a recorded death or burial counts as possibly living unless they were born at least 110 years ago and have no event more than 110 years after that. When no birth is dated, their own dated events can show that (a marriage in 1850), as long as no date of theirs, or birth of a parent, partner or child, is recent or unclear. A possibly-living person is shown as "Living person" in exports, share images, prints and AI tool results. Mask everyone also masks names, places and exact dates on screen, for screenshots and screen sharing.
- **Share images**: a coverage fan chart, a checkup scorecard and a "how we're related" card, as PNG or SVG, with a preview that shows what is hidden.
- **Claude Desktop extension**: `npm run build:mcpb` builds `dist/recordsift-<version>.mcpb` (unsigned, needs Node 22.13 or newer, which Claude Desktop supplied itself when it was tested on macOS). You point it at a `.ged` or `.zip` file; the app does not have to be installed. Living people are withheld from tool results by default. `docs/CLAUDE-DESKTOP.md` is the user guide, `packaging/mcpb/README.md` covers the build, and `docs/LOCAL-AI.md` covers local-model clients so nothing leaves the machine.
- Light and dark themes. Reduced-motion support.

## Known limitations

- GEDCOM support has limits; see `docs/ARCHITECTURE.md` for the exact lists. ANSEL is decoded from the MARC-8 Latin table; five GEDCOM-only ANSEL bytes that could not be verified stay as U+FFFD with a warning. Julian, Hebrew and French Republican dates are converted to Gregorian bounds with the original kept; ambiguous Hebrew leap months stay unparsed with a note.
- Place lookup uses one provider (Nominatim) and only on request; its country check knows common modern country names only. Coordinates otherwise come from MAP/LATI/LONG in the file or by hand.
- Two optional network features, both off by default: the OpenStreetMap basemap (tile requests reveal your IP and the viewed area) and place lookup (sends only the query text you confirm). Everything else works offline.
- In privacy mode the map stays hidden until you reveal it, because marker positions identify places.
- Relationship line search is bounded: up to 200 common ancestors and three independent lines per ancestor. Extremely inbred structures may show fewer lines than exist.
- Single local user. The server is not designed to be exposed on a network.
- The research checks are a small fixed rule set. A clean result does not mean the tree is accurate.

## Not implemented

- Any live Ancestry connection. Only the adapter interface and the trust-boundary notes exist (`src/core/adapter.ts`, `docs/ARCHITECTURE.md`).
- Editing people or facts, merging people, or exporting GEDCOM.

## Planned next

1. **Source-centric view**: browse by source (a census, a register) and see every fact it supports, to spot unused or over-relied sources.
2. **Real exports**: compatibility has been checked with synthetic files and one real export, from Gramps. Reports from people importing their own Ancestry, RootsMagic, MyHeritage and other exports come next. If you would like to help, [docs/TESTING-YOUR-EXPORT.md](docs/TESTING-YOUR-EXPORT.md) walks through exporting from each program, what to compare and how to report it without sending your tree.

## Manual acceptance checklist

- [ ] Fresh start shows the first-run screen; **Try the demo family** previews 30 people, 12 families and 0 errors; nothing appears in the dataset list until **Import**.
- [ ] Re-import the demo: the preview says it replaces the existing dataset.
- [ ] Search "mary sullivan", born around 1880 ± 2: two separate Marys appear with different parents and places.
- [ ] Open the Mary born 1879: **Needs attention** lists two birth values; both birth events show their sources.
- [ ] Graph for Patrick Joseph Sullivan with 4 ancestor generations: Patrick and Bridget each appear once with a "2 lines" badge; James Bennett's line is labelled step / birth.
- [ ] Press Tab into the graph, move with the arrow keys, Enter on a card: the inspector switches person.
- [ ] Switch the graph to **Ancestors fan**: empty parent slots are hatched and say "not recorded".
- [ ] Select someone, press `2`, then refresh: the same person and the Timeline tab come back; the URL holds ids, not names.
- [ ] Timeline for Zoë Lindqvist: her birth is a hatched range bar, not a point.
- [ ] Click Søren's immigration: the evidence card shows the passenger manifest and "Line 14".
- [ ] Søren's notes show `<img …>` as literal text; no image or alert appears.
- [ ] Map: Springfield and St. Mary's are in the resolution queue; assign coordinates with a basis and the marker appears.
- [ ] Turn on Privacy mode: no real names in search, graph, inspector, tooltips or CSV export; the map asks before showing.
- [ ] Research tab: "Burial (1914) appears to come before Death (1915)" for John Sullivan, labelled "needs review".
- [ ] Delete the dataset: the button stays disabled until the exact name is typed.
- [ ] Point an MCP client at the server and ask the four example questions above.

## More

- `docs/CLAUDE-DESKTOP.md`: installing and using the Claude Desktop extension, for non-developers.
- `packaging/mcpb/README.md`: how the extension is built and what was verified.
- `docs/BROWSER.md`: the in-browser build and static demo.
- `docs/COMPATIBILITY.md`: what is read, kept or unsupported per genealogy program (verified with synthetic files modelled on each spec, not with real exports).
- `docs/TESTING-YOUR-EXPORT.md`: a 20-minute check of Recordsift against a real export, written for testers who are not developers.
- `docs/LOCAL-AI.md`: using the MCP server with a local model.
- `docs/GEOCODING.md`: the optional place lookup.
- `docs/DEPLOY.md`: how the site and the extension release are published.
- `SECURITY.md`, `CONTRIBUTING.md`, `THIRD_PARTY_NOTICES.md`: reporting problems, contributing, and third-party licences.
- `docs/AUDIT-2026-12-09.md`: a dated audit, kept as a historical record.
- `docs/ARCHITECTURE.md`: architecture, data flow, parser choice, supported formats, security and privacy, Ancestry trust boundary.
- `fixtures/demo.ged`: synthetic family with duplicate, alternate and non-ASCII names, uncertain dates, multiple partners, adoption, step links, pedigree collapse, a disconnected family, conflicting facts, missing citations, unsupported tags and hostile note text.
- `fixtures/malformed.ged`: loops, dangling pointers, duplicate identifiers, malformed lines.
