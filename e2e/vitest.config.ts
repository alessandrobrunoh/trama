import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    globals: true,
    root: './',
    include: ['specs/**/*.e2e-spec.ts'],
    // Fails fast when E2E_API_URL is unset or the API is not healthy.
    globalSetup: ['./support/global-setup.ts'],
    // One shared API and one shared database: run the files sequentially.
    fileParallelism: false,
    hookTimeout: 60_000,
    testTimeout: 30_000,
  },
});
