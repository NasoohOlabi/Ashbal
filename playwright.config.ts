import { defineConfig, devices } from '@playwright/test'

import { z } from 'zod'

const port = z.coerce
  .number()
  .int()
  .min(1024)
  .max(65535)
  .parse(process.env.PLAYWRIGHT_PORT ?? 4173)
const origin = `http://127.0.0.1:${port}`
const standardSpecs = /(?<!mobile-landscape)\.spec\.ts$/

export default defineConfig({
  testDir: './e2e',
  testIgnore: '**/offline-contracts.spec.ts',
  // Bound browser and child-server load on Windows and CI.
  workers: z.coerce
    .number()
    .int()
    .min(1)
    .max(2)
    .parse(process.env.PLAYWRIGHT_WORKERS ?? 2),
  outputDir: '.artifacts/test-results',
  reporter: [['list'], ['html', { outputFolder: '.artifacts/playwright-report', open: 'never' }]],
  use: {
    baseURL: origin,
    // The existing English workflows start with an explicit language choice.
    storageState: {
      cookies: [],
      origins: [{ origin, localStorage: [{ name: 'halaqa-language-preference', value: 'en' }] }],
    },
    trace: process.env.PLAYWRIGHT_TRACE === 'retain-on-failure' ? 'retain-on-failure' : 'on',
    screenshot: 'only-on-failure',
  },
  projects: [
    {
      name: 'chromium',
      testMatch: standardSpecs,
      use: { ...devices['Desktop Chrome'] },
    },
    {
      name: 'mobile',
      testMatch: standardSpecs,
      use: { ...devices['iPhone 13'], defaultBrowserType: 'chromium' },
    },
    {
      name: 'mobile-landscape',
      testMatch: [
        '**/mobile-landscape.spec.ts',
        '**/message-notifications.spec.ts',
        '**/absence-hints.spec.ts',
        '**/assistant-model.spec.ts',
        '**/assistant.spec.ts',
        '**/pwa.spec.ts',
        '**/deployment-sync.spec.ts',
        '**/neon.spec.ts',
        '**/startup-recovery.spec.ts',
        '**/home.spec.ts',
        '**/homework.spec.ts',
        '**/site.spec.ts',
        '**/course-export.spec.ts',
        '**/course-points-visibility.spec.ts',
        '**/community.spec.ts',
        '**/grouped-roster.spec.ts',
        '**/whatsapp.spec.ts',
        '**/roster-search.spec.ts',
        '**/student-names.spec.ts',
        '**/role-replica.spec.ts',
        '**/roles.spec.ts',
        '**/table-pages.spec.ts',
        '**/summary.spec.ts',
        '**/staff-settings-sync.spec.ts',
        '**/teacher-student-scope.spec.ts',
        '**/walkthrough.spec.ts',
        '**/workspace-edits.spec.ts',
        '**/qr-camera.spec.ts',
        '**/peer-stations.spec.ts',
      ],
      grep: /@landscape\b/,
      use: {
        ...devices['Pixel 7 landscape'],
        viewport: { width: 800, height: 360 },
        screen: { width: 800, height: 360 },
      },
    },
  ],
  webServer: {
    command: `bun run preview --mode verification --port ${port} --strictPort`,
    url: origin,
    reuseExistingServer: false,
  },
})
