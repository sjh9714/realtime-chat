import { defineConfig, devices } from '@playwright/test';

export default defineConfig({
  testDir: './e2e', testMatch: ['group-service.spec.ts', 'recovery-service.spec.ts'], workers: 1, retries: 0, timeout: 60000,
  expect: { timeout: 15000 },
  use: { baseURL: process.env.E2E_BASE_URL ?? 'http://localhost:4178', trace: 'retain-on-failure', screenshot: 'only-on-failure' },
  projects: [
    { name: 'desktop', use: { ...devices['Desktop Chrome'] } },
    { name: 'mobile', use: { ...devices['Pixel 7'] } },
  ],
});
