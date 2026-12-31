import { expect, type Page, type TestInfo } from '@playwright/test'
import { z } from 'zod'
import { offlineCheckpoint } from './offlineCheckpoint'
import { courseId, mockSyntheticNotebook } from './syntheticNotebook'

const requestSchema = z.object({
  courseId: z.uuid(),
  studentId: z.uuid(),
  attendance: z.object({ id: z.uuid(), date: z.iso.date(), clientTime: z.iso.datetime() }),
})

export async function verifyAttendanceEnrollment(
  page: Page,
  info: TestInfo,
  language: 'en' | 'ar',
) {
  const ar = language === 'ar'
  const names = ar
    ? ['نور عابد', 'نور خالد', 'نور سامر', 'نور غير نشط']
    : ['Nour Abed', 'Nour Khalil', 'Nour Samir', 'Nour Inactive']
  const [regularName, withdrawnName, newName, inactiveName] = names
  const date = '2026-11-29'
  if (info.project.name === 'mobile') await page.setViewportSize({ width: 320, height: 720 })
  await page.addInitScript(
    (locale) => localStorage.setItem('halaqa-language-preference', locale),
    language,
  )
  const courses = [
    {
      id: courseId,
      name: 'رجال الفجر',
      open: true,
      requiresEnrollment: !ar,
    },
  ]
  const notebook = await mockSyntheticNotebook(page, {
    courses,
    names,
    sessionDate: date,
  })
  const withdrawn = notebook.enrollments[1]
  withdrawn.active = false
  const newEnrollment = notebook.enrollments[2]
  notebook.enrollments[3].active = false
  if (ar) newEnrollment.provisional = true
  else notebook.enrollments.splice(2, 1)
  notebook.students[3].active = false
  const saves: z.infer<typeof requestSchema>[] = []
  await page.route('**/api/admin/attendance/enroll-present', async (route) => {
    const body = requestSchema.parse(route.request().postDataJSON())
    saves.push(body)
    if (!notebook.events.some((event) => event.id === body.attendance.id)) {
      const { studentId, attendance } = body
      const enrollment = studentId === withdrawn.studentId ? withdrawn : newEnrollment
      if (enrollment === newEnrollment) {
        if (ar) newEnrollment.provisional = false
        else notebook.enrollments.push(newEnrollment)
      }
      enrollment.active = true
      notebook.events.push({
        id: attendance.id,
        actor: notebook.teacher.name,
        clientTime: attendance.clientTime,
        receivedAt: attendance.clientTime,
        payload: {
          kind: 'attendance',
          studentId,
          enrollmentId: enrollment.id,
          date: attendance.date,
          status: 'present',
        },
      })
    }
    if (saves.length === 1) return route.abort()
    await route.fulfill({ json: { saved: true } })
  })

  await page.goto(`/?page=app&tab=attendance&course=${courseId}&date=${date}`)
  await expect(page.locator('#main-content')).toHaveClass(/workspace-dawn-attendance/)
  const list = page.getByRole('region', { name: ar ? 'قائمة الحضور' : 'Attendance list' })
  const sectionName = ar ? 'غير المسجلين' : 'Not enrolled'
  const unenrolled = page.getByRole('region', { name: sectionName })
  const action = (name: string) =>
    unenrolled.getByRole('button', {
      name: `${ar ? 'تسجيل الطالب وإثبات حضوره' : 'Enroll and mark Present'}: ${name}`,
      exact: true,
    })
  const present = (name: string) =>
    list
      .getByRole('group', {
        name: `${ar ? 'الحضور للطالب' : 'Attendance for'} ${name}`,
        exact: true,
      })
      .getByRole('button', { name: ar ? 'حاضر' : 'present', exact: true })
  await expect(list.locator('.student-name-link')).toHaveText([regularName])
  await expect(unenrolled).toHaveCount(0)
  const search = page.getByRole('searchbox', { name: ar ? 'ابحث عن طالب' : 'Find a student' })
  const term = ar ? 'نور' : 'Nour'
  if (await offlineCheckpoint(page)) {
    await search.fill(term)
    await expect(unenrolled).toHaveCount(0)
    await expect(list.getByText(withdrawnName, { exact: true })).toHaveCount(0)
    expect(saves).toHaveLength(0)
    return
  }
  await search.fill(term)
  await expect(list.locator('.student-name-link')).toHaveText([regularName])
  await expect(unenrolled.getByText(withdrawnName, { exact: true })).toBeVisible()
  await expect(unenrolled.getByText(newName, { exact: true })).toBeVisible()
  await expect(unenrolled.getByText(inactiveName, { exact: true })).toHaveCount(0)
  const rejoin = action(withdrawnName)
  await rejoin.scrollIntoViewIfNeeded()
  const size = await rejoin.boundingBox()
  expect(size?.width).toBeGreaterThanOrEqual(44)
  expect(size?.height).toBeGreaterThanOrEqual(44)
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
    (page.viewportSize()?.width ?? 0) + 1,
  )
  await info.attach(`attendance-enrollment-${language}`, {
    body: await page.screenshot({ scale: 'css', animations: 'disabled' }),
    contentType: 'image/png',
  })

  await rejoin.click()
  await page
    .getByRole('button', {
      name: ar ? 'التسجيل لهذا التاريخ' : 'Record for this date',
      exact: true,
    })
    .click()
  await expect(
    page.getByText(ar ? /تعذّر تسجيل الطالب/ : /Could not enroll and mark Present/),
  ).toBeVisible()
  await rejoin.click()
  await expect(present(withdrawnName)).toHaveAttribute('aria-pressed', 'true')
  await expect(action(withdrawnName)).toHaveCount(0)
  await expect(search).toBeFocused()
  expect(saves).toHaveLength(2)
  expect(saves[1]).toEqual(saves[0])
  expect(saves[0]).toMatchObject({ courseId, studentId: withdrawn.studentId, attendance: { date } })

  await action(newName).click()
  await expect(present(newName)).toHaveAttribute('aria-pressed', 'true')
  await expect(search).toHaveValue(term)
  await expect(unenrolled).toHaveCount(0)
  expect(saves).toHaveLength(3)
  expect(saves[2]).toMatchObject({
    courseId,
    studentId: newEnrollment.studentId,
    attendance: { date },
  })
  await page.reload()
  await expect(present(withdrawnName)).toHaveAttribute('aria-pressed', 'true')
  await expect(present(newName)).toHaveAttribute('aria-pressed', 'true')
  expect(notebook.students).toHaveLength(4)
  expect(notebook.events.filter((event) => event.id === saves[0].attendance.id)).toHaveLength(1)
}
