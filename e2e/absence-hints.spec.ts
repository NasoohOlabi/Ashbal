import { offlineCheckpoint, expectQueued } from './offlineCheckpoint'
import { expect, test } from '@playwright/test'
import { makeEvent } from '../shared/ledger'
import { attendanceToday } from '../src/queryState'
import { courseId, mockSyntheticNotebook } from './syntheticNotebook'

for (const language of ['en', 'ar']) {
  test(`absence reminder in ${language} @landscape`, { tag: '@offline' }, async ({ page }) => {
    await page.addInitScript(
      (locale) => localStorage.setItem('halaqa-language-preference', locale),
      language,
    )
    const sessionDate = attendanceToday()
    await page.clock.setFixedTime(new Date())
    const { students, enrollments, events, teacher } = await mockSyntheticNotebook(page, {
      names: ['Sample One', 'Sample Two'],
      role: 'teacher',
      sessionDate,
    })
    for (const daysAgo of [2, 1]) {
      const date = new Date(Date.parse(sessionDate) - daysAgo * 86_400_000)
        .toISOString()
        .slice(0, 10)
      events.push(
        makeEvent(teacher.name, {
          kind: 'attendance',
          studentId: students[0].studentId,
          enrollmentId: enrollments[0].id,
          date,
          status: 'present',
        }),
      )
    }
    await page.goto(`/?page=app&tab=attendance&course=${courseId}`)
    const offline = await offlineCheckpoint(page)
    const row = page.locator('tbody tr').filter({ hasText: 'Sample Two' })
    const hint = row.getByText(
      language === 'ar'
        ? 'تحقّق من الحضور · أول أمس وأمس'
        : 'Check attendance · the day before yesterday and yesterday',
      { exact: true },
    )
    await expect(hint).toBeVisible()
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
    await row.locator('button[aria-pressed]').first().click()
    await expect(hint).toHaveCount(0)
    if (offline) await expectQueued(page, 1)
  })
}
