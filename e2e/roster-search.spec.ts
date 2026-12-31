import { disconnect, offlineCheckpoint, reconnect } from './offlineCheckpoint'
import { expect, test } from '@playwright/test'
import { courseId, mockSyntheticNotebook } from './syntheticNotebook'
import { clickAccountAction } from './profileActions'

test(
  'sorted roster follows language changes and keeps numeric name order',
  { tag: ['@offline', '@landscape'] },
  async ({ page }) => {
    const names = ['Learner 10', 'طالب 10', 'learner 2', 'طالب 2']
    const { students } = await mockSyntheticNotebook(page, { names })
    const query = new URLSearchParams({
      page: 'app',
      tab: 'roster',
      tables: JSON.stringify({ roster: { sorting: [{ id: 'first', desc: false }], filters: [] } }),
    })
    await page.goto(`/?${query}`)
    await offlineCheckpoint(page)
    const rows = page.locator('.roster-students-table tbody tr[data-student-id]')
    for (const language of ['en', 'ar']) {
      if (language === 'ar') await clickAccountAction(page, 'العربية')
      const expected = [...students].sort((a, b) =>
        a.name.localeCompare(b.name, language, { numeric: true, sensitivity: 'base' }),
      )
      await expect
        .poll(() =>
          rows.evaluateAll((items) => items.map((item) => item.getAttribute('data-student-id'))),
        )
        .toEqual(expected.map((student) => student.studentId))
    }
  },
)

for (const language of ['en', 'ar']) {
  test(
    `roster search ranks closer names and keeps Refresh beside the filters in ${language}`,
    { tag: '@offline' },
    async ({ page }, testInfo) => {
      const ar = language === 'ar'
      const names = ar ? ['نديم الحربي', 'نديم المشموش'] : ['Mira Hale', 'Mira Haddad']
      const query = ar ? 'نديم المشم' : 'Mira Had'
      await page.addInitScript((locale) => {
        localStorage.setItem('halaqa-language-preference', locale)
      }, language)
      const { students } = await mockSyntheticNotebook(page, { names, phone: '+963 (944) 123-456' })
      await page.route('**/api/groups**', (route) =>
        route.fulfill({
          json: {
            courses: [],
            groups: [
              {
                id: '50000000-0000-4000-8000-000000000001',
                name: 'Alpha',
                teacherId: null,
                teacherName: null,
                courseId,
                courseName: 'Synthetic course',
                studentIds: students.map((student) => student.studentId),
              },
            ],
            otherCourseStudentIds: [],
          },
        }),
      )
      const mobile = testInfo.project.name === 'mobile'
      if (mobile) await page.setViewportSize({ width: 390, height: 720 })
      await page.goto(`/?page=app&tab=roster&course=${courseId}`)

      const rows = page.locator('.roster-students-table tbody tr')
      const search = page.getByRole('searchbox', { name: ar ? 'ابحث عن طالب' : 'Find a student' })
      const group = page.locator('.workspace-course-filters').getByRole('combobox')
      const byGroup = page.getByRole('link', { name: ar ? 'حسب المجموعة' : 'By group' })
      const count = page.locator('.roster-count')
      const refreshLabel = ar ? 'تحديث' : 'Refresh'
      const refresh = page.getByRole('button', { name: refreshLabel, exact: true })
      const offline = await offlineCheckpoint(page)
      await expect(rows.first()).toContainText(names[0])
      await expect(count).toHaveText(ar ? '2 الطلاب' : '2 Students')
      await expect(
        page.getByRole('heading', { name: /Attendance & notes|الحضور والملاحظات/ }),
      ).toHaveCount(0)
      await expect(group).toHaveAccessibleName(ar ? 'المجموعة' : 'Group')
      await expect(search).toHaveAttribute(
        'placeholder',
        ar ? 'الاسم، المجموعة أو الهاتف' : 'Name, group or phone',
      )
      await search.fill(query)
      await expect(rows).toHaveCount(2)
      await expect.soft(rows.first()).toContainText(names[1], { timeout: 1000 })

      for (const width of mobile ? [390, 320, 430] : [1280]) {
        await page.setViewportSize({ width, height: 720 })
        const searchBox = await search.boundingBox()
        const groupBox = await group.boundingBox()
        const refreshBox = await refresh.boundingBox()
        const byGroupBox = await byGroup.boundingBox()
        const countBox = await count.boundingBox()
        if (!searchBox || !groupBox || !refreshBox || !byGroupBox || !countBox)
          throw new Error('Roster controls or count are hidden')
        const bottom = searchBox.y + searchBox.height
        expect.soft(Math.abs(bottom - groupBox.y - groupBox.height)).toBeLessThan(2)
        expect.soft(Math.abs(bottom - refreshBox.y - refreshBox.height)).toBeLessThan(2)
        expect(refreshBox.width).toBeGreaterThanOrEqual(44)
        expect(refreshBox.height).toBeGreaterThanOrEqual(44)
        expect(countBox.y).toBeGreaterThanOrEqual(byGroupBox.y)
        expect(countBox.y + countBox.height).toBeLessThanOrEqual(byGroupBox.y + byGroupBox.height)
        expect(
          ar ? countBox.x + countBox.width : byGroupBox.x + byGroupBox.width,
        ).toBeLessThanOrEqual(ar ? byGroupBox.x : countBox.x)
        expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
          width,
        )
        if (!offline && (width === 320 || width === 1280)) {
          await testInfo.attach(`students-${language}-${width}`, {
            body: await page.screenshot({ scale: 'css', animations: 'disabled' }),
            contentType: 'image/png',
          })
        }
      }
      await expect(refresh).toHaveAttribute('title', refreshLabel)
      if (offline) {
        await refresh.click()
        await expect(page.getByRole('status').filter({ hasText: /Offline|غير متصل/ })).toBeVisible()
      } else {
        const [updated] = await Promise.all([
          page.waitForResponse((response) => new URL(response.url()).pathname === '/api/notebook'),
          refresh.click(),
        ])
        expect(updated.ok()).toBe(true)
      }

      await expect(rows.first()).toContainText(names[1])
      await search.fill('+\u0669\u0666\u0663 \u0669\u0664\u0664-\u0661\u0662\u0663')
      await expect(rows).toHaveCount(1)
      await expect(rows.first()).toContainText(names[0])
      await search.fill('944124')
      await expect(rows).toHaveCount(0)
      await expect(count).toHaveText(ar ? '2 الطلاب' : '2 Students')
      await search.fill('\u0627\u0644\u062d\u0644\u0642\u0629 \u0627\u0644\u0623\u0648\u0644\u0649')
      await expect(rows).toHaveCount(2)
      await search.fill('Retired roster value')
      await expect(rows).toHaveCount(0)
      await search.fill('')
      await expect(rows.first()).toContainText(names[0])
      if (offline) await reconnect(page)
      await page.goto(`/?page=app&tab=roster&course=${courseId}&rosterView=groups`)
      await page.locator('details').filter({ hasText: 'Alpha' }).locator(':scope > summary').click()
      await search.fill('944 123')
      await expect(rows).toHaveCount(1)
      await expect(rows.first()).toContainText(names[0])
      await search.fill('944124')
      await expect(rows).toHaveCount(0)
    },
  )
}

