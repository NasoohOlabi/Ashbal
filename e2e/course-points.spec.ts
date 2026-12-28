import { expect, test } from '@playwright/test'
import { readFile } from 'node:fs/promises'
import { strFromU8, unzipSync } from 'fflate'
import { openCourseSettings } from './courseSettings'
import { clickRecordAction } from './recordActions'
import { clickAccountAction } from './profileActions'
import { disconnect } from './offlineCheckpoint'
import { courseId, mockSyntheticNotebook } from './syntheticNotebook'

test.use({ trace: 'off' })

test(
  'cached course Points tally still calculates offline',
  { tag: '@offline' },
  async ({ page }) => {
    const secondCourse = crypto.randomUUID()
    const { students } = await mockSyntheticNotebook(page, {
      names: ['Amina', 'Bilal'],
      courses: [
        { id: courseId, name: 'Synthetic course', open: true },
        { id: secondCourse, name: 'Second course', open: true },
      ],
    })
    await page.route(`**/api/admin/courses/points?courseId=${courseId}`, (route) =>
      route.fulfill({
        json: {
          students: [
            {
              studentId: students[0].studentId,
              firstName: students[0].name,
              lastName: '',
              pages: 9,
              manualPoints: 5,
              assessments: 1,
            },
          ],
        },
      }),
    )
    await page.goto(`/?page=app&tab=attendance&course=${courseId}`)
    await expect(page.getByRole('region', { name: 'Attendance list' })).toBeVisible()
    const tally = (id: string) => `/?page=app&view=courses&courseView=points&course=${id}`
    await page.goto(tally(courseId))
    const total = page.getByRole('cell', { name: '395', exact: true })
    await expect(total).toBeVisible()
    const hold = Promise.withResolvers<void>()
    const path = `**/api/admin/courses/points?courseId=${courseId}`
    await page.route(path, async (route) => {
      await hold.promise
      await route.fulfill({ status: 503 })
    })
    try {
      const request = page.waitForRequest(path)
      await page.reload()
      await request
      await expect(total).toBeVisible()
    } finally {
      hold.resolve()
    }
    await expect(page.getByRole('alert')).toContainText('Could not load points')
    await expect(total).toBeVisible()
    await disconnect(page)
    await page.reload()
    await expect(total).toBeVisible()
    await page.getByLabel('Points per page').fill('5')
    await expect(page.getByRole('cell', { name: '350', exact: true })).toBeVisible()

    await page.goto(tally(secondCourse))
    await expect(page.getByText(/Connect to .* to open this page/)).toBeVisible()
    await expect(page.getByRole('button', { name: 'Amina' })).toHaveCount(0)
  },
)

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
  const heading = page.getByRole('heading', { name: 'Student information' })
  const homework = page.getByRole('button', { name: 'Homework', exact: true })
  await expect(heading).toBeVisible()
  await expect(homework).toBeVisible()
  const titleBox = await heading.boundingBox()
  const actionBox = await homework.boundingBox()
  if (!titleBox || !actionBox) throw new Error('Missing student header controls')
  expect(titleBox.y + titleBox.height).toBeLessThanOrEqual(actionBox.y)
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  await page.getByRole('button', { name: 'Back to points' }).click()
  await expect(tally).toBeVisible()
})
