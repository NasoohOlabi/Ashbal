import { expect, test } from '@playwright/test'
import { offlineCheckpoint, reconnect } from './offlineCheckpoint'
import { courseId, mockSyntheticNotebook } from './syntheticNotebook'

for (const language of ['en', 'ar']) {
  test(
    `only the expanded roster group mounts rows in ${language}`,
    { tag: ['@offline', '@landscape'] },
    async ({ page }, testInfo) => {
      const ar = language === 'ar'
      await page.addInitScript(
        (locale) => localStorage.setItem('halaqa-language-preference', locale),
        language,
      )
      // Both groups must be taller than the viewport to catch scroll jumps on a switch.
      const names = Array.from({ length: 24 }, (_, i) => (ar ? 'طالب ' : 'Learner ') + i)
      names[1] = ar ? 'عمر' : 'Omar'
      const { students } = await mockSyntheticNotebook(page, { names })
      await page.route('**/api/groups**', (route) =>
        route.fulfill({
          json: {
            groups: [
              {
                id: '50000000-0000-4000-8000-000000000001',
                name: 'Alpha',
                teacherId: null,
                teacherName: null,
                courseId,
                courseName: 'Synthetic course',
                studentIds: students.slice(0, 12).map((student) => student.studentId),
              },
            ],
          },
        }),
      )
      await page.goto(`/?page=app&tab=roster&course=${courseId}&rosterView=groups`)
      const groups = page.locator('details[name="roster-groups"]')
      const summaries = groups.locator(':scope > summary')
      const tables = groups.locator('table')
      const rows = tables.locator('tbody tr')
      await expect(summaries).toHaveText(['Alpha (12)', ar ? 'غير معين (12)' : 'Unassigned (12)'])
      await offlineCheckpoint(page)
      await expect(tables).toHaveCount(0)
      await summaries.first().press('Enter')
      await expect(rows).toHaveCount(12)
      await expect(summaries.first()).toBeFocused()
      await expect(groups.last().locator('table')).toHaveCount(0)
      if (testInfo.project.name !== 'chromium') {
        const courses = rows.first().locator('.roster-courses-mobile summary')
        await courses.tap()
        await expect(rows.first().locator('.roster-course-badge')).toBeVisible()
        await courses.tap()
        await expect(rows).toHaveCount(12)
      }
      const move = rows.first().getByRole('button', { name: /Move .* to group|نقل .* إلى مجموعة/ })
      await move.click()
      await page.keyboard.press('Escape')
      await expect(move).toBeFocused()
      await summaries.last().click()
      await expect(groups.first().locator('table')).toHaveCount(0)
      await expect(rows).toHaveCount(12)
      await expect(summaries.last()).toBeFocused()
      await expect(summaries.last()).toBeInViewport()
      await summaries.last().press('Space')
      await expect(tables).toHaveCount(0)
      await expect(summaries.last()).toBeFocused()

      const search = page.getByRole('searchbox', { name: ar ? 'ابحث عن طالب' : 'Find a student' })
      await search.fill(names[1])
      await expect(summaries).toHaveText(['Alpha (1)'])
      await expect(rows).toHaveCount(1)
      await expect(rows.first()).toContainText(names[1])
      await expect(search).toBeFocused()
      await search.clear()
      await expect(rows).toHaveCount(12)
      const open = rows.nth(1).locator('.student-name-link, .roster-mobile-open')
      await open.click()
      await expect(page).toHaveURL(/[?&]view=student\b/)
      await page.goBack()
      await expect(open).toBeFocused()
      await expect(open).toBeInViewport()
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
        true,
      )
    },
  )
}

