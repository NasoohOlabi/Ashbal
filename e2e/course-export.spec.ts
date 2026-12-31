import { openCourseSettings } from './courseSettings'
import { expect, test } from '@playwright/test'
import { mkdir, readFile } from 'node:fs/promises'
import { unzipSync, strFromU8 } from 'fflate'
import { clickRecordAction } from './recordActions'
import { disconnect } from './offlineCheckpoint'
import { courseId, mockSyntheticNotebook } from './syntheticNotebook'

test.use({ trace: 'off' })
const admin = '10000000-0000-4000-8000-000000000001'
const student = '20000000-0000-4000-8000-000000000001'
const course = '30000000-0000-4000-8000-000000000001'
const enrollment = '40000000-0000-4000-8000-000000000001'

for (const width of [320, 390, 1280]) {
  for (const ar of [false, true]) {
    test(`downloads saved course workbook at ${width}px ${ar ? 'Arabic' : 'English'}`, async ({
      page,
    }, testInfo) => {
      await page.setViewportSize({ width, height: 900 })
      const teacher = {
        role: 'administrator',
        id: admin,
        name: 'Admin',
        canRead: true,
        canWrite: true,
        expiresAt: null,
      }
      const students = [
        {
          kind: 'student',
          studentId: student,
          name: 'Synthetic Student',
          firstName: 'Synthetic',
          lastName: 'Student',
          group: 'A',
          active: false,
          teacherId: admin,
        },
        {
          kind: 'student',
          studentId: '20000000-0000-4000-8000-000000000002',
          name: 'Active Student',
          firstName: 'Active',
          lastName: 'Student',
          group: 'A',
          active: true,
          teacherId: admin,
          location: 'Synthetic location',
        },
      ]
      const courses = [{ id: course, name: 'Course A', open: true }]
      const enrollments = [
        {
          id: enrollment,
          courseId: course,
          studentId: student,
          level: '',
          practical: 0,
          theory: null,
          active: false,
          handbookReceived: false,
          notes: 'private note',
        },
        {
          id: '40000000-0000-4000-8000-000000000002',
          courseId: course,
          studentId: '20000000-0000-4000-8000-000000000002',
          level: 'A',
          practical: null,
          theory: null,
          active: true,
          handbookReceived: false,
          notes: '',
        },
      ]
      const event = (id: string, payload: object) => ({
        id,
        actor: 'Admin',
        clientTime: '2026-01-01T00:00:00.000Z',
        receivedAt: '',
        payload,
      })
      const events = [
        event('50000000-0000-4000-8000-000000000001', {
          kind: 'attendance',
          studentId: student,
          enrollmentId: enrollment,
          date: '2026-01-01',
          status: 'absent',
        }),
        event('50000000-0000-4000-8000-000000000002', {
          kind: 'reversal',
          targetId: '50000000-0000-4000-8000-000000000001',
          reason: 'Correction',
        }),
        event('50000000-0000-4000-8000-000000000003', {
          kind: 'attendance',
          studentId: student,
          enrollmentId: enrollment,
          date: '2026-01-01',
          status: 'present',
        }),
      ]
      await page.route('**/api/auth/**', (route) =>
        route.fulfill({
          json: {
            user: {
              id: admin,
              name: 'Admin',
              email: 'admin@example.test',
              emailVerified: true,
              createdAt: new Date().toISOString(),
              updatedAt: new Date().toISOString(),
            },
            session: {
              id: 'session',
              userId: admin,
              token: 'synthetic',
              expiresAt: new Date(Date.now() + 3600000).toISOString(),
              createdAt: new Date().toISOString(),
              updatedAt: new Date().toISOString(),
            },
          },
        }),
      )
      await page.route('**/api/**', (route) => {
        const path = new URL(route.request().url()).pathname
        if (path.startsWith('/api/auth/')) return route.fallback()
        if (path === '/api/me') return route.fulfill({ json: { account: teacher } })
        if (path === '/api/admin')
          return route.fulfill({ json: { accounts: [], teachers: [], students } })
        return route.fulfill({ json: { teacher, students, courses, enrollments, events } })
      })
      if (ar)
        await page.addInitScript(() => localStorage.setItem('halaqa-language-preference', 'ar'))
      await page.goto('/?page=app')
      await openCourseSettings(page, ar)
      await clickRecordAction(
        page.getByRole('row').filter({ hasText: 'Course A' }),
        ar ? 'إدارة الطلاب' : 'Manage students',
      )
      const button = page.getByRole('button', { name: ar ? 'تصدير Excel' : 'Export Excel' })
      await expect(button).toBeVisible()
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
      ).toBe(true)
      await button.click()
      const dialog = page.getByRole('dialog')
      const report = dialog.getByRole('combobox', { name: ar ? 'التقرير' : 'Report', exact: true })
      const save = dialog.getByRole('button', { name: ar ? 'تنزيل Excel' : 'Download Excel' })
      await expect(report).toHaveValue('students')
      await expect(report.locator('option')).toHaveCount(2)
      await page.keyboard.press('Escape')
      await expect(dialog).toBeHidden()
      await expect(button).toBeFocused()
      await button.click()
      await mkdir('.artifacts/verification', { recursive: true })
      if ((width === 320 && ar) || (width === 1280 && !ar))
        await page.screenshot({
          path: `.artifacts/verification/course-export-${testInfo.project.name}-${width}-${ar ? 'ar' : 'en'}.png`,
          fullPage: true,
        })
      const downloadXml = async (kind: string) => {
        const pending = page.waitForEvent('download')
        await save.click()
        const download = await pending
        const path = `.artifacts/verification/course-export-${testInfo.project.name}-${width}-${ar ? 'ar' : 'en'}-${kind}.xlsx`
        await download.saveAs(path)
        await expect(dialog).toBeHidden()
        return Object.values(unzipSync(new Uint8Array(await readFile(path))))
          .map((bytes) => strFromU8(bytes))
          .join('\n')
      }
      if (width === 390) {
        await dialog.getByText(ar ? 'خيارات متقدمة' : 'Advanced options', { exact: true }).click()
        const location = dialog.getByRole('checkbox', { name: ar ? 'الموقع' : 'Location' })
        await expect(location).toHaveCSS('width', '20px')
        await expect(location).toHaveCSS('height', '20px')
        await expect(location.locator('..')).toHaveCSS('cursor', 'pointer')
        await location.check()
        await dialog
          .getByRole('combobox', { name: ar ? 'التسجيل' : 'Enrollment', exact: true })
          .selectOption('active')
        const details = await downloadXml('students')
        expect(details).toContain('Synthetic location')
        expect(details).not.toContain('>Synthetic<')
        expect(details).not.toContain(ar ? 'نظري' : 'Theory')
        return
      }
      await report.selectOption('attendance')
      const advanced = dialog.getByText(ar ? 'خيارات متقدمة' : 'Advanced options', { exact: true })
      await advanced.click()
      const mark = dialog.getByRole('combobox', {
        name: ar ? 'حالة الحضور' : 'Attendance status',
        exact: true,
      })
      await mark.selectOption('absent')
      await expect(save).toBeEnabled()
      const absences = await downloadXml('unchecked')
      expect(absences).toContain('2026-01-01')
      expect(absences).toContain(ar ? 'غائب' : 'Absent')
      expect(absences).toContain('>Active<')
      expect(absences).not.toContain('>Synthetic<')
      await button.click()
      await report.selectOption('attendance')
      await advanced.click()
      await mark.selectOption('present')
      const from = dialog.getByLabel(ar ? 'من تاريخ' : 'From date')
      const to = dialog.getByLabel(ar ? 'إلى تاريخ' : 'To date')
      await from.fill('2026-01-02')
      await to.fill('2026-01-01')
      await expect(save).toBeDisabled()
      await from.fill('2026-01-01')
      const identities = dialog.getByRole('checkbox', { name: ar ? 'اسم العائلة' : 'Last name' })
      await identities.uncheck()
      await expect(save).toBeEnabled()
      expect(await dialog.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(
        true,
      )
      expect(
        await dialog.evaluate((element) => {
          const bounds = element.getBoundingClientRect()
          return bounds.left >= 0 && bounds.right <= window.innerWidth
        }),
      ).toBe(true)
      const records = await downloadXml('attendance')
      expect(records).toContain('2026-01-01')
      expect(records).toContain(ar ? 'حاضر' : 'Present')
      expect(records).toContain('Synthetic')
      expect(records).not.toContain(ar ? 'اسم العائلة' : 'Last name')
      expect(records).not.toContain(ar ? 'الحد الأدنى للحضور %' : 'Minimum attendance %')
    })
  }
}

