# Recordsift extension for Claude Desktop (.mcpb)

This folder holds the manifest and launcher for the Claude Desktop extension. The extension is the same read-only MCP server as `npm run mcp`, packed so that Claude Desktop can run it without a terminal.

Status: unsigned. Installed and used in Claude Desktop on macOS on 10 December 2026; Windows is untested. Not submitted to any extension directory.

If you only want to use the extension, read `docs/CLAUDE-DESKTOP.md` instead. This page is for people building or reviewing it.

## Build

```bash
node --disable-warning=ExperimentalWarning scripts/build-mcpb.ts   # or: npm run build:mcpb
```

Output: `dist/recordsift-<version>.mcpb` (about 200 KB) and the unpacked staging folder `dist/mcpb/`. Public releases attach the same file under the fixed name `recordsift.mcpb`, so the download link does not change between versions: https://github.com/esbuilds/recordsift/releases/latest/download/recordsift.mcpb

Contents of the archive:

| File | What it is |
| --- | --- |
| `manifest.json` | From `packaging/mcpb/manifest.json`, with the version taken from `package.json` |
| `server/index.js` | `launcher.cjs`: checks the Node version, then imports the bundle |
| `server/recordsift-mcp.mjs` | `src/mcp/bundle.ts` and everything it imports, as one JavaScript module |
| `server/package.json` | Marks `server/index.js` as CommonJS |
| `LICENSE`, `THIRD_PARTY_NOTICES.md`, `README.md` | MIT licence, licences of the bundled packages, and this file |

## Install

As done in Claude Desktop 6.28899.6 for macOS on 10 December 2026:

1. Settings > Extensions > Advanced settings > Install Extension, then pick the `.mcpb` file. (The Claude Help Center article under Sources gives the path as Settings > Desktop app > Manage next to Extensions, and names Settings > Extensions as the older layout.)
2. Claude Desktop shows a warning that the extension is unsigned.
3. A Configure dialog asks for the two settings below. Save.
4. Switch the extension to Enabled on its page. It does not run until then.

`docs/CLAUDE-DESKTOP.md` has the same steps written for non-developers.

## Settings the user sees

| Setting | Type | Default | Effect |
| --- | --- | --- | --- |
| Family tree file | file, required | none | Passed to the server as `RECORDSIFT_DB`. A `.ged` or `.zip` export is imported into an in-memory database when Claude first calls a tool (about 7 s for 100,000 people on the packaged bundle; Claude Desktop keeps two copies of the server running, and only a copy that is asked reads the file), so the extension works without the app. It is a snapshot: turn the extension off and on to load a newer export. The app's `recordsift.db` is also accepted and opened read-only. The chosen file is never written, and nothing is written to disk. A file with no people in it is refused with a `no_database` error that says what to pick. |
| Include possibly-living people | boolean | off | Passed as `RECORDSIFT_INCLUDE_LIVING`. Only `true`, `1`, `yes` or `on` turn it on; anything else, including an unfilled placeholder, leaves people withheld. |

## Privacy

- The tree file stays on the user's computer. The server only reads it, keeps its working copy in memory and makes no network connections.
- Tool results go to the AI provider behind the client (Anthropic, for Claude Desktop). Every result starts with a notice that says so.
- People who may still be living are withheld by default, using `possiblyLiving` from `src/shared/living.ts` (no death, burial or cremation recorded, and a latest possible birth less than 110 years ago; with no birth date, a birth is inferred only when every dated event of theirs and every dated birth of a parent, partner or child is that old). A withheld person appears as `{ id, withheld: "possibly living" }`. Their facts, and the facts of a family record in which any partner is possibly living, are dropped. Their names are removed from sentences Recordsift composed. Asking for such a person by id returns a `possibly_living` error that states the rule.
- Limit: notes and transcripts attached to deceased people are sent as written, so a living relative named in an obituary is sent. The notice says this.
- Side effect of the rule: an ancestor with no dates at all and no death recorded counts as possibly living, so sparse old branches are withheld until a death or a birth date is recorded, or the user opts in.

## Why it is bundled to JavaScript, and why it still uses node:sqlite

The app itself runs TypeScript directly on Node 22.18 or newer. An extension cannot assume that: Claude Desktop starts `node` for the user, and the MCPB spec says a Node extension must ship its dependencies. So the build:

1. Bundles the server, `@modelcontextprotocol/sdk` and `zod` into one `.mjs` file with Vite (already a dev dependency; nothing new was added). No TypeScript is executed at run time and there is no `node_modules` folder in the archive.
2. Keeps `node:sqlite` as the database layer. It is built into Node, so there is no native module to compile per platform (the usual problem with `better-sqlite3` in extensions) and no WebAssembly SQLite to ship. The cost is a minimum Node version: `node:sqlite` works without a flag from Node 22.13. The manifest declares `compatibility.runtimes.node: ">=22.13.0"`, and the launcher prints a plain message and exits if it is started on anything older.

