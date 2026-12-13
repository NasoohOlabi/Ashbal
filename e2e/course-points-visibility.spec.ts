import { test } from '@playwright/test'
import { verifyCoursePointsVisibility } from './coursePointsVisibilityJourney'

for (const language of ['en', 'ar'] as const) {
  test(`course Points visibility in ${language}`, async ({ page }, info) => {
    await page.setViewportSize({ width: info.project.name === 'mobile' ? 320 : 1440, height: 844 })
    await verifyCoursePointsVisibility(page, info, language)
  })
}
