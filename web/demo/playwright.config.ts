import { resolve } from 'node:path';
import { defineConfig, devices } from '@playwright/test';

// Browser-mode tests: the static builds with no API server behind them.
// Build first: npm run build:demo (and npm run build:browser for the published-site test). Run: npm run test:browser.
// Two static servers start, on ports well above E2E_PORT so they never meet the server-mode run:
//   E2E_PORT + 1100  dist/demo at the root of the host                        (demo.spec.ts)
//   E2E_PORT + 1200  dist/site under /recordsift/, as GitHub Pages serves it  (site.spec.ts)
const root = resolve(import.meta.dirname, '../..');
const e2ePort = Number(process.env.E2E_PORT ?? 5399);
const port = e2ePort + 1100; // 6499 by default: clear of 5432 and 5499, which local Postgres instances use
const sitePort = e2ePort + 1200;

/** Where site.spec.ts finds the assembled site. The path matches the GitHub Pages project address. */
export const SITE_BASE = '/recordsift/';
export const SITE_URL = `http://127.0.0.1:${sitePort}${SITE_BASE}`;

export default defineConfig({
  testDir: 'e2e',
  outputDir: resolve(root, 'test-results/browser'),
  timeout: 60_000,
  retries: 0,
  use: { baseURL: `http://127.0.0.1:${port}`, trace: 'retain-on-failure' },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'], viewport: { width: 1440, height: 900 } } }],
  webServer: [
    {
      command: `node web/demo/serve.ts dist/demo ${port}`,
      cwd: root,
      url: `http://127.0.0.1:${port}`,
      reuseExistingServer: false,
    },
    {
      // --optional: without dist/browser the site is not assembled and site.spec.ts skips itself (in CI it fails instead).
      command: `node .github/scripts/assemble-site.mjs --optional && node web/demo/serve.ts dist/site ${sitePort} ${SITE_BASE}`,
      cwd: root,
      port: sitePort,
      reuseExistingServer: false,
    },
  ],
});
