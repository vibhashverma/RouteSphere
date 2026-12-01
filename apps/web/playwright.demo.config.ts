import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: './demo',
  timeout: 25 * 60_000,
  workers: 1,
  reporter: [['list']],
  use: { actionTimeout: 30_000, baseURL: process.env.WEB_URL ?? 'http://localhost:3000' },
  projects: [{ name: 'chromium', use: { browserName: 'chromium' } }],
});
