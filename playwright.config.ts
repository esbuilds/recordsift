import { defineConfig, devices } from '@playwright/test';

const port = process.env.E2E_PORT ?? '5399';

// Runs the built app against a throwaway database. Build first: npm run build
export default defineConfig({
  testDir: 'e2e',
  timeout: 30_000,
  retries: 0,
  use: { baseURL: `http://127.0.0.1:${port}`, trace: 'retain-on-failure' },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'], viewport: { width: 1440, height: 900 } } }],
  webServer: {
    command: 'rm -f test-results/e2e.db* && mkdir -p test-results && node --disable-warning=ExperimentalWarning src/server/http.ts',
    url: `http://127.0.0.1:${port}`,
    env: { PORT: port, RECORDSIFT_DB: 'test-results/e2e.db' },
    reuseExistingServer: false,
  },
});
