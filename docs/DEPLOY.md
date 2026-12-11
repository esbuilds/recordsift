# Deploying Recordsift

Recordsift has two things to publish: a website on GitHub Pages and a Claude Desktop extension attached to GitHub Releases. Three workflows in `.github/workflows/` do the work. This page lists the settings to click once, how to cut a release, and what each workflow does.

| What | Address |
| --- | --- |
| Repository | https://github.com/esbuilds/recordsift |
| Demo (synthetic family, opens on the tree checkup) | https://esbuilds.github.io/recordsift/ |
| Browser build, empty, for your own file | https://esbuilds.github.io/recordsift/app/ |
| Extension, newest release | https://github.com/esbuilds/recordsift/releases/latest/download/recordsift.mcpb |

None of this has run on GitHub yet. The workflows were linted with actionlint and their steps were run by hand on a Mac. The first real run is the first push.

## One-time settings

Do these in the repository on github.com after the first push.

1. **Settings > Pages > Build and deployment > Source: GitHub Actions.** Until this is set, the Pages workflow fails at its "configure-pages" step with a message that points here. After changing it, open Actions > Pages > Run workflow, or push again.
2. **Settings > Actions > General > Workflow permissions.** The default (read repository contents) is right. Each workflow asks for the extra permissions it needs, so nothing has to be widened here.
3. **Settings > Pages > Enforce HTTPS** should be ticked. It is by default on `github.io`. The "Keep in this browser" feature needs HTTPS.

Optional, and worth doing before inviting contributors:

- **Settings > Branches (or Rules) > protect `main`** and require the checks "Test (Node 22.x)" and "Test (Node 24.x)".
- **Settings > Environments > github-pages.** GitHub creates this environment on the first deployment and limits it to `main`. Leave that limit in place.

No secrets are needed. The workflows use the token GitHub gives each run.

## Cutting a release

The tag and `package.json` must agree, because the extension's manifest takes its version from `package.json`. The release workflow stops if they differ.

```bash
# 1. Set the version (skip for the first release: package.json already says 0.1.0)
npm version 0.2.0 --no-git-tag-version
git commit -am "Version 0.2.0"

# 2. Check locally
npm run typecheck && npm test

# 3. Tag and push
git push origin main
git tag v0.2.0
git push origin v0.2.0
```

For the first release the tag is `v0.1.0`.

A few minutes later the release is at `https://github.com/esbuilds/recordsift/releases/tag/v0.2.0` with two files: `recordsift.mcpb` and `recordsift.mcpb.sha256`. The release notes are the list of changes since the previous tag, written by GitHub. Edit them on the release page if you want a human summary.

Things to know:

- A tag with a hyphen, such as `v0.2.0-rc.1`, is published as a pre-release. The "latest" download address skips pre-releases, so people keep getting the last full release. `package.json` must say `0.2.0-rc.1` for that tag.
- If you write the release by hand on github.com first (choosing a new tag there), the workflow adds the file to your release instead of creating another one.
- If a run fails, fix the cause and re-run it from the Actions tab. To move a tag instead: `git tag -f v0.2.0 && git push -f origin v0.2.0`. Do that only before anyone has downloaded the release.
- The extension is unsigned. Claude Desktop shows a warning when it is installed. `packaging/mcpb/README.md` covers that and the install steps.

After the first release, download the file from the "latest" address above and install it once in Claude Desktop, to confirm that the published file is the one that was tested.

## What each workflow does

### `ci.yml` (CI)

Runs on every push to `main` and every pull request. Two jobs, one on Node 22 and one on Node 24:

1. `npm ci`
2. `npm run typecheck`
3. `npm test`
4. Builds all three outputs: `dist/web`, `dist/demo`, `dist/browser`
5. Installs Chromium for Playwright
6. `npm run test:e2e` (the app against the local Node server)
7. `npm run test:browser` (the demo build, then the assembled site under `/recordsift/`)

If a Playwright run fails, its traces are kept for seven days as an artifact on the run's page.

### `pages.yml` (Pages)

Runs on every push to `main`, or by hand from the Actions tab. It runs the typecheck and unit tests, builds the demo and the browser build, and puts them together with `.github/scripts/assemble-site.mjs`:

