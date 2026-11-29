import { defineConfig, devices } from '@playwright/test';

const chrome = process.env.CHROME_PATH;

/**
 * Chromium runs everything (flows, layout at every width, accessibility). Firefox and WebKit run the
 * core flows, so each engine is checked on the same journeys. Network access to the live gateways is
 * blocked inside the tests (e2e/fixtures.ts); CI never calls a live gateway.
 */
export default defineConfig({
  testDir: 'e2e',
  testIgnore: /screenshots\.spec\.ts/,
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: [['list']],
  timeout: 90_000,
  use: { baseURL: 'http://localhost:4413', trace: 'retain-on-failure' },
  projects: [
    {
      name: 'chromium',
      use: {
        ...devices['Desktop Chrome'],
        ...(chrome ? { launchOptions: { executablePath: chrome } } : {}),
      },
    },
    {
      name: 'firefox',
      use: { ...devices['Desktop Firefox'] },
      testMatch: /(flows|keyboard|security)\.spec\.ts/,
    },
    // Safari does not Tab to links unless a setting is changed (it uses Option+Tab), so the keyboard spec is not run on WebKit.
    {
      name: 'webkit',
      use: { ...devices['Desktop Safari'] },
      testMatch: /(flows|security)\.spec\.ts/,
    },
  ],
  webServer: {
    command: 'npm run build && npm run preview',
    url: 'http://localhost:4413',
    reuseExistingServer: !process.env.CI,
    timeout: 120_000,
  },
});
