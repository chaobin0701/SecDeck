import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: './e2e',
  fullyParallel: false,
  workers: 1,
  timeout: 45000,
  use: {
    baseURL: 'http://127.0.0.1:3010',
    headless: true,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  webServer: {
    command: 'pnpm --filter @sentinelforge/api exec tsx test/browser-server.ts',
    url: 'http://127.0.0.1:3010/health/ready',
    reuseExistingServer: false,
    timeout: 30000,
  },
});
