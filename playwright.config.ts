import { defineConfig, devices } from '@playwright/test';
import { ADMIN_PASSWORD, E2E_DB, PORT } from './e2e/data';

// Screen tests (bun run test:e2e): a real browser against `astro dev` with its OWN database
// (e2e/.tmp) and a fake El Revoltijo (E2E_FAKE_STORES): never local.db, Turso or a real store.
export default defineConfig({
  testDir: 'e2e',
  timeout: 60_000,
  expect: { timeout: 10_000 },
  fullyParallel: false, // one database: tests run in order
  workers: 1,
  reporter: [['list']],
  use: {
    baseURL: `http://localhost:${PORT}`,
    locale: 'es-UY',
    timezoneId: 'America/Montevideo',
    trace: 'retain-on-failure',
    actionTimeout: 10_000,
  },
  projects: [
    { name: 'escritorio', use: { ...devices['Desktop Chrome'] } },
    { name: 'celular', use: { ...devices['Pixel 7'] }, testMatch: /demo\.spec\.ts/ },
  ],
  webServer: {
    command: `bun e2e/seed.ts && node node_modules/astro/bin/astro.mjs dev --port ${PORT} --ignore-lock`,
    url: `http://localhost:${PORT}/`,
    timeout: 120_000,
    reuseExistingServer: false,
    env: { DATABASE_URL: E2E_DB, DATABASE_AUTH_TOKEN: '', ADMIN_PASSWORD, E2E_FAKE_STORES: '1', TELEGRAM_BOT_TOKEN: '', TELEGRAM_CHAT_ID: '' },
  },
});
