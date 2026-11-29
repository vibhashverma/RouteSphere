import { defineConfig } from '@playwright/test';

// Runs against an already-running stack (see scripts/start-all.ps1). Synthetic demo data only.
export default defineConfig({
  testDir: './e2e',
  timeout: 90_000,
  workers: 1,
  retries: 0,
  reporter: [['list'], ['json', { outputFile: '../../evidence/assessment-12-testing/e2e-results.json' }]],
  use: { baseURL: process.env.WEB_URL ?? 'http://localhost:3000', trace: 'retain-on-failure', screenshot: 'only-on-failure' },
  projects: [{ name: 'chromium', use: { browserName: 'chromium' } }],
});
