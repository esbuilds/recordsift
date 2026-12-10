# Security

## Reporting a problem

Please report security and privacy problems privately, not in a public issue.

Use GitHub's private reporting form: https://github.com/esbuilds/recordsift/security/advisories/new (the "Report a vulnerability" button on the repository's Security tab). Only the maintainer can read what you send there.

A useful report says which build you used (desktop server, browser build, hosted demo or the Claude Desktop extension), the version or commit, and the steps to reproduce. If a GEDCOM file triggers the problem, send a small made-up file that shows it. Please do not send a real family tree, and do not include details of living people.

This is a small project maintained in spare time. Expect a first reply within about a week. Fixes go into the next release, and the release notes credit the reporter unless you ask otherwise. Only the latest release is supported.

Ordinary bugs with no security or privacy effect belong in the public issue tracker.

## Threat model

Recordsift handles family records, which often describe living people, so the main promise is that the data stays where the user put it. The desktop app is built for one person on one computer: its server listens on 127.0.0.1 only, treats other web pages as hostile (Host, Origin and client-header checks against DNS rebinding and cross-site requests), and has no accounts and no telemetry. The browser build runs entirely in the tab under a Content-Security-Policy with `connect-src 'self'`, so the page cannot send a tree to another origin even if a dependency tried. Imported files are untrusted input: the parser has size, line and depth limits, and imported text is rendered as text, never as HTML. The MCP server and the Claude Desktop extension are read-only, validate every input, and withhold people who may be living unless the user opts in. Two things leave the computer only by the user's choice: the optional OpenStreetMap features (map tiles in every build, place lookup in the desktop app only), both off by default, and whatever an AI client reads through the MCP server, which goes to that client's model provider. Out of scope: other programs or users on the same computer, a compromised browser or operating system, and exposing the desktop server to a network, which it is not designed for.

One limit of the hosted site is worth knowing. A browser keeps saved data per origin, and `esbuilds.github.io` is one origin for every page published under that account. "Keep in this browser" is therefore protected from other websites, but not from other pages on that same host. Host the browser build on an origin of your own if that matters to you.

## Where the design is written down

- `docs/ARCHITECTURE.md`, "Security and privacy": network behaviour, localhost checks, input limits, logging, privacy mode.
- `docs/BROWSER.md`: what stays on the device in the browser build, storage, hosting headers.
- `docs/GEOCODING.md`: exactly what the optional place lookup sends, and when.
- `packaging/mcpb/README.md` and `docs/LOCAL-AI.md`: what the extension sends to an AI provider, how living people are withheld, and how to keep everything local.
- `THIRD_PARTY_NOTICES.md`: the bundled dependencies and their licences.

## What counts as a vulnerability here

Examples: imported text that runs as script or markup; any request to another origin from the browser build other than the opt-in map tiles; a way for a web page to read or change data through the local server; a possibly-living person appearing in MCP results or exports while the setting says to withhold them; a write through the MCP server; a crafted file that hangs or crashes an import past the stated limits.

Not vulnerabilities: someone with access to your user account reading the database file; names of living relatives inside notes or transcripts attached to deceased people being sent to an AI client (this limit is documented, and every tool result carries a notice about it).