for (const language of ['en', 'ar']) {
  for (const tab of ['roster', 'attendance']) {
    test(
      `large ${tab} opens in batches and finds the last student offline in ${language}`,
      { tag: ['@offline', '@landscape'] },
      async ({ page }) => {
        const ar = language === 'ar'
        const names = Array.from(
          { length: 480 },
          (_, index) => (ar ? 'متعلم ' : 'Learner ') + String(index + 1).padStart(4, '0'),
        )
        // A digits-only roster query is a literal phone lookup.
        names[479] = ar ? 'منصور الدباغ' : 'Zuleika Marten'
        const selector = tab === 'roster' ? '.roster-students-table' : '.attendance-table'
        await page.addInitScript(
          ({ language, selector }) => {
            localStorage.setItem('halaqa-language-preference', language)
            const observer = new MutationObserver(() => {
              const rows = document.querySelectorAll(selector + ' tbody tr')
              if (!rows.length) return
              performance.mark('first-students', { detail: rows.length })
              observer.disconnect()
            })
            observer.observe(document, { subtree: true, childList: true })
          },
          { language, selector },
        )
        const { students } = await mockSyntheticNotebook(page, { names, role: 'teacher' })
        const scope = tab === 'roster' ? 'all' : courseId
        await page.goto('/?page=app&tab=' + tab + '&course=' + scope)
        const table = page.locator(selector)
        const rows = table.locator('tbody tr')
        await expect(rows.first()).toBeVisible()
        await disconnect(page)
        await page.reload()
        await expect(rows.first()).toBeVisible()
        const initial = await page.evaluate(
          () =>
            performance
              .getEntriesByName('first-students')
              .map((entry) => (entry instanceof PerformanceMark ? Number(entry.detail) : 0))[0],
        )
        expect(initial).toBeGreaterThan(0)
        expect(initial).toBeLessThan(names.length)
        await expect(table).toHaveAttribute('aria-rowcount', '481')
        const search = page.getByRole('searchbox', { name: ar ? 'ابحث عن طالب' : 'Find a student' })
        await search.fill(names[479])
        const last = table.locator('tr[data-student-id="' + students[479].studentId + '"]')
        await expect(last).toBeVisible()
        await expect(rows).toHaveCount(1)
        await expect(table).toHaveAttribute('aria-rowcount', '2')
        await search.clear()
        // The entire unfiltered list must become reachable without scrolling.
        await expect(rows).toHaveCount(names.length)
        await last.scrollIntoViewIfNeeded()
        const open = last
          .locator('button.student-name-link:visible, button.roster-mobile-open:visible')
          .first()
        await open.click()
        await expect(page).toHaveURL(/[?&]view=student\b/)
        await page.goBack()
        await expect(open).toBeFocused()
        await expect(open).toBeInViewport()
        await expect
          .poll(() =>
            page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
          )
          .toBe(true)
      },
    )
  }
}