for (const language of ['en', 'ar']) {
  test(
    `large course exports every member before scrolling in ${language}`,
    { tag: ['@offline', '@landscape'] },
    async ({ page }) => {
      const ar = language === 'ar'
      await page.addInitScript(
        (lang) => localStorage.setItem('halaqa-language-preference', lang),
        language,
      )
      const names = Array.from(
        { length: 480 },
        (_, index) => 'Learner' + String(index).padStart(3, '0'),
      )
      const { students } = await mockSyntheticNotebook(page, { names, sessionDate: '2026-03-09' })
      await page.route('**/api/admin', (route) =>
        route.fulfill({
          json: {
            accounts: [],
            teachers: [],
            students: students.map((row) => ({
              ...row,
              firstName: row.name,
              lastName: '',
              teacherId: null,
            })),
          },
        }),
      )
      await page.goto('/?page=app&view=courses&courseView=students&course=' + courseId)
      const table = page.locator('.course-students-table')
      const rows = table.locator('tbody tr')
      const exportButton = page.getByRole('button', { name: ar ? 'تصدير Excel' : 'Export Excel' })
      await expect(table).toHaveAttribute('aria-rowcount', '481')
      await disconnect(page)
      await page.reload()
      await expect(exportButton).toBeEnabled()
      const initial = await rows.count()
      expect(initial).toBeGreaterThan(0)
      expect(initial).toBeLessThan(names.length)
      await exportButton.click()
      const file = page.waitForEvent('download')
      await page.getByRole('button', { name: ar ? 'تنزيل Excel' : 'Download Excel' }).click()
      const download = await file
      const workbook = unzipSync(await readFile(await download.path()))
      const sheet = strFromU8(workbook['xl/worksheets/sheet1.xml'])
      expect(sheet.match(/<row\b/g)).toHaveLength(names.length + 1)
      const xml = Object.values(workbook)
        .map((part) => strFromU8(part))
        .join('\n')
      expect(xml).toContain(names[0])
      expect(xml).toContain(names.at(-1))
      await expect(page.getByRole('dialog')).toBeHidden()

      // Opening the roster needs only its catalog. An attendance request
      // must still find the full saved notebook without a connection.
      await exportButton.click()
      const dialog = page.getByRole('dialog')
      await dialog
        .getByRole('combobox', { name: ar ? 'التقرير' : 'Report', exact: true })
        .selectOption('attendance')
      const pending = page.waitForEvent('download')
      await dialog.getByRole('button', { name: ar ? 'تنزيل Excel' : 'Download Excel' }).click()
      const attendance = await pending
      const record = Object.values(unzipSync(await readFile(await attendance.path())))
        .map((part) => strFromU8(part))
        .join('\n')
      expect(record).toContain('2026-03-09')
      expect(record).toContain(ar ? 'حاضر' : 'Present')
      expect(record).toContain(names[0])
      await expect(dialog).toBeHidden()

      // The list grows by keyboard as well as by scrolling. Nothing offscreen
      // is excluded from a search or a filtered bulk selection.
      await rows
        .last()
        .getByRole('switch')
        .evaluate((input: HTMLInputElement) => input.focus({ preventScroll: true }))
      await expect.poll(() => rows.count()).toBeGreaterThan(initial)
      const expanded = await rows.count()
      await rows.last().scrollIntoViewIfNeeded()
      await expect.poll(() => rows.count()).toBeGreaterThan(expanded)
      const search = page.getByRole('searchbox', { name: ar ? 'البحث عن طالب' : 'Find a student' })
      await search.fill(names[479])
      await expect(rows.filter({ hasText: names[479] }).getByRole('switch')).toBeChecked()
      await search.clear()
      await page
        .getByRole('combobox', { name: ar ? 'عرض الطلاب' : 'Student view' })
        .selectOption('groups')
      await page
        .getByRole('button', { name: ar ? 'تحديد كل المطابقين (480)' : 'Select all matches (480)' })
        .click()
      await expect(
        page.getByText(ar ? 'المحدد: 480' : 'Selected: 480', { exact: true }),
      ).toBeVisible()
      await expect
        .poll(() => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth))
        .toBe(true)
    },
  )
}