for (const role of ['administrator', 'teacher'] as const) {
  test(`${role} sees scoped roster groups`, { tag: '@offline' }, async ({ page }, testInfo) => {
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
    let rejectMove = true
    const attempts: string[] = []
    let noGroups = false
    await page.route('**/api/groups**', async (route) => {
      if (route.request().method() === 'POST') {
        const body = route.request().postDataJSON()
        expect(new URL(route.request().url()).pathname).toBe('/api/groups/enrollments')
        expect(body).toEqual({ studentIds: [students[0].studentId], groupId: second, courseId })
        if (rejectMove) return route.fulfill({ status: 409, json: { error: 'Conflict' } })
        attempts.push(route.request().headers()['x-edit-id'])
        if (attempts.length === 1) return route.fulfill({ status: 500, json: {} })
        selected = body.groupId
        writes++
        return route.fulfill({ json: { ok: true } })
      }
      expect(new URL(route.request().url()).searchParams.get('courseId')).toBe(courseId)
      if (noGroups) return route.fulfill({ json: { groups: [] } })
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
      has: page.getByText(mobile ? 'غير معين' : 'Unassigned', {
        exact: true,
      }),
    })
    await other.locator(':scope > summary').click()
    await expect(alpha).not.toHaveAttribute('open', '')
    await expect(
      other.getByRole('button', { name: /Move Omar to group|نقل Omar إلى مجموعة/ }),
    ).toHaveCount(role === 'administrator' ? 1 : 0)
    await alpha.locator(':scope > summary').click()
    await expect(alpha.locator('tbody tr')).toHaveCount(1)
    const move = alpha.getByRole('button', { name: /Move Ali to group|نقل Ali إلى مجموعة/ })
    if (role === 'teacher') {
      if (await offlineCheckpoint(page)) {
        await page.reload()
        await alpha.locator(':scope > summary').click()
        await expect(
          alpha.locator('bdi:visible').filter({ hasText: /^Ali$/ }).first(),
        ).toBeVisible()
      }
      await expect(move).toHaveCount(0)
    } else {
      const bounds = await move.boundingBox()
      expect(bounds?.width).toBeGreaterThanOrEqual(44)
      expect(bounds?.height).toBeGreaterThanOrEqual(44)
      await move.click()
      // Exercise the fast rejection path even if the mock takes longer than the 120 ms save window.
      await page.clock.install()
      await page.clock.pauseAt(new Date(Date.now() + 1_000))
      await page.getByRole('dialog').getByRole('button', { name: 'Beta' }).click()
      await expect(page.getByRole('dialog').getByRole('alert')).toBeVisible()
      await page.clock.resume()
      await page.keyboard.press('Escape')
      await expect(move).toBeFocused()
      rejectMove = false
      const disconnected = await offlineCheckpoint(page)
      if (disconnected) {
        await page.reload()
        await alpha.locator(':scope > summary').click()
      }
      await move.click()
      await page.getByRole('dialog').getByRole('button', { name: 'Beta' }).click()
      await expect(page.getByRole('dialog')).toBeHidden()
      const beta = page.locator('details').filter({ has: page.getByText('Beta', { exact: true }) })
      await beta.locator(':scope > summary').click()
      await expect(beta.locator('bdi:visible').filter({ hasText: /^Ali$/ }).first()).toBeVisible()
      await page.reload()
      await beta.locator(':scope > summary').click()
      await expect(beta.locator('bdi:visible').filter({ hasText: /^Ali$/ }).first()).toBeVisible()

      if (disconnected) {
        expect(attempts).toEqual([])
        expect(selected).toBe(first)
        await reconnect(page)
      }
      await expect.poll(() => writes).toBe(1)
      expect(attempts[0]).toBeTruthy()
      expect(attempts).toEqual([attempts[0], attempts[0]])
      noGroups = true
      await page.reload()
      await expect(beta).toHaveCount(0)
      await page.getByText(mobile ? 'غير معين' : 'Unassigned', { exact: true }).click()
      await expect(page.locator('.roster-students-table tbody tr')).toHaveCount(2)
      await expect(
        page.getByRole('button', { name: /Move Ali to group|نقل Ali إلى مجموعة/ }),
      ).toHaveCount(0)
    }
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
    ).toBe(true)
  })
}
