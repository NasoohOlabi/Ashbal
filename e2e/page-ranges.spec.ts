import { expect, test } from '@playwright/test'
import { courseId, mockSyntheticNotebook } from './syntheticNotebook'

for (const ar of [false, true]) {
  test(`course and student page ranges in ${ar ? 'Arabic' : 'English'}`, async ({ page }) => {
    const { students } = await mockSyntheticNotebook(page)
    const student = students[0]
    const credit = '40000000-0000-4000-8000-000000000013'
    const pages = [596, 597, 598].map((number) => ({
      id: `event-${number}`,
      page: number,
      memorizedOn: '2026-11-27',
      enrollmentId: credit,
    }))
    pages.push({ id: 'event-599', page: 599, memorizedOn: '2026-11-28', enrollmentId: credit })
    const corrections: unknown[] = []
    await page.route('**/api/memorization?*', (route) =>
      route.fulfill({
        json: new URL(route.request().url()).searchParams.has('courseId')
          ? {
              students: [
                {
                  id: student.studentId,
                  name: student.name,
                  pages: [604, 596, 597, 598, 599, 600, 601, 602, 603, 596, 590],
                },
              ],
            }
          : {
              pages,
              enrollments: [
                { id: credit, courseId, name: 'Synthetic course', active: true, open: true },
              ],
            },
      }),
    )
    await page.route('**/api/memorization/correct', (route) => {
      corrections.push(route.request().postDataJSON())
      return route.fulfill({ json: { ok: true } })
    })
    if (ar) await page.addInitScript(() => localStorage.setItem('halaqa-language-preference', 'ar'))
    await page.setViewportSize({ width: ar ? 320 : 1280, height: 844 })
    await page.goto(`/?page=app&view=courses&course=${courseId}&courseView=memorization`)
    const cell = page.locator('td').filter({ hasText: '596 → 604' })
    await expect(cell).toContainText(ar ? '590، 596 → 604' : '590, 596 → 604')
    await expect(cell.locator('bdi')).toHaveAttribute('dir', 'ltr')
    await expect(cell.locator('xpath=..').getByText('10', { exact: true })).toBeVisible()
    await page.getByRole('button', { name: student.name, exact: true }).click()
    await expect(page.getByText('596 → 598', { exact: true })).toBeVisible()
    await expect(page.getByText('599', { exact: true })).toBeVisible()
    const expand = page.getByRole('button', {
      name: ar ? 'عرض الصفحات 596 → 598' : 'Expand pages 596 → 598',
    })
    await expect(expand).toHaveAttribute('aria-expanded', 'false')
    const bounds = await expand.boundingBox()
    expect(bounds && bounds.width >= 44 && bounds.height >= 44).toBe(true)
    await expand.click()
    const select = page.getByLabel(ar ? 'احتساب الصفحة 597' : 'Course credit for page 597')
    await select.selectOption('')
    await expect.poll(() => corrections.length).toBe(1)
    expect(corrections[0]).toMatchObject({
      eventId: 'event-597',
      kind: 'credit',
      enrollmentId: null,
    })
    await expect(
      page.getByRole('button', { name: ar ? 'طي الصفحات 596 → 598' : 'Collapse pages 596 → 598' }),
    ).toHaveAttribute('aria-expanded', 'true')
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  })
}
