# Contributing

Thanks for looking. Issues and pull requests are welcome.

## Setup

```bash
npm install
npm run typecheck
npm test
npm run build && npx playwright install chromium && npm run test:e2e
```

Node 22.18 or newer. The README has the rest.

## Rules that matter here

- **No real family data, anywhere.** Not in fixtures, tests, issues, screenshots or pull requests. Every person in `fixtures/` is invented. If a real export shows a bug, reduce it to a few made-up records that still show it. `.gitignore` blocks `.ged`, `.zip` and database files outside the fixture list on purpose.
- **No new network requests.** The app makes none by default. The two optional ones (map tiles, place lookup) are off until the user turns them on, and tests check this. A change that adds a request, a remote font or script, analytics or error reporting will not be merged.
- **The MCP server stays read-only**, and people who may be living stay withheld by default.
- **Dependencies are pinned to exact versions.** A new runtime dependency needs a reason and an entry in `THIRD_PARTY_NOTICES.md`.
- Add or update a test with every behaviour change.

Security or privacy problems: see `SECURITY.md`, and please do not open a public issue.

By contributing you agree that your work is released under the MIT licence in `LICENSE`.