If Claude Desktop's Node turns out to be older than 22.13 on some users' machines, the fallback is a WebAssembly SQLite build behind the same `Db` interface. That would be a new dependency and was not done here.

## What was verified, and how

| Claim | How it was checked | Result |
| --- | --- | --- |
| Manifest follows the current spec (0.3) | `npx @anthropic-ai/mcpb@2.1.2 validate dist/mcpb/manifest.json` | "Manifest schema validation passes!" |
| The archive is a readable bundle | `npx @anthropic-ai/mcpb@2.1.2 info` and `unzip -t` on the `.mcpb` | Read without errors; reported as not signed |
| The shipped server works from the archive alone | `tests/mcp-bundle.test.ts`: builds the `.mcpb`, unpacks it into an empty temp folder, substitutes `${__dirname}` and `${user_config.*}` in `mcp_config`, starts it, calls tools with the MCP SDK client | 10 tests pass on Node 23.11 (run again on 10 Dec 2026). `RECORDSIFT_TEST_NODE=/path/to/node` starts the packaged server on another Node; an earlier, shorter version of this suite passed that way on Node 22.23 |
| Possibly-living people are withheld by default and sent only on opt-in | Same test, plus `tests/mcp-living.test.ts` | Pass |
| Old Node gets a clear message | Launcher run with a simulated Node 20.11 | Message printed, exit code 1 |
| Claude Desktop ships its own Node.js | Claude Help Center and the mcpb README (see Sources). Neither states a version. | Documented, version not documented |
| Which Node version that is | Read-only inspection of one installed copy (Claude Desktop 6.28899.6 for macOS, 9 Dec 2026): its Electron 45.3.3 framework embeds Node 24.22.3, and the binary contains the `node:sqlite` symbols (`DatabaseSync`, `StatementSync`) | Observation of one build, not a documented guarantee |
| Installs and runs in Claude Desktop on its built-in Node | Installed the unsigned `.mcpb` in Claude Desktop 6.28899.6 for macOS on 10 Dec 2026, tree file set to `fixtures/demo.ged`. Claude Desktop's `main.log`: "Using built-in Node.js for MCP server", launcher line "starting on Node.js 24.23.0 at .../Claude Helper (Plugin).app/..." (not the system Node at /opt/homebrew/bin/node), "ready (tree file, imported into memory ...; possibly-living people: withheld)", "Connected ... (8 tools)" | Pass. A machine without Node takes the same path. The "use built-in Node" setting was on |

Not verified:

- Windows and Linux. The extension has only been installed in Claude Desktop for macOS. The bundle has no platform-specific code.
- Which Node other users get. On the one Mac tested, Claude Desktop used its built-in Node with the "use built-in Node" setting on. What it does with that setting off, or when `compatibility.runtimes.node` is not met, is not stated in the sources below and was not tried.
- How Claude Desktop substitutes an unset optional boolean. The server treats anything other than an explicit yes as "withhold", so the safe behaviour does not depend on the answer.
- Uninstalling, and whether switching the extension off and on re-reads a replaced tree file.

## Signing

The build is unsigned. Claude Desktop installs unsigned bundles from Advanced settings and shows a warning first. To sign one for distribution, use the official CLI on the built file: `npx @anthropic-ai/mcpb sign dist/recordsift-<version>.mcpb --cert cert.pem --key key.pem` (or `--self-signed` for testing), then `npx @anthropic-ai/mcpb verify <file>`.

## Sources

- MCPB repository (specification, CLI, loader code): https://github.com/modelcontextprotocol/mcpb
- Manifest spec, version 0.3, last updated 2025-12-02: https://github.com/modelcontextprotocol/mcpb/blob/main/MANIFEST.md
- CLI reference (validate, pack, sign, verify, info): https://github.com/modelcontextprotocol/mcpb/blob/main/CLI.md
- "Node.js ships with Claude for macOS and Windows": https://github.com/modelcontextprotocol/mcpb/blob/main/README.md
- Anthropic engineering post, "Desktop Extensions: One-click MCP installs" (format overview; .dxt renamed .mcpb on 11 Sep 2025): https://www.anthropic.com/engineering/desktop-extensions
- Claude Help Center, "Getting Started with Local MCP Servers on Claude Desktop" (install steps; "Claude Desktop includes a built-in Node.js environment"): https://support.claude.com/en/articles/10949351-getting-started-with-local-mcp-servers-on-claude-desktop
- Node.js `node:sqlite` documentation (history: added 22.5.0, no flag needed from 22.13.0): https://nodejs.org/api/sqlite.html
