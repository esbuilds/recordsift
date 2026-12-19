// Browser mode: the static demo build, with no API server. Everything a person loads is checked in the page.
// Build first (npm run build:demo), then: npm run test:browser
import { existsSync, readFileSync, statSync } from 'node:fs';
import { resolve } from 'node:path';
import { test, expect, type BrowserContext, type Page } from '@playwright/test';

const ROOT = resolve(import.meta.dirname, '../../..');
const DIST = resolve(ROOT, 'dist/demo');
const DEMO = resolve(ROOT, 'fixtures/demo.ged');
const LARGE = resolve(ROOT, 'fixtures/large.ged');
const TILE_HOST = 'tile.openstreetmap.org';
// A 1x1 PNG, so the opt-in basemap can be exercised without touching the real tile server.
const PIXEL = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');

interface Seen { method: string; url: string; hasBody: boolean }

/** Records every request the browser context makes (page and worker alike) and lets none leave this machine. */
async function record(context: BrowserContext, baseURL: string): Promise<Seen[]> {
  const seen: Seen[] = [];
  await context.route('**/*', async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    seen.push({ method: req.method(), url: req.url(), hasBody: req.postDataBuffer() !== null });
    if (url.origin === new URL(baseURL).origin) return route.continue();
    if (url.hostname === TILE_HOST) return route.fulfill({ status: 200, contentType: 'image/png', body: PIXEL });
    return route.abort();
  });
  return seen;
}

/** Every request must be a plain GET, with no body, for a file that is part of the static build. */
function expectOnlyOwnStaticFiles(seen: Seen[], baseURL: string) {
  const origin = new URL(baseURL).origin;
  for (const r of seen) {
    const url = new URL(r.url);
    expect(url.origin, `request left the site: ${r.method} ${r.url}`).toBe(origin);
    expect(r.method, `not a GET: ${r.url}`).toBe('GET');
    expect(r.hasBody, `request carried a body: ${r.url}`).toBe(false);
    const file = url.pathname === '/' ? 'index.html' : decodeURIComponent(url.pathname.slice(1));
    expect(existsSync(resolve(DIST, file)), `not a file of the build: ${url.pathname}`).toBe(true);
  }
}

async function importOwnFile(page: Page, file: Parameters<Page['setInputFiles']>[1], name: string) {
  await page.getByRole('button', { name: 'Check your own GEDCOM (stays in this browser)' }).click();
  await expect(page.getByRole('heading', { name: 'Import and manage data' })).toBeVisible();
  await page.locator('input[type=file]').setInputFiles(file as string);
  await expect(page.getByRole('heading', { name: 'Review before importing' })).toBeVisible({ timeout: 120_000 });
  await page.getByLabel('Name for this tree').fill(name);
  await page.getByRole('button', { name: /^(Import|Replace tree)$/ }).click();
  await expect(page.locator('.dataset-pick select')).toContainText(name, { timeout: 120_000 });
}

test('opens on the synthetic family, labelled as demo data, requesting only its own static files', async ({ page, context, baseURL }) => {
  const seen = await record(context, baseURL!);
  const started = Date.now();
  await page.goto('/');
  await expect(page.locator('.person-head h2')).toHaveText('Mary Sullivan');
  // The demo lands on the tree checkup, the product's front door.
  await expect(page.locator('.ck-headline')).toContainText('56 facts');
  const loadMs = Date.now() - started;
  await expect(page.locator('.local-bar')).toContainText('Demo data');
  await expect(page.locator('.local-bar')).toContainText('Nothing is uploaded');
  await expect(page.locator('.local-bar')).toContainText('Cleared when this tab closes');
  await expect(page.locator('.dataset-pick select')).toContainText('Demo data (synthetic family)');
  await expect(page.getByRole('button', { name: 'Check your own GEDCOM (stays in this browser)' })).toBeVisible();
  await page.waitForLoadState('networkidle');
  expectOnlyOwnStaticFiles(seen, baseURL!);
  expect(seen.some((r) => r.url.endsWith('.wasm')), 'SQLite WebAssembly is loaded from the site itself').toBe(true);

  const bytes = seen.reduce((n, r) => { const u = new URL(r.url); return n + statSync(resolve(DIST, u.pathname === '/' ? 'index.html' : u.pathname.slice(1))).size; }, 0);
  console.log(`[measure] demo cold load to rendered graph: ${loadMs} ms, ${seen.length} requests, ${(bytes / 1024).toFixed(0)} KiB uncompressed`);
});

