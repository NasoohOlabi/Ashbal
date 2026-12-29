import { defineConfig, devices } from '@playwright/test'

// The spec serves the built app, service worker and synthetic API on a fresh
// loopback port. No preview server or browser route interception is involved.
const phone = devices['iPhone 13']
export default defineConfig({
  testDir: './e2e',
  testMatch: '**/pwa.spec.ts',
  grep: /@(socket-loss|session-origin)\b/,
  outputDir: '.artifacts/recovery-test-results',
  workers: 2,
  reporter: 'list',
  projects: [
    { name: 'chromium', use: devices['Desktop Chrome'] },
    { name: 'chromium-phone', use: { ...phone, browserName: 'chromium' } },
    { name: 'webkit', use: devices['Desktop Safari'] },
    { name: 'webkit-phone', use: phone },
    { name: 'firefox', use: devices['Desktop Firefox'] },
    {
      name: 'firefox-touch',
      use: { ...devices['Desktop Firefox'], viewport: phone.viewport, hasTouch: true },
    },
  ],
})
