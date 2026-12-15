import { defineConfig, devices } from '@playwright/test';

/**
 * End-to-end tests run against the isolated E2E Docker Compose stack (project "fairshot-e2e",
 * database fairshot_e2e, short fair-sale TTLs from docker-compose.e2e.yml), not a dev server and
 * not the demo stack on port 3000, so they exercise nginx, the Spring Boot API and PostgreSQL
 * together without consuming demo inventory:
 *   scripts/e2e-stack.sh up        # http://localhost:3200
 * E2E_BASE_URL overrides the target. Global setup provisions the visa test admin in the E2E
 * database only (see scripts/sql/visa-test-admin.sql).
 *
 * Retries stay at 0: a flaky failure must be visible, not retried away.
 */
export default defineConfig({
  testDir: './e2e',
  globalSetup: './e2e/global-setup.ts',
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: 0,
  timeout: 60_000,
  expect: { timeout: 10_000 },
  reporter: [['list'], ['html', { open: 'never' }]],
  use: {
    baseURL: process.env.E2E_BASE_URL ?? 'http://localhost:3200',
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
});