test('the demo says what Recordsift is, where a file stays, and offers the Claude extension as optional', async ({ page, context, baseURL }) => {
  const seen = await record(context, baseURL!);
  await page.goto('/');
  const intro = page.locator('.intro');
  await expect(intro.getByRole('heading', { level: 1 })).toHaveText('Find the weak spots in a family tree file');
  await expect(intro).toContainText('Recordsift reads a family tree file (GEDCOM) and gives it a checkup');
  await expect(intro).toContainText('This is an invented family');
  await expect(intro).toContainText('Your file never leaves this device');
  // The introduction sits above the checkup without pushing its headline off a laptop screen.
  await expect(page.locator('.ck-headline')).toBeInViewport();

  // How to get a file out of a genealogy program.
  await intro.getByText('How do I get a GEDCOM file?').click();
  await expect(intro).toContainText('Tree Settings, then Export tree');

  // The extension: optional, says what goes to Anthropic, links to the release asset. Nothing is fetched by showing it.
  await intro.getByText('Optional: ask Claude about your tree').click();
  await expect(intro).toContainText('You do not need this to use Recordsift');
  await expect(intro).toContainText('go to Anthropic');
  await expect(intro).toContainText('The file itself stays on your computer');
  await expect(intro).toContainText('has not been tested on Windows');
  await expect(intro.getByRole('link', { name: 'Download the extension (recordsift.mcpb)' })).toHaveAttribute('href', 'https://github.com/esbuilds/recordsift/releases/latest/download/recordsift.mcpb');

  // The introduction's own button opens the same import dialog, with the same help inside it.
  await intro.getByRole('button', { name: 'Check your own file' }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByRole('heading', { name: 'Import and manage data' })).toBeVisible();
  await expect(dialog.getByText('How do I get a GEDCOM file?')).toBeVisible();
  await dialog.getByRole('button', { name: 'Close' }).click();

  // Hidden once, it stays hidden.
  await intro.getByRole('button', { name: 'Hide this introduction' }).click();
  await expect(intro).toHaveCount(0);
  await page.reload();
  await expect(page.locator('.ck-headline')).toContainText('56 facts');
  await expect(page.locator('.intro')).toHaveCount(0);
  await page.waitForLoadState('networkidle');
  expectOnlyOwnStaticFiles(seen, baseURL!);
});

