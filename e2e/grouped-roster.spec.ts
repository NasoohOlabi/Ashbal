import { expect, test } from '@playwright/test'
import { courseId, mockSyntheticNotebook } from './syntheticNotebook'

for (const role of ['administrator', 'teacher'] as const) {
  test(`${role} sees scoped roster groups`, async ({ page }, testInfo) => {
    const mobile = testInfo.project.name === 'mobile'
    if (mobile) {
      await page.setViewportSize({ width: 320, height: 800 })
      await page.addInitScript(() => localStorage.setItem('halaqa-language-preference', 'ar'))
    }
    const { students } = await mockSyntheticNotebook(page, { names: ['Ali', 'Omar'], role })
    const first = '50000000-0000-4000-8000-000000000001'
    const second = '50000000-0000-4000-8000-000000000002'
    let selected = first
    let writes = 0
    let failMove = true
    let noGroups = false
    await page.route('**/api/groups**', async (route) => {
      if (route.request().method() === 'POST') {
        const body = route.request().postDataJSON()
        expect(body).toEqual({ studentId: students[0].studentId, groupId: second, courseId })
        if (failMove) return route.fulfill({ status: 500, json: {} })
        selected = body.groupId
        writes++
        return route.fulfill({ json: { ok: true } })
      }
      expect(new URL(route.request().url()).searchParams.get('courseId')).toBe(courseId)
      if (noGroups) return route.fulfill({ json: { groups: [], otherCourseStudentIds: [] } })
      return route.fulfill({
        json: {
          courses: [],
          groups: [
            {
              id: first,
              name: 'Alpha',
              teacherId: null,
              teacherName: null,
              courseId,
              courseName: 'Synthetic course',
              studentIds: selected === first ? [students[0].studentId] : [],
            },
            {
              id: second,
              name: 'Beta',
              teacherId: null,
              teacherName: null,
              courseId,
              courseName: 'Synthetic course',
              studentIds: selected === second ? [students[0].studentId] : [],
            },
          ],
          otherCourseStudentIds: [students[1].studentId],
        },
      })
    })
    await page.goto(`/?page=app&view=notebook&tab=roster&course=${courseId}`)
    await page.getByRole('link', { name: mobile ? 'حسب المجموعة' : 'By group' }).click()
    await expect(page).toHaveURL(/rosterView=groups/)
    const alpha = page.locator('details').filter({ has: page.getByText('Alpha', { exact: true }) })
    await alpha.locator(':scope > summary').click()
    await expect(alpha.locator('bdi:visible').filter({ hasText: /^Ali$/ }).first()).toBeVisible()
    const other = page.locator('details').filter({
      has: page.getByText(mobile ? 'مجموعة في دورة أخرى' : 'Grouped in another course', {
        exact: true,
      }),
    })
    await other.locator(':scope > summary').click()
    await expect(alpha).not.toHaveAttribute('open', '')
    await expect(
      other.getByRole('button', { name: /Move Omar to group|نقل Omar إلى مجموعة/ }),
    ).toHaveCount(0)
    await alpha.locator(':scope > summary').click()
    const move = alpha.getByRole('button', { name: /Move Ali to group|نقل Ali إلى مجموعة/ })
    if (role === 'teacher') {
      await expect(move).toHaveCount(0)
    } else {
      const bounds = await move.boundingBox()
      expect(bounds?.width).toBeGreaterThanOrEqual(44)
      expect(bounds?.height).toBeGreaterThanOrEqual(44)
      await move.click()
      await page.getByRole('dialog').getByRole('button', { name: 'Beta' }).click()
      await expect(page.getByRole('dialog').getByRole('alert')).toBeVisible()
      await page.keyboard.press('Escape')
      await expect(move).toBeFocused()
      failMove = false
      await move.click()
      await page.getByRole('dialog').getByRole('button', { name: 'Beta' }).click()
      await expect.poll(() => writes).toBe(1)
      const beta = page.locator('details').filter({ has: page.getByText('Beta', { exact: true }) })
      await beta.locator(':scope > summary').click()
      await expect(beta.locator('bdi:visible').filter({ hasText: /^Ali$/ }).first()).toBeVisible()
      await page.reload()
      await beta.locator(':scope > summary').click()
      await expect(beta.locator('bdi:visible').filter({ hasText: /^Ali$/ }).first()).toBeVisible()

      noGroups = true
      await page.reload()
      await page.getByText(mobile ? 'غير معين' : 'Unassigned', { exact: true }).click()
      await expect(
        page.getByRole('button', { name: /Move Ali to group|نقل Ali إلى مجموعة/ }),
      ).toHaveCount(0)
    }
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
    ).toBe(true)
  })
}
