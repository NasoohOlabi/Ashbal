import { expect, test } from '@playwright/test'
import { readFile } from 'node:fs/promises'
import { strFromU8, unzipSync } from 'fflate'
import { openCourseSettings } from './courseSettings'
import { clickRecordAction } from './recordActions'
import { clickAccountAction } from './profileActions'
import { courseId, mockSyntheticNotebook } from './syntheticNotebook'

test.use({ trace: 'off' })

test('course Points opens the tally, changes its weights and exports totals', async ({ page }) => {
  const { students } = await mockSyntheticNotebook(page, { names: ['Amina', 'Bilal'] })
  let retry = false
  await page.route('**/api/admin/courses/points?*', (route) => {
    expect(new URL(route.request().url()).searchParams.get('courseId')).toBe(courseId)
    if (!retry) {
      retry = true
      return route.fulfill({ status: 503 })
    }
    return route.fulfill({
      json: {
        students: students.map((student, index) => ({
          studentId: student.studentId,
          firstName: student.name,
          lastName: '',
          groupName: index ? 'Blue group' : '',
          level: 'Retired enrollment value',
          pages: index ? 12 : 9,
          manualPoints: index ? 25 : 0,
          assessments: index ? 1 : 0,
        })),
      },
    })
  })
  await page.goto('/?page=app')
  await openCourseSettings(page)
  await clickRecordAction(page.getByRole('row').filter({ hasText: 'Synthetic course' }), 'Points')
  await expect(page).toHaveURL(/courseView=points/)
  const tally = page.getByRole('region', { name: 'Course points tally' })
  await expect(tally.getByRole('alert')).toContainText('Could not load points')
  await tally.getByRole('button', { name: 'Retry' }).click()
  await expect(tally.locator('tbody tr').first()).toContainText('Bilal')
  await expect(tally.locator('tbody tr').first().locator('[data-label="Total"]')).toHaveText('445')
  await tally.getByLabel('Points per page').fill('5')
  await tally.getByLabel('Points per Awqaf assessment').fill('100')
  await expect(tally.locator('tbody tr').first().locator('[data-label="Total"]')).toHaveText('185')
  const downloadEvent = page.waitForEvent('download')
  await tally.getByRole('button', { name: 'Export Excel' }).click()
  const download = await downloadEvent
  expect(download.suggestedFilename()).toBe('course-points.xlsx')
  const file = await download.path()
  if (!file) throw new Error('Course points workbook was not downloaded')
  const workbook = unzipSync(await readFile(file))
  expect(strFromU8(workbook['xl/worksheets/sheet1.xml'])).toContain('<v>185</v>')
  await page.setViewportSize({ width: 320, height: 800 })
  await clickAccountAction(page, 'العربية')
  await expect(page.getByRole('region', { name: 'جدول نقاط الدورة' })).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  await clickAccountAction(page, 'English')
  await page.goto(`/?page=app&view=courses&course=${courseId}&courseView=grades`)
  await expect(tally).toBeVisible()
  await expect(tally.locator('tbody tr').first().locator('[data-label="Total"]')).toHaveText('445')
  await expect(page.getByText('Blue group', { exact: true })).toBeVisible()
  await expect(page.getByText('Retired enrollment value', { exact: true })).toHaveCount(0)
  await expect(page.getByText('Theory', { exact: true })).toHaveCount(0)
  await tally.getByRole('button', { name: 'Bilal' }).click()
  await expect(page.getByRole('heading', { name: 'Student information' })).toBeVisible()
  await page.getByRole('button', { name: 'Back to points' }).click()
  await expect(tally).toBeVisible()
})
