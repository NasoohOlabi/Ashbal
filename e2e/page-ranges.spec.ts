import { verifyMemorization } from './memorizationJourney'
import { expect, test } from '@playwright/test'
import { z } from 'zod'
import { courseId, mockSyntheticNotebook } from './syntheticNotebook'

const correctionBody = z.object({ id: z.uuid(), studentId: z.uuid(), eventId: z.uuid() })
const correctionSchema = z.discriminatedUnion('kind', [
  correctionBody.extend({ kind: z.literal('credit'), enrollmentId: z.uuid().nullable() }),
  correctionBody.extend({ kind: z.literal('remove') }),
])

for (const ar of [false, true]) {
  test(`course and student page ranges in ${ar ? 'Arabic' : 'English'}`, async ({ page }) => {
    const anotherCourseId = '40000000-0000-4000-8000-000000000002'
    const anotherCredit = '40000000-0000-4000-8000-000000000014'
    const courses = [
      { id: courseId, name: 'Synthetic course', open: true },
      { id: anotherCourseId, name: 'Another course', open: true },
    ]
    const { students, enrollments } = await mockSyntheticNotebook(page, { courses })
    const student = students[0]
    const credit = enrollments[0].id
    const credits = courses.map(({ id, name, open }, index) => ({
      id: index === 0 ? credit : anotherCredit,
      courseId: id,
      name,
      active: true,
      open,
    }))
    const pages = [590, 596, 597, 598, 599, 600, 601, 602, 603, 604].map(
      (number): { id: string; page: number; memorizedOn: string; enrollmentId: string | null } => ({
        id: crypto.randomUUID(),
        page: number,
        memorizedOn: number < 599 ? '2026-11-27' : number === 599 ? '2026-11-28' : '2026-11-29',
        enrollmentId: credit,
      }),
    )
    const page597 = pages[2].id
    const corrections: z.infer<typeof correctionSchema>[] = []
    await page.route('**/api/memorization?*', (route) => {
      const requestedCourse = new URL(route.request().url()).searchParams.get('courseId')
      if (!requestedCourse) return route.fulfill({ json: { pages, enrollments: credits } })
      const enrollment = credits.find((entry) => entry.courseId === requestedCourse)
      const creditedPages = pages
        .filter((entry) => entry.enrollmentId === enrollment?.id)
        .map((entry) => entry.page)
      const [first] = creditedPages
      return route.fulfill({
        json: {
          students: [
            {
              id: student.studentId,
              name: student.name,
              // Keep the report's sorting and distinct-count checks.
              pages: first === undefined ? [] : [...creditedPages.toReversed(), first],
            },
          ],
        },
      })
    })
    await page.route('**/api/memorization/correct', (route) => {
      const correction = correctionSchema.parse(route.request().postDataJSON())
      expect(correction.studentId).toBe(student.studentId)
      const index = pages.findIndex((entry) => entry.id === correction.eventId)
      if (index === -1) return route.fulfill({ status: 409 })
      if (correction.kind === 'credit') {
        pages[index] = {
          ...pages[index],
          id: correction.id,
          enrollmentId: correction.enrollmentId,
        }
      } else {
        pages.splice(index, 1)
      }
      corrections.push(correction)
      return route.fulfill({ json: { ok: true } })
    })
    if (ar) await page.addInitScript(() => localStorage.setItem('halaqa-language-preference', 'ar'))
    await page.setViewportSize({ width: ar ? 320 : 1280, height: 844 })
    const courseReport = (id: string) =>
      `/?page=app&view=courses&course=${id}&courseView=memorization`
    const studentLink = page.getByRole('button', { name: student.name, exact: true })
    const reportRow = page.getByRole('row').filter({ has: studentLink })
    await page.goto(courseReport(courseId))
    const cell = page.locator('td').filter({ hasText: '596 → 604' })
    await expect(cell).toContainText(ar ? '590، 596 → 604' : '590, 596 → 604')
    await expect(cell.locator('bdi')).toHaveAttribute('dir', 'ltr')
    await expect(cell.locator('xpath=..').getByText('10', { exact: true })).toBeVisible()
    await studentLink.click()
    await page.locator('.memo-history summary').click()
    await expect(page.getByText('596 → 598', { exact: true })).toBeVisible()
    await expect(page.locator('.memo-history').getByText('599', { exact: true })).toBeVisible()
    const expand = page.getByRole('button', {
      name: ar ? 'عرض الصفحات 596 → 598' : 'Expand pages 596 → 598',
    })
    await expect(expand).toHaveAttribute('aria-expanded', 'false')
    const bounds = await expand.boundingBox()
    expect(bounds && bounds.width >= 44 && bounds.height >= 44).toBe(true)
    await expand.click()
    const collapse = page.getByRole('button', {
      name: ar ? 'طي الصفحات 596 → 598' : 'Collapse pages 596 → 598',
    })
    await expect(collapse).toHaveAttribute('aria-expanded', 'true')
    const select = page.getByLabel(ar ? 'احتساب الصفحة 597' : 'Course credit for page 597')
    await select.selectOption(anotherCredit)
    await expect.poll(() => corrections.length).toBe(1)
    expect(corrections[0]).toMatchObject({
      eventId: page597,
      kind: 'credit',
      enrollmentId: anotherCredit,
    })
    await expect(collapse).toHaveCount(0)
    await expect(select).toHaveValue(anotherCredit)
    await page.reload()
    await page.locator('.memo-history summary').click()
    await expect(select).toHaveValue(anotherCredit)
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)

    await page.goto(courseReport(courseId))
    await expect(reportRow.getByRole('cell').nth(1)).toHaveText(
      ar ? '590، 596، 598 → 604' : '590, 596, 598 → 604',
    )
    await expect(reportRow.getByRole('cell').nth(2)).toHaveText('9')
    await page.goto(courseReport(anotherCourseId))
    await expect(reportRow.getByRole('cell').nth(1)).toHaveText('597')
    await expect(reportRow.getByRole('cell').nth(2)).toHaveText('1')
    await studentLink.click()
    await page.locator('.memo-history summary').click()
    const remove = page.getByRole('button', {
      name: ar ? 'إزالة الصفحة 597' : 'Remove page 597',
    })
    page.once('dialog', (dialog) => dialog.accept())
    await remove.click()
    await expect.poll(() => corrections.length).toBe(2)
    expect(corrections[1]).toMatchObject({ eventId: corrections[0].id, kind: 'remove' })
    await expect(select).toHaveCount(0)
    await page.reload()
    await page.locator('.memo-history summary').click()
    await expect(page.locator('.memo-history').getByText('599', { exact: true })).toBeVisible()
    await expect(select).toHaveCount(0)
    await page.goto(courseReport(anotherCourseId))
    await expect(reportRow.getByRole('cell').nth(1)).toHaveText('—')
    await expect(reportRow.getByRole('cell').nth(2)).toHaveText('0')
  })
}

