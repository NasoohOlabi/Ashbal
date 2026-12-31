import { test } from '@playwright/test'
import { verifyCoursePointsVisibility } from './coursePointsVisibilityJourney'
import {
  verifyStudentPointsNavigation,
  verifyUnresolvedStudentPoints,
} from './studentPointsNavigationJourney'

for (const language of ['en', 'ar'] as const) {
  test(`course Points visibility in ${language} @landscape`, async ({ page }, info) => {
    if (info.project.name !== 'mobile-landscape')
      await page.setViewportSize({
        width: info.project.name === 'mobile' ? 320 : 1440,
        height: 844,
      })
    await verifyCoursePointsVisibility(page, info, language)
  })
  test(`student Points navigation in ${language}`, async ({ page }, info) => {
    await page.setViewportSize({ width: info.project.name === 'mobile' ? 320 : 1440, height: 844 })
    await verifyStudentPointsNavigation(page, info, language)
  })
}

test('student Points navigation waits for an enrolled course', ({ page }) =>
  verifyUnresolvedStudentPoints(page))
