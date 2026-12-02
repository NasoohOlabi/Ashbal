import { offlineCheckpoint } from './offlineCheckpoint'
import { expect, test } from '@playwright/test'
import { z } from 'zod'
import { enrollmentSchema, neonAdminStudentEnrollSchema } from '../shared/neon'
import { today } from '../src/queryState'
import { courseId, mockSyntheticNotebook } from './syntheticNotebook'

const quickAttendance = neonAdminStudentEnrollSchema.extend({
  attendance: z.object({ id: z.uuid(), date: z.iso.date(), clientTime: z.iso.datetime() }),
})

for (const language of ['en', 'ar']) {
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
      let lookups = 0
      await page.route('**/api/student/name-suggestions', (route) => {
        lookups++
        if (lookups > 1) return route.fulfill({ status: 503 })
        const [candidate] = notebook.students
        return route.fulfill({
          json: {
            suggestions: [
              { studentId: candidate.studentId, name: candidate.name, group: candidate.groupName },
            ],
          },
        })
      })
      await page.route('**/api/admin/students/attendance', async (route) => {
        const body = quickAttendance.parse(route.request().postDataJSON())
        saves.push(body)
        if (saves.length === 1) {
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
          return route.abort()
        }
        await route.fulfill({ json: { accounts: [], teachers: [], students: notebook.students } })
      })
      const session = `/?page=app&view=notebook&tab=attendance&course=${courseId}&date=${today()}`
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
      expect(saves).toHaveLength(0)
      await popup
        .getByRole('button', { name: label('No, it’s a different person', 'لا، هذا طالب آخر') })
        .click()
      await expect.poll(() => saves.length).toBe(1)
      await expect(save).toBeEnabled()
      await expect(firstName).toHaveValue(first)
      await save.click()
      await expect(add).toBeVisible()
      expect(saves).toHaveLength(2)
      expect(lookups).toBe(2)
      expect(saves[1]).toEqual(saves[0])
      expect(saves[0]).toMatchObject({
        student: { firstName: first, lastName: last, active: true },
        enrollment: { courseId },
        attendance: { date: today() },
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
        await expect(add).toHaveCount(0)
        await page.goto(session.replace('view=notebook', 'view=add-attendance-student'))
        await expect(firstName).toBeVisible()
        await expect(save).toBeDisabled()
        expect(saves).toHaveLength(2)
      }
      await page.goto(session.replace(today(), '2020-01-01'))
      await expect(heading).toBeVisible()
      await expect(add).toHaveCount(0)
    },
  )
}
