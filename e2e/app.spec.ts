import { test, expect, type Page } from '@playwright/test';
import { fileURLToPath } from 'node:url';

const DEMO = fileURLToPath(new URL('../fixtures/demo.ged', import.meta.url));
test.describe.configure({ mode: 'serial' });

async function importFile(page: Page) {
  await page.goto('/');
  await page.getByRole('button', { name: /Import a GEDCOM file|Import \/ manage data/ }).first().click();
  await page.locator('input[type=file]').setInputFiles(DEMO);
  await expect(page.getByRole('heading', { name: 'Review before importing' })).toBeVisible();
  await expect(page.locator('.stats')).toContainText('30');
  await page.getByLabel('Name for this tree').fill('Browser test tree');
  await page.getByRole('button', { name: /^(Import|Replace tree)$/ }).click();
  await expect(page.locator('.dataset-pick select')).toContainText('Browser test tree');
}

test('first run says what Recordsift is, that the file stays on this computer, and how to get a GEDCOM', async ({ page }) => {
  await page.goto('/');
  const welcome = page.locator('main.welcome');
  await expect(welcome.getByRole('heading', { level: 1 })).toHaveText('Find the weak spots in your family tree file');
  await expect(welcome).toContainText('Recordsift reads a family tree file (GEDCOM) and gives it a checkup');
  await expect(welcome).toContainText('Your file stays on this computer. Nothing is uploaded and there is no account.');
  await expect(page).toHaveTitle(/Recordsift/);
  await expect(welcome.getByRole('button', { name: 'Import a GEDCOM file' })).toBeVisible();
  await expect(welcome.getByRole('button', { name: 'Try the demo family' })).toBeVisible();

  await welcome.getByText('How do I get a GEDCOM file?').click();
  await expect(welcome).toContainText('Tree Settings, then Export tree');
  await welcome.getByText('Optional: ask Claude about your tree').click();
  await expect(welcome).toContainText('You do not need this to use Recordsift');
  await expect(welcome).toContainText('go to Anthropic');
  await expect(welcome.getByRole('link', { name: /Download the extension/ })).toHaveAttribute('href', 'https://github.com/esbuilds/recordsift/releases/latest/download/recordsift.mcpb');

  // The file button can be reached and seen from the keyboard: the focus ring is drawn on its visible label.
  await welcome.getByRole('button', { name: 'Import a GEDCOM file' }).click();
  await page.locator('input[type=file]').focus();
  await page.keyboard.press('Shift+Tab');
  await page.keyboard.press('Tab');
  await expect(page.locator('input[type=file]')).toBeFocused();
  expect(await page.locator('label.btn', { hasText: 'Choose GEDCOM file' }).evaluate((e) => getComputedStyle(e).outlineStyle)).toBe('solid');
});

test('import → search → graph → timeline → evidence', async ({ page }) => {
  await importFile(page);

  // the tree checkup is the landing view after import, with denominators stated
  await expect(page.locator('.ck-headline')).toContainText('56 facts');
  await expect(page.getByRole('tab', { name: /checkup/i })).toHaveAttribute('aria-selected', 'true');

  // search with alternate-name and accent-insensitive matching
  await page.getByLabel('Name', { exact: true }).fill('soren');
  await expect(page.locator('.result')).toHaveCount(1);
  await page.getByLabel('Name', { exact: true }).fill('Mary Sullivan');
  await page.locator('.filters summary').click();
  await page.getByLabel('Born around').fill('1880');
  await expect(page.locator('.result')).toHaveCount(2);
  await expect(page.locator('.results')).toContainText('Child of John Sullivan and Catherine Walsh');
  await page.locator('.result', { hasText: 'John Sullivan' }).click();

  // inspector shows the conflicting births and both values
  await expect(page.locator('.person-head h2')).toHaveText('Mary Sullivan');
  await expect(page.locator('.attention')).toContainText('Birth has 2 different recorded values');

  // graph: node for the selected person, keyboard-openable relative
  const graph = page.locator('svg.graph');
  await expect(graph.locator('.node.focus')).toContainText('Mary Sullivan');
  await graph.locator('.node', { hasText: 'Søren Lindqvist' }).focus();
  await page.keyboard.press('Enter');
  await expect(page.locator('.person-head h2')).toHaveText('Søren Lindqvist');
  // malicious note is rendered as inert text
  await page.locator('summary', { hasText: 'Notes' }).click();
  await expect(page.locator('.note-text').first()).toContainText('<img src=x onerror=');
  expect(await page.locator('.inspector img').count()).toBe(0);

  // list alternative
  await page.getByRole('button', { name: 'Show as list' }).click();
  await expect(page.locator('.list-alt table')).toContainText('Mary Sullivan');
  await page.getByRole('button', { name: 'Show graph' }).click();

  // timeline → evidence
  await page.getByRole('tab', { name: 'Timeline' }).click();
  const imm = page.locator('g.mark[aria-label^="Immigration"]');
  await expect(imm).toHaveCount(1);
  await imm.click();
  await expect(page.locator('.evidence-card')).toContainText('Passenger manifest, SS Hekla');
  await expect(page.locator('.evidence-card')).toContainText('Line 14');
  await page.locator('.evidence-card summary').click();
  await expect(page.locator('.evidence-card pre.raw')).toContainText('2 SOUR @S5@');

  // uncertain dates are not drawn as points: the range birth of Zoë is a hatched bar
  await page.getByLabel('Parents, partners and children').check();
  await expect(page.locator('g.mark.k-range')).toHaveCount(1);
});

