import { expectQueued, offlineCheckpoint, runningOffline } from './offlineCheckpoint'
import { expect, test } from '@playwright/test'
import { courseId, mockSyntheticNotebook } from './syntheticNotebook'

for (const locale of ['en', 'ar']) {
  test(
    `dashboard student scope and count (${locale})`,
    { tag: ['@landscape', '@offline'] },
    async ({ page }, info) => {
      const ar = locale === 'ar'
      await page.addInitScript((language) => {
        localStorage.setItem('halaqa-language-preference', language)
        localStorage.setItem('halaqa-theme', 'dark')
      }, locale)
      if (info.project.name === 'mobile') await page.setViewportSize({ width: 320, height: 720 })
      const names = Array.from({ length: 18 }, (_, index) =>
        ar ? `طالب تجريبي ${index + 1}` : `Sample Student ${index + 1}`,
      )
      const { students, teacher } = await mockSyntheticNotebook(page, { names, role: 'teacher' })
      students.slice(0, 14).forEach((student) => {
        student.teacherId = teacher.id
      })
      students.slice(14).forEach((student) => {
        student.teacherId = null
      })
      students[17].active = false
      await page.goto(`/?page=app&course=${courseId}`)
      const header = page.locator('.workspace-page-header').filter({
        has: page.getByRole('heading', { name: ar ? 'الحضور والملاحظات' : 'Attendance & notes' }),
      })
      const scope = header.getByRole('combobox', { name: ar ? 'نطاق الطلاب' : 'Student scope' })
      const badge = header.locator('.student-scope-count')
      await expect(scope).toHaveValue('')
      await expect(badge).toHaveText('14')
      await expect(scope).toHaveAccessibleDescription(ar ? 'الطلاب 14' : 'Students 14')
      await expect(header.locator('.workspace-count')).toHaveCount(0)
      await page.evaluate(() => document.fonts.ready)
      await info.attach(`dashboard-student-scope-${locale}`, {
        body: await page.screenshot({ scale: 'css', animations: 'disabled' }),
        contentType: 'image/png',
      })
      await offlineCheckpoint(page)
      await scope.selectOption('all')
      await expect(badge).toHaveText('17')
      await expect(header.locator('.student-scope-label')).toHaveText(
        ar ? 'جميع الطلاب النشطين' : 'All active students',
      )
      await expect(page).toHaveURL(/[?&]studentScope=all\b/)
      await page.reload()
      await expect(scope).toHaveValue('all')
      await expect(badge).toHaveText('17')
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(
        page.viewportSize()?.width,
      )
      if (info.project.name === 'mobile') {
        await info.attach(`dashboard-all-students-${locale}`, {
          body: await page.screenshot({ scale: 'css', animations: 'disabled' }),
          contentType: 'image/png',
        })
      }
      await scope.selectOption('')
      await expect(badge).toHaveText('14')
    },
  )

  test(
    `teachers start with their students and can reach other groups and former students (${locale})`,
    { tag: '@offline' },
    async ({ page }, info) => {
      const ar = locale === 'ar'
      const names = ['Amina Stone', 'Bilal River', 'Yusuf Hill', 'Maryam Vale']
      const [own, other, unassigned, former] = names
      await page.addInitScript((language) => {
        localStorage.setItem('halaqa-language-preference', language)
      }, locale)
      if (info.project.name === 'mobile') await page.setViewportSize({ width: 320, height: 720 })
      const { students, teacher } = await mockSyntheticNotebook(page, { names, role: 'teacher' })
      students[0].teacherId = teacher.id
      students[1].teacherId = crypto.randomUUID()
      students[2].teacherId = null
      students[3].teacherId = null
      students[3].active = false
      await page.route('**/api/memorization?*', (route) =>
        route.fulfill({ json: { pages: [], enrollments: [] } }),
      )

      // Only this student's memorization history has been prepared.
      const history = page.locator('.memo-history summary')
      if (runningOffline()) {
        await page.goto(`/?page=app&view=memorization&student=${students[3].studentId}`)
        await expect(history).toBeVisible()
      }
      await page.goto(`/?page=app&tab=roster&course=${courseId}`)
      const offline = await offlineCheckpoint(page)
      const scope = page.getByRole('combobox', { name: ar ? 'نطاق الطلاب' : 'Student scope' })
      const roster = page.locator('.roster-students-table tbody')
      const row = (name: string) => roster.getByRole('row').filter({ hasText: name })
      const open = (name: string) =>
        row(name)
          .getByRole('button', { name: ar ? /^فتح الطالب/ : /^Open student/ })
          .click()
      await expect(scope).toHaveValue('')
      await expect(row(own)).toBeVisible()
      await expect(row(other)).toHaveCount(0)
      const search = page.getByRole('searchbox', { name: ar ? 'ابحث عن طالب' : 'Find a student' })
      await search.fill(other)
      await expect(row(other)).toBeVisible()
      await open(other)
      await page.reload()
      await expect(page.locator('.student-detail-profile')).toContainText(other)
      const memorization = page.getByRole('button', {
        name: ar ? 'فتح سجل الحفظ' : 'Open memorization',
      })
      if (offline) await expect(memorization).toHaveCount(0)
      else await expect(memorization).toBeEnabled()
      await page
        .getByRole('button', { name: ar ? 'تسجيل الحضور' : 'Take attendance', exact: true })
        .click()
      const present = page.getByRole('button', { name: ar ? 'حاضر' : 'present', exact: true })
      await expect(present).toHaveAttribute('aria-pressed', 'false')
      const saved = offline
        ? undefined
        : page.waitForResponse(
            (response) => response.url().endsWith('/api/attendance/sync') && response.ok(),
          )
      await present.click()
      await expect(present).toHaveAttribute('aria-pressed', 'true')
      if (offline) await expectQueued(page, 1)
      else await saved
      await page.reload()
      await expect(present).toHaveAttribute('aria-pressed', 'true')
      await search.clear()
      await expect(page.locator('.attendance-table tbody')).toContainText(own)
      await expect(page.locator('.attendance-table tbody')).not.toContainText(other)
      await scope.selectOption('all')
      await expect(page.locator('.attendance-table tbody')).toContainText(unassigned)
      await expect(page.locator('.attendance-table tbody')).not.toContainText(former)

      await page
        .getByRole('navigation', { name: ar ? 'التنقل الرئيسي' : 'Main navigation' })
        .getByRole('button', { name: ar ? 'الطلاب' : 'Students', exact: true })
        .click()
      await scope.selectOption('inactive')
      if (!offline) await page.reload()
      await expect(scope).toHaveValue('inactive')
      await expect(row(former)).toBeVisible()
      await expect(row(own)).toHaveCount(0)
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(
        page.viewportSize()?.width,
      )
      await open(former)
      await expect(page.locator('.student-detail-profile')).toContainText(former)
      await expect(
        page.getByRole('button', { name: ar ? 'تسجيل الحضور' : 'Take attendance', exact: true }),
      ).toHaveCount(0)
      await memorization.click()
      await expect(history).toBeVisible()
      if (offline) {
        await page.reload()
        await expect(history).toBeVisible()
      }
      await expect(
        page.getByRole('button', { name: ar ? 'تسجيل صفحات' : 'Record pages', exact: true }),
      ).toHaveCount(0)
    },
  )
}
