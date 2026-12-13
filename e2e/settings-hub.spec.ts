import { test } from '@playwright/test'
import { verifySettingsHub } from './settingsHubJourney'

for (const language of ['en', 'ar'] as const) {
  test(`administrator searches Settings and opens course and roster actions in ${language}`, async ({
    page,
  }, info) => {
    await page.setViewportSize({ width: info.project.name === 'mobile' ? 320 : 1440, height: 844 })
    await verifySettingsHub(page, info, language)
  })
}
