import { offlineCheckpoint, reconnect } from './offlineCheckpoint'
import { expect, test } from '@playwright/test'
import { z } from 'zod'
import { enrollmentSchema, neonAdminStudentEnrollSchema } from '../shared/neon'
import { attendanceToday } from '../src/queryState'
import { verifyAttendanceEnrollment } from './attendanceEnrollmentJourney'
import { courseId, mockSyntheticNotebook } from './syntheticNotebook'

const quickAttendance = neonAdminStudentEnrollSchema.extend({
  attendance: z.object({ id: z.uuid(), date: z.iso.date(), clientTime: z.iso.datetime() }),
})

for (const language of ['en', 'ar'] as const) {
  test(
    `enroll an existing student and mark Present in ${language}`,
    { tag: '@offline' },
    async ({ page }, testInfo) => {
      await verifyAttendanceEnrollment(page, testInfo, language)
    },
  )

  test(
    `add a student and mark Present from attendance in ${language}`,
    { tag: '@offline' },
    async ({ page }, testInfo) => {
      const label = (en: string, ar: string) => (language === 'ar' ? ar : en)
      if (testInfo.project.name === 'mobile')
        await page.setViewportSize({ width: 320, height: 720 })
      await page.addInitScript(
        (locale) => localStorage.setItem('halaqa-language-preference', locale),
        language,
      )
      const courseName = 'رجال الفجر'
      const notebook = await mockSyntheticNotebook(page, {
        courses: [{ id: courseId, name: courseName, open: true }],
        names: [label('Mina Synthetic', 'مينا تجريبي'), 'Omar'],
      })
      type QuickAttendance = z.infer<typeof quickAttendance>
      const saves: QuickAttendance[] = []
      let lookupUnavailable = false
      await page.route('**/api/student/name-suggestions', (route) => {
        if (lookupUnavailable) return route.fulfill({ status: 503 })
        const [candidate] = notebook.students
        return route.fulfill({
          json: {
            suggestions: [
              { studentId: candidate.studentId, name: candidate.name, group: candidate.groupName },
            ],
          },
        })
      })
      const attempts: { id: string; time: string }[] = []
      await page.route('**/api/admin/students/attendance', async (route) => {
        const body = quickAttendance.parse(route.request().postDataJSON())
        const headers = route.request().headers()
        attempts.push({ id: headers['x-edit-id'], time: headers['x-edit-time'] })
        saves.push(body)
        if (!notebook.events.some((event) => event.id === body.attendance.id)) {
          const { student, enrollment, attendance } = body
          if (!('firstName' in student)) throw new Error('The student form should send split names')
          notebook.students.push({
            kind: 'student',
            studentId: student.studentId,
            name: [student.firstName, student.lastName].filter(Boolean).join(' '),
            firstName: student.firstName,
            lastName: student.lastName ?? '',
            group: '',
            active: true,
          })
          notebook.enrollments.push(
            enrollmentSchema.parse({
              ...enrollment,
              studentId: student.studentId,
              active: true,
              level: '',
              practical: null,
              theory: null,
            }),
          )
          notebook.events.push({
            id: attendance.id,
            actor: notebook.teacher.name,
            clientTime: attendance.clientTime,
            receivedAt: attendance.clientTime,
            payload: {
              kind: 'attendance',
              studentId: student.studentId,
              enrollmentId: enrollment.id,
              date: attendance.date,
              status: 'present',
            },
          })
        }
        // The server committed the first request but its response never arrived.
        if (saves.length === 1) return route.abort()
        await route.fulfill({ json: { workspaceSaved: true, revision: String(saves.length) } })
      })
      const session = `/?page=app&view=notebook&tab=attendance&course=${courseId}&date=${attendanceToday()}`
      await page.goto(session + '&q=Omar')
      const heading = page.getByRole('heading', { level: 1, name: courseName, exact: true })
      await expect(heading).toBeVisible()
      await expect
        .poll(() => heading.locator('bdi').evaluate((name) => name.getClientRects().length))
        .toBe(1)
      const add = page.getByRole('button', {
        name: label('Add student', 'إضافة طالب'),
        exact: true,
      })
      await expect(add).toHaveAttribute('title', label('Add student', 'إضافة طالب'))
      const control = await add.boundingBox()
      expect(control?.width).toBeGreaterThanOrEqual(44)
      expect(control?.height).toBeGreaterThanOrEqual(44)
      const firstName = page.getByLabel(label('First name', 'الاسم الأول'), { exact: true })
      await add.click()
      await expect(firstName).toBeVisible()
      await page.getByRole('button', { name: label('Cancel', 'إلغاء'), exact: true }).click()
      await expect(add).toBeVisible()
      await expect(page.getByRole('searchbox')).toHaveValue('Omar')
      expect(saves).toHaveLength(0)
      await page.getByRole('searchbox').clear()
      await add.click()
      await page.reload()
      await expect(firstName).toBeVisible()
      const first = label('Mira', 'ميرا')
      const last = label('Synthetic', 'تجريبي')
      await firstName.fill(first)
      await page.getByLabel(label('Last name', 'اسم العائلة'), { exact: true }).fill(last)
      const save = page.getByRole('button', {
        name: label('Save student', 'حفظ الطالب'),
        exact: true,
      })
      await save.click()
      const popup = page.getByRole('alertdialog', {
        name: label('Is this name a typo?', 'هل يوجد خطأ إملائي في الاسم؟'),
      })
      await expect(popup).toBeVisible()
      lookupUnavailable = true
      expect(saves).toHaveLength(0)
      await popup
        .getByRole('button', { name: label('No, it’s a different person', 'لا، هذا طالب آخر') })
        .click()
      await expect(add).toBeVisible()
      await expect(firstName).toHaveCount(0)
      await expect.poll(() => saves.length).toBe(2)
      expect(attempts[0].id).toBeTruthy()
      expect(attempts[0].time).toBeTruthy()
      expect(attempts[1]).toEqual(attempts[0])
      expect(saves[1]).toEqual(saves[0])
      expect(saves[0]).toMatchObject({
        student: { firstName: first, lastName: last, active: true },
        enrollment: { courseId },
        attendance: { date: attendanceToday() },
      })
      const row = page.locator('.attendance-table tbody tr').filter({
        has: page.getByRole('button', { name: `${first} ${last}`, exact: true }),
      })
      const present = row.getByRole('button', { name: label('present', 'حاضر'), exact: true })
      await expect(present).toHaveAttribute('aria-pressed', 'true')
      await page.reload()
      await expect(present).toHaveAttribute('aria-pressed', 'true')
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(
        page.viewportSize()?.width,
      )
      if (await offlineCheckpoint(page)) {
        await page.reload()
        await expect(present).toHaveAttribute('aria-pressed', 'true')
        await add.click()
        const second = label('Sara', 'سارة')
        await firstName.fill(second)
        await page.getByLabel(label('Last name', 'اسم العائلة'), { exact: true }).fill(last)
        await save.click()
        const secondPresent = page
          .locator('.attendance-table tbody tr')
          .filter({
            has: page.getByRole('button', { name: `${second} ${last}`, exact: true }),
          })
          .getByRole('button', { name: label('present', 'حاضر'), exact: true })
        await expect(secondPresent).toHaveAttribute('aria-pressed', 'true')
        await page.reload()
        await expect(secondPresent).toHaveAttribute('aria-pressed', 'true')
        expect(saves).toHaveLength(2)
        await reconnect(page)
        await expect.poll(() => saves.length).toBe(3)
        expect(attempts[2].id).not.toBe(attempts[0].id)
        expect(saves[2]).toMatchObject({
          student: { firstName: second, lastName: last },
          enrollment: { courseId },
          attendance: { date: attendanceToday() },
        })
        await expect(secondPresent).toHaveAttribute('aria-pressed', 'true')
      }
      await page.goto(session.replace(attendanceToday(), '2020-01-01'))
      await expect(heading).toBeVisible()
      await expect(add).toHaveCount(0)
    },
  )
}