```
dist/site/        copy of dist/demo      ->  https://esbuilds.github.io/recordsift/
dist/site/app/    copy of dist/browser   ->  https://esbuilds.github.io/recordsift/app/
```

Before publishing, it serves that folder under `/recordsift/` and runs the browser tests against it, so a build that would break under the sub-path is not deployed. Then it uploads the folder and deploys it with GitHub's Pages actions.

It does not wait for the CI workflow. It runs its own checks instead, so a deployment never depends on a second workflow finishing first.

### `release.yml` (Release)

Runs when a tag starting with `v` is pushed. It checks the tag against `package.json`, runs the typecheck and unit tests (which include building the extension and starting it the way Claude Desktop does), runs `npm run build:mcpb`, copies `dist/recordsift-<version>.mcpb` to `recordsift.mcpb`, and attaches it to the GitHub Release with a SHA-256 file.

### Action versions

Every action is pinned to a commit, with the version in a comment. All of them are GitHub's own; there are no third-party actions. Versions as of 2026-12-10:

| Action | Version |
| --- | --- |
| `actions/checkout` | v7.0.1 |
| `actions/setup-node` | v7.2.0 |
| `actions/configure-pages` | v6.0.0 |
| `actions/upload-pages-artifact` | v5.0.0 |
| `actions/deploy-pages` | v5.0.1 |
| `actions/upload-artifact` | v7.0.2 |

To update one, look up the new tag's commit (`git ls-remote --tags https://github.com/actions/checkout`) and change both the hash and the comment.

## The site layout

Both builds use relative paths for every script, style, font, worker and WebAssembly file, so the same files work at the root of a host or in a folder. The site has no server-side routing: view state lives in the query string of `index.html`.

The demo is the front door because it shows the product with data already in it. Its bar has a "Check your own GEDCOM (stays in this browser)" button that opens the import dialog on the same page. `app/` is the same program without the demo family, for linking people straight to "Find the weak spots in your family tree file".

To look at the site on this computer exactly as Pages will serve it:

```bash
npm run build:demo && npm run build:browser
node .github/scripts/assemble-site.mjs
node web/demo/serve.ts dist/site 5318 /recordsift/
# open http://127.0.0.1:5318/recordsift/ and http://127.0.0.1:5318/recordsift/app/
```

### What a shared `github.io` address means for storage

A browser keeps saved data per origin, and the origin here is `https://esbuilds.github.io`, not the `/recordsift/` folder. Two consequences:

- The demo and `app/` see the same saved copy. Someone who chose "Keep in this browser" in one will find their tree in the other. That is intended.
- Any other project published under `esbuilds.github.io` shares that origin. Its pages could read a tree that a visitor chose to keep, and the page's Content-Security-Policy (`'self'`) treats that project's files as its own. Nothing is uploaded either way, since Pages only serves files. Still, do not publish a project that runs someone else's scripts under the same account's Pages address. A custom domain would give Recordsift an origin of its own; without one, this is the rule to keep.

The default is not affected: unless a visitor asks to keep a copy, the tree lives in the tab's memory and is gone when the tab closes.

### What GitHub sees

GitHub Pages logs what any web host logs when a page loads: IP address, browser, and which static files were requested. It never receives a GEDCOM file or anything read from one. Pages does not add scripts or analytics to the pages it serves. Response headers cannot be set on Pages, so the security policy travels in the page as a `<meta>` tag (see `docs/BROWSER.md`). One part of that policy only works as a header: `frame-ancestors`. Another site can therefore show the Recordsift page inside a frame. It cannot read what is in it.

## Checked and not checked

Checked on a Mac, 2026-12-10: the three builds; the assembled site served at `http://127.0.0.1:5402/recordsift/`, where the demo and `app/` each loaded, imported `fixtures/demo.ged`, and made no request outside their own folder and logged no console errors, with OpenStreetMap tiles requested only after switching the basemap on; the release steps up to the file copy; actionlint on all three workflows.

Not checked: any run on GitHub's runners, the Pages deployment itself, the release upload, and Node 24 (not installed here; Node 22 and 23 were used).
