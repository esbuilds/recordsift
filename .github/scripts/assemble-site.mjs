// Puts the two browser builds together into the folder GitHub Pages publishes: dist/site.
//
//   dist/site/       the demo build (dist/demo): opens on the synthetic family's tree checkup
//   dist/site/app/   the browser build (dist/browser): opens empty, on "Find the weak spots in your family tree file"
//
// Both builds use relative asset paths, so the folder works at the root of a host or under a project
// sub-path such as https://esbuilds.github.io/recordsift/. Build first: npm run build:demo && npm run build:browser
//
//   node .github/scripts/assemble-site.mjs              fails if either build is missing
//   node .github/scripts/assemble-site.mjs --optional   removes dist/site and exits quietly instead
//
// The Pages workflow (.github/workflows/pages.yml) and the Playwright run (web/demo/playwright.config.ts)
// both call this file, so the tests look at the same layout that gets deployed.
import { cpSync, existsSync, rmSync } from 'node:fs';
import { resolve } from 'node:path';

const root = resolve(import.meta.dirname, '../..');
const demo = resolve(root, 'dist/demo');
const browser = resolve(root, 'dist/browser');
const site = resolve(root, 'dist/site');

rmSync(site, { recursive: true, force: true });
const missing = [demo, browser].filter((d) => !existsSync(resolve(d, 'index.html')));
if (missing.length) {
  const message = `Not built: ${missing.join(', ')}. Run: npm run build:demo && npm run build:browser`;
  if (process.argv.includes('--optional')) { console.log(`${message} (dist/site not assembled)`); process.exit(0); }
  console.error(message);
  process.exit(1);
}
if (existsSync(resolve(demo, 'app'))) { console.error('dist/demo already has an app folder; it would be overwritten.'); process.exit(1); }
cpSync(demo, site, { recursive: true });
cpSync(browser, resolve(site, 'app'), { recursive: true });
// Minified bundles drop the licence headers of what they include, so the notices ship as a file next to them.
for (const f of ['LICENSE', 'THIRD_PARTY_NOTICES.md']) cpSync(resolve(root, f), resolve(site, f.replace(/\.md$/, '.txt')));
console.log('Assembled dist/site (demo at /, browser build at /app/).');
