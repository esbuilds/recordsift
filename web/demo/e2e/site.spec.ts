// The published site, served the way GitHub Pages serves a project: under /recordsift/, with the demo at the
// top and the empty browser build under app/. Assembled by .github/scripts/assemble-site.mjs (see docs/DEPLOY.md).
// Build first: npm run build:demo && npm run build:browser, then: npm run test:browser
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { test, expect, type Page } from '@playwright/test';
import { SITE_BASE, SITE_URL } from '../playwright.config.ts';

const ROOT = resolve(import.meta.dirname, '../../..');
const SITE = resolve(ROOT, 'dist/site');
const DEMO = resolve(ROOT, 'fixtures/demo.ged');

// Locally the site is only there when both builds were made. In CI a missing site is a failure, not a skip.
test.skip(!existsSync(resolve(SITE, 'index.html')) && !process.env.CI, 'dist/site not assembled: npm run build:demo && npm run build:browser');

/**
 * Watches one page from before it loads. Every request, from the page or its worker, must be a GET with no body
 * for a file of the site under `folder`, and the console must stay free of errors (a blocked request, a Content
 * Security Policy refusal and a failed WebAssembly load all show up there). Nothing may leave this machine.
 */
async function watch(page: Page, folder: string) {
  const requests: string[] = [];
  const problems: string[] = [];
  const origin = new URL(SITE_URL).origin;
  await page.context().route('**/*', async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    requests.push(url.pathname);
    if (url.origin !== origin) { problems.push(`left the site: ${req.method()} ${req.url()}`); return route.abort(); }
    if (req.method() !== 'GET' || req.postDataBuffer() !== null) problems.push(`not a plain GET: ${req.method()} ${req.url()}`);
    if (!url.pathname.startsWith(folder)) problems.push(`outside ${folder}: ${url.pathname}`);
    const file = decodeURIComponent(url.pathname.slice(SITE_BASE.length)) || 'index.html';
    if (!existsSync(resolve(SITE, file.endsWith('/') ? `${file}index.html` : file))) problems.push(`not a file of the site: ${url.pathname}`);
    return route.continue();
  });
  page.on('console', (m) => { if (m.type() === 'error') problems.push(`console error: ${m.text()}`); });
  page.on('pageerror', (e) => problems.push(`page error: ${e.message}`));
  page.on('response', (r) => { if (r.status() >= 400) problems.push(`${r.status()} ${r.url()}`); });
  return { requests, problems };
}

test('the demo opens on the tree checkup under the project sub-path', async ({ page }) => {
  const seen = await watch(page, SITE_BASE);
  await page.goto(SITE_URL);
  await expect(page.locator('.person-head h2')).toHaveText('Mary Sullivan');
  await expect(page.locator('.ck-headline')).toContainText('56 facts');
  await expect(page.locator('.local-bar')).toContainText('Demo data');
  // The view state went into the query string without losing the folder.
  expect(new URL(page.url()).pathname).toBe(SITE_BASE);
  expect(new URL(page.url()).searchParams.get('tab')).toBe('checkup');

  // A reload of that address, and the other tabs (lazy chunks, map styles), still resolve under the folder.
  await page.reload();
  await expect(page.locator('.ck-headline')).toContainText('56 facts');
  await page.getByRole('tab', { name: 'Timeline' }).click();
  await expect(page.locator('g.mark').first()).toBeVisible();
  await page.getByRole('tab', { name: 'Journey map' }).click();
  await expect(page.locator('.leaflet-container')).toBeVisible();
  await page.waitForLoadState('networkidle');

  expect(seen.problems).toEqual([]);
  expect(seen.requests.some((p) => p.startsWith(`${SITE_BASE}assets/`) && p.endsWith('.wasm')), 'SQLite WebAssembly came from the site folder').toBe(true);
  expect(seen.requests.some((p) => /\/assets\/worker-[^/]+\.js$/.test(p)), 'the worker came from the site folder').toBe(true);
});

test('the address without its closing slash is redirected, as on GitHub Pages', async ({ page }) => {
  const seen = await watch(page, SITE_BASE.slice(0, -1));
  await page.goto(SITE_URL.slice(0, -1));
  await expect(page.locator('.ck-headline')).toContainText('56 facts');
  expect(new URL(page.url()).pathname).toBe(SITE_BASE);
  expect(seen.problems).toEqual([]);
});

test('app/ opens empty, and a GEDCOM from the file picker is checked there without a request leaving the folder', async ({ page }) => {
  const seen = await watch(page, `${SITE_BASE}app/`);
  await page.goto(`${SITE_URL}app/`);
  await expect(page.getByRole('heading', { name: 'Find the weak spots in your family tree file' })).toBeVisible();
  await expect(page.locator('.local-bar')).toContainText('Nothing is uploaded');
  await expect(page.locator('.local-bar')).not.toContainText('Demo data');
  await page.waitForLoadState('networkidle');
  const beforeImport = seen.requests.length;

  await page.getByRole('button', { name: 'Import a GEDCOM file' }).click();
  await page.locator('input[type=file]').setInputFiles(DEMO);
  await expect(page.getByRole('heading', { name: 'Review before importing' })).toBeVisible();
  await page.getByLabel('Name for this tree').fill('Sub-path tree');
  await page.getByRole('button', { name: /^(Import|Replace tree)$/ }).click();
  await expect(page.locator('.dataset-pick select')).toContainText('Sub-path tree');
  await expect(page.locator('.ck-headline')).toContainText('56 facts');
  expect(new URL(page.url()).pathname).toBe(`${SITE_BASE}app/`);

  await page.getByLabel('Name', { exact: true }).fill('soren');
  await expect(page.locator('.result')).toHaveCount(1);
  await page.waitForLoadState('networkidle');

  expect(seen.problems).toEqual([]);
  // The import itself asked the host for nothing but, at most, a lazily loaded file of the build.
  expect(seen.requests.slice(beforeImport).filter((p) => !p.startsWith(`${SITE_BASE}app/assets/`))).toEqual([]);
});
