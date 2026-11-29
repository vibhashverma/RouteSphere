import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    globalSetup: ['tests/globalSetup.ts'],
    fileParallelism: false, // one shared test database; files run sequentially
    testTimeout: 20000,
    hookTimeout: 30000,
    env: { NODE_ENV: 'test' },
    coverage: { provider: 'v8', include: ['src/**'] },
  },
});