test.describe('on a phone-sized screen', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  const pageWidth = (page: Page) => page.evaluate(() => ({ scroll: document.documentElement.scrollWidth, client: document.documentElement.clientWidth }));

  test('the first screen is the introduction and the checkup, not a list of names, and nothing scrolls sideways', async ({ page }) => {
    await page.goto('/');
    await expect(page.locator('.ck-headline')).toContainText('56 facts');
    await expect(page.locator('.intro h1')).toBeInViewport();
    // Search is folded behind one button until asked for.
    const toggle = page.getByRole('button', { name: 'Find a person' });
    await expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await expect(page.getByLabel('Name', { exact: true })).toBeHidden();
    let w = await pageWidth(page);
    expect(w.scroll, 'checkup is no wider than the screen').toBeLessThanOrEqual(w.client);

    // The import dialog fits too.
    await page.locator('.intro').getByRole('button', { name: 'Check your own file' }).click();
    const box = await page.getByRole('dialog').boundingBox();
    expect(box!.x).toBeGreaterThanOrEqual(0);
    expect(box!.x + box!.width).toBeLessThanOrEqual(390);
    await page.getByRole('dialog').getByRole('button', { name: 'Close' }).click();

    // Picking someone folds the search again and shows them in the graph.
    await toggle.tap();
    await page.getByLabel('Name', { exact: true }).fill('soren');
    await expect(page.locator('.result')).toHaveCount(1);
    await page.locator('.result').first().tap();
    await expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await expect(page.getByRole('tab', { name: 'Family graph' })).toHaveAttribute('aria-selected', 'true');
    await expect(page.locator('svg.graph .node.focus')).toContainText('Søren Lindqvist');
    for (const tab of ['Timeline', 'Journey map', 'Research', 'Tree checkup']) {
      await page.getByRole('tab', { name: tab }).tap();
      await page.waitForTimeout(250);
      w = await pageWidth(page);
      expect(w.scroll, `${tab} is no wider than the screen`).toBeLessThanOrEqual(w.client);
    }
  });

  test('a checkup finding leads to its evidence card, brought onto the screen', async ({ page }) => {
    await page.goto('/');
    await expect(page.locator('.ck-headline')).toContainText('56 facts');
    const finding = page.locator('.ck-finding', { hasText: 'appears to come before Death' });
    await finding.getByRole('button', { name: /Open evidence\s*: Burial/ }).tap();
    const card = page.locator('.evidence-card');
    await expect(card).toContainText('Burial');
    await expect(card).toBeInViewport({ ratio: 0.9 });
    await expect(page.locator('.person-head h2')).toHaveText('John Sullivan');
    // Opening the person from a finding brings their panel up as well.
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.locator('.ck-finding', { hasText: 'Hans Becker would have been younger than 12' }).getByRole('button', { name: 'Open Frieda Becker' }).tap();
    await expect(page.locator('.person-head h2')).toHaveText('Frieda Becker');
    await expect(page.locator('.person-head h2')).toBeInViewport();
  });

  test('controls are big enough to tap', async ({ page }) => {
    await page.goto('/');
    await expect(page.locator('.ck-headline')).toContainText('56 facts');
    const small = await page.evaluate(() => Array.from(document.querySelectorAll<HTMLElement>('.btn, select, [role=tab], [role=radio], .rs-chip, .search-toggle, .icon-btn'))
      .filter((e) => { const b = e.getBoundingClientRect(); return b.width > 0 && b.height < 32; })
      .map((e) => `${(e.getAttribute('aria-label') ?? e.textContent ?? '').trim().slice(0, 40)}: ${Math.round(e.getBoundingClientRect().height)}px`));
    expect(small).toEqual([]);
  });
});