test('map works offline and offers manual coordinates', async ({ page }) => {
  await page.goto('/');
  await page.getByLabel('Name', { exact: true }).fill('James Bennett');
  await page.locator('.result').first().click();
  await page.getByRole('tab', { name: 'Journey map' }).click();
  await expect(page.locator('.leaflet-container')).toBeVisible();
  await expect(page.locator('.queue')).toContainText('Springfield');
  const row = page.locator('.queue-row', { hasText: 'Springfield' });
  await row.getByRole('button', { name: 'Assign coordinates' }).click();
  await row.getByLabel('Latitude').fill('39.78');
  await row.getByLabel('Longitude').fill('-89.65');
  await row.getByLabel(/Basis/).fill('Test basis: county named in letter');
  await row.getByRole('button', { name: 'Save' }).click();
  await expect(page.locator('.queue')).toContainText('Assigned by hand');
  await expect(page.locator('path.place-marker')).not.toHaveCount(0);
  // no tile requests unless the basemap is switched on
  const tileRequests: string[] = [];
  page.on('request', (r) => r.url().includes('openstreetmap') && tileRequests.push(r.url()));
  await page.waitForTimeout(300);
  expect(tileRequests).toEqual([]);
});

test('privacy mode masks names in search, graph, inspector, tooltips and export', async ({ page }) => {
  await page.goto('/');
  await page.getByLabel('Name', { exact: true }).fill('Patrick Joseph');
  await page.locator('.result').first().click();
  await page.getByRole('radio', { name: 'Mask everyone' }).click();
  const body = page.locator('.layout');
  await expect(page.locator('.results')).not.toContainText('Sullivan');
  await expect(page.locator('svg.graph')).not.toContainText('Sullivan');
  await expect(page.locator('.col-inspector')).not.toContainText('Sullivan');
  await expect(page.locator('.col-inspector')).not.toContainText('Boston');
  await page.getByRole('button', { name: 'Show as list' }).click();
  const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: /Export CSV/ }).click()]);
  const csv = await (await download.createReadStream()).toArray().then((c) => Buffer.concat(c).toString());
  expect(csv).not.toContain('Sullivan');
  expect(csv).toContain('Person ');
  await page.getByRole('tab', { name: 'Timeline' }).click();
  await page.locator('g.mark').first().hover();
  await expect(page.locator('.tooltip')).not.toContainText('Boston');
  await page.getByRole('tab', { name: 'Journey map' }).click();
  await expect(body).toContainText('Map hidden in privacy mode');
  await page.getByRole('radio', { name: 'Hide living people' }).click();
});

test('URL keeps the view across refresh and Back; keyboard shortcuts work', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByLabel('Name', { exact: true })).toBeVisible();
  await page.keyboard.press('/');
  await expect(page.getByLabel('Name', { exact: true })).toBeFocused();
  await page.getByLabel('Name', { exact: true }).fill('Mary Sullivan');
  await page.locator('.result', { hasText: 'John Sullivan' }).click();
  await page.locator('body').click({ position: { x: 5, y: 300 } });
  await page.keyboard.press('2');
  await expect(page.getByRole('tab', { name: 'Timeline' })).toHaveAttribute('aria-selected', 'true');
  expect(page.url()).toContain('tab=timeline');
  expect(page.url()).not.toContain('Mary');
  await page.reload();
  await expect(page.locator('.person-head h2')).toHaveText('Mary Sullivan');
  await expect(page.getByRole('tab', { name: 'Timeline' })).toHaveAttribute('aria-selected', 'true');
  await page.goBack();
  await expect(page.getByRole('tab', { name: 'Family graph' })).toHaveAttribute('aria-selected', 'true');
});

test('deleting a dataset needs the typed name', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'Import / manage data' }).click();
  await page.locator('.dataset-row', { hasText: 'Browser test tree' }).getByRole('button', { name: 'Delete…' }).click();
  const del = page.getByRole('button', { name: 'Delete permanently' });
  await expect(del).toBeDisabled();
  await page.getByLabel('Type the tree name to confirm').fill('Browser test tree');
  await del.click();
  await expect(page.locator('.dialog')).toContainText('Nothing imported yet.');
});

test('hostile imported text stays inert in map tooltips and masked in privacy mode', async ({ page }) => {
  const errors: string[] = [];
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  await page.goto('/');
  await page.getByRole('button', { name: /Import a GEDCOM file|Import \/ manage data/ }).first().click();
  await page.locator('input[type=file]').setInputFiles(fileURLToPath(new URL('../fixtures/hostile.ged', import.meta.url)));
  await page.getByLabel('Name for this tree').fill('Hostile');
  await page.getByRole('button', { name: /^(Import|Replace tree)$/ }).click();
  await page.getByLabel('Name', { exact: true }).fill('Evil');
  await page.locator('.result').first().click();
  await page.getByRole('tab', { name: 'Journey map' }).click();
  await page.locator('path.place-marker').first().hover();
  await expect(page.locator('.leaflet-tooltip')).toContainText('<img src=x');
  expect(await page.locator('.leaflet-tooltip img, .leaflet-container img[src="x"]').count()).toBe(0);
  expect(await page.evaluate(() => (window as unknown as { __xss?: number }).__xss)).toBeUndefined();
  expect(errors.filter((e) => /Content Security Policy|onerror/i.test(e))).toEqual([]);
  await page.getByRole('radio', { name: 'Mask everyone' }).click();
  await expect(page.locator('.col-inspector')).not.toContainText('Arrested in Cork');
  await expect(page.locator('.col-inspector')).toContainText('Event (type hidden)');
  await page.getByRole('radio', { name: 'Hide living people' }).click();
});
