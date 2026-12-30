import { defineConfig } from '@playwright/test'
import online from './playwright.config'

export default defineConfig({
  ...online,
  testIgnore: [],
  grep: /@offline\b/,
  ...(online.projects
    ? { projects: online.projects.filter(({ name }) => name !== 'mobile-landscape') }
    : {}),
  metadata: { offline: true },
  outputDir: '.artifacts/offline-test-results',
  reporter: [
    ['list'],
    ['json', { outputFile: '.artifacts/offline-playwright.json' }],
    ['html', { outputFolder: '.artifacts/offline-playwright-report', open: 'never' }],
  ],
  use: { ...online.use, trace: 'retain-on-failure' },
})