test('a GEDCOM from the file picker is checked in the page: import, search, person, graph, timeline, with no request made', async ({ page, context, baseURL }) => {
  const seen = await record(context, baseURL!);
  await page.goto('/');
  await expect(page.locator('.person-head h2')).toHaveText('Mary Sullivan');
  await page.waitForLoadState('networkidle');
  const beforeImport = seen.length;

  await importOwnFile(page, DEMO, 'Browser mode tree');
  // Import lands on the tree checkup; the demo family has 56 facts.
  await expect(page.locator('.ck-headline')).toContainText('56 facts');

  // Search, including the accent-insensitive match.
  await page.getByLabel('Name', { exact: true }).fill('soren');
  await expect(page.locator('.result')).toHaveCount(1);
  await page.getByLabel('Name', { exact: true }).fill('Mary Sullivan');
  await page.locator('.filters summary').click();
  await page.getByLabel('Born around').fill('1880');
  await expect(page.locator('.result')).toHaveCount(2);
  await expect(page.locator('.results')).toContainText('Child of John Sullivan and Catherine Walsh');

  // Person, with the conflict the checkup is about.
  await page.locator('.result', { hasText: 'John Sullivan' }).click();
  await expect(page.locator('.person-head h2')).toHaveText('Mary Sullivan');
  await expect(page.locator('.attention')).toContainText('Birth has 2 different recorded values');
  expect(new URL(page.url()).searchParams.get('ds')).toMatch(/^ds_[0-9a-f]{12}$/);

  // Graph: keyboard reachable, and choosing a relative refocuses.
  const graph = page.locator('svg.graph');
  await expect(graph.locator('.node.focus')).toContainText('Mary Sullivan');
  await graph.locator('.node', { hasText: 'Søren Lindqvist' }).focus();
  await page.keyboard.press('Enter');
  await expect(page.locator('.person-head h2')).toHaveText('Søren Lindqvist');
  // Imported text stays text.
  await page.locator('summary', { hasText: 'Notes' }).click();
  await expect(page.locator('.note-text').first()).toContainText('<img src=x onerror=');
  expect(await page.locator('.inspector img').count()).toBe(0);

  // Timeline, down to the source line of one event.
  await page.getByRole('tab', { name: 'Timeline' }).click();
  await page.locator('g.mark[aria-label^="Immigration"]').first().click();
  await expect(page.locator('.evidence-card')).toContainText('Passenger manifest, SS Hekla');

  // Nothing above caused a request other than (at most) a lazily loaded file of the build.
  expectOnlyOwnStaticFiles(seen, baseURL!);
  expect(seen.slice(beforeImport).filter((r) => !/\/assets\//.test(r.url))).toEqual([]);
});

test('same file, same dataset id as the Node server would give it', async ({ page }) => {
  const { createHash } = await import('node:crypto');
  const { readFileSync } = await import('node:fs');
  await page.goto('/');
  await importOwnFile(page, DEMO, 'Id check');
  const expected = `ds_${createHash('sha256').update(readFileSync(DEMO)).digest('hex').slice(0, 12)}`;
  await expect.poll(() => new URL(page.url()).searchParams.get('ds')).toBe(expected);
});

test('place lookup is replaced by one line; coordinates by hand work; map tiles are requested only after opting in', async ({ page, context, baseURL }) => {
  const seen = await record(context, baseURL!);
  await page.goto('/');
  await page.getByLabel('Name', { exact: true }).fill('James Bennett');
  await page.locator('.result').first().click();
  await page.getByRole('tab', { name: 'Journey map' }).click();
  await expect(page.locator('.leaflet-container')).toBeVisible();

  // In browser builds the lookup panel is not rendered at all; one line explains why.
  await expect(page.locator('.geo-panel')).toHaveCount(0);
  await expect(page.locator('.queue')).toContainText('Online place lookup needs the desktop app');
  await expect(page.getByRole('button', { name: 'Look up' })).toHaveCount(0);

  const row = page.locator('.queue-row', { hasText: 'Springfield' });
  await row.getByRole('button', { name: 'Assign coordinates' }).click();
  await row.getByLabel('Latitude').fill('39.78');
  await row.getByLabel('Longitude').fill('-89.65');
  await row.getByLabel(/Basis/).fill('Test basis: county named in letter');
  await row.getByRole('button', { name: 'Save' }).click();
  await expect(page.locator('.queue')).toContainText('Assigned by hand');

  await page.waitForTimeout(300);
  expectOnlyOwnStaticFiles(seen, baseURL!);

  const beforeTiles = seen.length;
  await page.getByLabel('OpenStreetMap basemap (online)').check();
  await expect.poll(() => seen.slice(beforeTiles).length).toBeGreaterThan(0);
  await page.waitForTimeout(300);
  const after = seen.slice(beforeTiles);
  expect(after.every((r) => new URL(r.url).hostname === TILE_HOST && r.method === 'GET' && !r.hasBody), JSON.stringify(after.map((r) => r.url))).toBe(true);
  // A tile address is zoom/x/y and nothing else.
  for (const r of after) expect(new URL(r.url).pathname).toMatch(/^\/\d+\/\d+\/\d+\.png$/);
});

test('data lives in the tab unless "Keep in this browser" is chosen, and the saved copy can be deleted', async ({ page }) => {
  await page.goto('/');
  await importOwnFile(page, DEMO, 'Kept tree');

  // Default: a reload starts clean (only the demo family is back).
  await page.reload();
  await expect(page.locator('.dataset-pick select')).toContainText('Demo data (synthetic family)');
  await expect(page.locator('.dataset-pick select')).not.toContainText('Kept tree');

  await importOwnFile(page, DEMO, 'Kept tree');
  await page.getByRole('button', { name: 'Keep in this browser' }).click();
  await expect(page.locator('.local-bar')).toContainText('Kept in this browser');
  // Changes made after opting in are kept too.
  await page.getByRole('button', { name: /Import \/ manage data/ }).click();
  await page.locator('.dataset-row', { hasText: 'Demo data' }).getByRole('button', { name: /Delete/ }).click();
  await page.getByLabel('Type the tree name to confirm').fill('Demo data (synthetic family)');
  await page.getByRole('button', { name: 'Delete permanently' }).click();
  await expect(page.locator('.dataset-row')).toHaveCount(1);
  await page.getByRole('button', { name: 'Close' }).click();

  await page.reload();
  await expect(page.locator('.dataset-pick select')).toContainText('Kept tree');
  await expect(page.locator('.dataset-pick select')).not.toContainText('Demo data');
  await expect(page.locator('.local-bar')).toContainText('Kept in this browser');
  await page.getByLabel('Name', { exact: true }).fill('soren');
  await expect(page.locator('.result')).toHaveCount(1);

  await page.getByRole('button', { name: 'Delete saved copy' }).click();
  await expect(page.locator('.local-bar')).toContainText('Saved copy deleted');
  await expect(page.getByRole('button', { name: 'Keep in this browser' })).toBeVisible();
  expect(await page.evaluate(async () => { const names: string[] = []; for await (const k of (await navigator.storage.getDirectory() as any).keys()) names.push(k); return names; })).toEqual([]);
  await page.reload();
  await expect(page.locator('.dataset-pick select')).not.toContainText('Kept tree');
  await expect(page.locator('.dataset-pick select')).toContainText('Demo data (synthetic family)');
});

test('a 20,000-person file imports in the page (needs: npm run gen:large -- 20000)', async ({ page, context, baseURL }) => {
  test.skip(!existsSync(LARGE), 'fixtures/large.ged not generated');
  test.setTimeout(300_000);
  const seen = await record(context, baseURL!);
  await page.goto('/');
  await expect(page.locator('.person-head h2')).toHaveText('Mary Sullivan');
  await page.waitForLoadState('networkidle');
  const beforeImport = seen.length;

  await page.getByRole('button', { name: 'Check your own GEDCOM (stays in this browser)' }).click();
  const t0 = Date.now();
  await page.locator('input[type=file]').setInputFiles(LARGE);
  await expect(page.getByRole('heading', { name: 'Review before importing' })).toBeVisible({ timeout: 240_000 });
  const t1 = Date.now();
  await page.getByLabel('Name for this tree').fill('Large synthetic');
  await page.getByRole('button', { name: /^(Import|Replace tree)$/ }).click();
  await expect(page.locator('.dataset-pick select')).toContainText('Large synthetic', { timeout: 240_000 });
  const t2 = Date.now();
  await page.getByLabel('Name', { exact: true }).fill('Zoë Lindqvist');
  await expect(page.locator('.result').first()).toBeVisible();
  const t3 = Date.now();
  await page.locator('.result').first().click();
  await expect(page.locator('svg.graph .node.focus')).toBeVisible();
  const t4 = Date.now();
  console.log(`[measure] 20k file (${(statSync(LARGE).size / 1048576).toFixed(1)} MB): read+parse to review ${t1 - t0} ms, commit to usable ${t2 - t1 - 0} ms (includes typing the name), first search ${t3 - t2} ms, first graph ${t4 - t3} ms`);
  expect(seen.slice(beforeImport).filter((r) => !/\/assets\//.test(r.url))).toEqual([]);
  expectOnlyOwnStaticFiles(seen, baseURL!);
});

test('a file without coordinates still gets a map: places are matched by name offline, from the build\'s own place list', async ({ page, context, baseURL }) => {
  const seen = await record(context, baseURL!);
  await page.goto('/');
  await expect(page.locator('.person-head h2')).toHaveText('Mary Sullivan');
  // Most exports carry no MAP/LATI/LONG; take them out of the demo family.
  const bare = readFileSync(DEMO, 'utf8').split('\n').filter((l) => !/^\d (MAP|LATI|LONG)\b/.test(l)).join('\n');
  await importOwnFile(page, { name: 'no-coords.ged', mimeType: 'text/plain', buffer: Buffer.from(bare) }, 'No coordinates');
  await page.getByLabel('Name', { exact: true }).fill('Mary Sullivan');
  await page.locator('.result').first().click();
  await page.getByRole('tab', { name: 'Journey map' }).click();
  const queue = page.locator('.queue');
  await expect(queue).toContainText('Matched by name');
  await expect(queue.locator('.queue-basis')).toContainText(['Boston', 'GeoNames']);
  await expect(page.locator('.leaflet-interactive').first()).toBeVisible();
  // A bare name stays for the person to place.
  await expect(queue.locator('.queue-row', { hasText: 'Springfield' })).toContainText(/several places have this name|may be ambiguous/);
  expectOnlyOwnStaticFiles(seen, baseURL!);
});