for (const ar of [false, true])
  test(`individual surah recording ${ar ? 'Arabic' : 'English'}`, async ({ page }, info) =>
    verifyMemorization(page, info, ar))

for (const role of ['administrator', 'teacher'] as const) {
  test(`${role} records memorization with the correct course credit`, async ({ page }) => {
    const { students, enrollments } = await mockSyntheticNotebook(page, { role })
    const studentId = students[0].studentId
    const id = enrollments[0].id
    await page.route('**/api/memorization?*', (route) =>
      route.fulfill({
        json: {
          pages: [],
          enrollments: [{ id, courseId, name: 'Synthetic course', active: true, open: true }],
        },
      }),
    )
    const writes: unknown[] = []
    await page.route('**/api/memorization/record', (route) => {
      writes.push(route.request().postDataJSON())
      return route.fulfill({ json: { ok: true } })
    })
    await page.goto(`/?page=app&view=record-pages&student=${studentId}&course=none`)
    const credit = page.getByRole('combobox', { name: 'Course credit', exact: true })
    if (role === 'teacher') {
      await expect(credit).toBeDisabled()
      await expect(credit).toHaveValue(id)
      await expect(page).toHaveURL(new RegExp(`course=${courseId}`))
    } else {
      await expect(credit).toBeEnabled()
      await credit.selectOption('')
    }
    await page.getByLabel('From page', { exact: true }).fill('582')
    await page.getByLabel('To page', { exact: true }).fill('604')
    await page.getByRole('button', { name: 'Save pages' }).click()
    await expect
      .poll(() => writes)
      .toEqual([
        expect.objectContaining({
          studentId,
          fromPage: 582,
          toPage: 604,
          enrollmentId: role === 'teacher' ? id : null,
        }),
      ])
  })
}
