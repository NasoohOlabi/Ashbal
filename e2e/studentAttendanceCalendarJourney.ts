import { expect, type Page, type TestInfo } from '@playwright/test'
import { makeEvent } from '../shared/ledger'
import { offlineAttendanceSyncSchema } from '../shared/offlineAttendance'
import { expectQueued, offlineCheckpoint, reconnect } from './offlineCheckpoint'
import { courseId, mockSyntheticNotebook } from './syntheticNotebook'

export async function verifyStudentAttendanceCalendar(
  page: Page,
  info: TestInfo,
  language: 'en' | 'ar',
) {
  const ar = language === 'ar'
  const selectedDate = '2026-09-10'
  const sessionDate = '2026-09-11'
  const courseName = ar ? 'الدورة التجريبية' : 'Synthetic course'
  const closedName = ar ? 'دورة مغلقة' : 'Closed course'
  const closedCourseId = crypto.randomUUID()
  const { students, enrollments, events, teacher } = await mockSyntheticNotebook(page, {
    role: 'teacher',
    sessionDate,
    courses: [
      { id: courseId, name: courseName, open: true },
      { id: closedCourseId, name: closedName, open: false },
    ],
  })
  const { studentId } = students[0]
  const enrollmentId = enrollments[0].id
  const closedEnrollment = { ...enrollments[0], id: crypto.randomUUID(), courseId: closedCourseId }
  enrollments.push(closedEnrollment)
  const original = makeEvent(teacher.name, {
    kind: 'attendance',
    studentId,
    enrollmentId,
    date: selectedDate,
    status: 'absent',
  })
  events.push(
    original,
    makeEvent(teacher.name, {
      kind: 'attendance',
      studentId,
      enrollmentId: closedEnrollment.id,
      date: selectedDate,
      status: 'present',
    }),
  )

  await page.addInitScript(
    (value) => localStorage.setItem('halaqa-language-preference', value),
    language,
  )
  if (info.project.name === 'mobile') await page.setViewportSize({ width: 320, height: 844 })
  await page.goto(
    `/?page=app&course=${courseId}&view=student&tab=attendance&student=${studentId}&date=${sessionDate}`,
  )
  const history = page.getByRole('region', {
    name: ar ? 'سجل الحضور' : 'Attendance history',
  })
  const day = (date: string) =>
    history
      .getByRole('table')
      .getByRole('button')
      .filter({ has: page.locator(`time[datetime="${date}"]`) })
  const group = history.getByRole('radiogroup', { name: courseName })
  const present = group.getByRole('radio', { name: ar ? 'حاضر' : 'Present', exact: true })
  const absent = group.getByRole('radio', { name: ar ? 'غائب' : 'Absent', exact: true })
  const excused = group.getByRole('radio', { name: ar ? 'معذور' : 'Excused', exact: true })
  await expect(day(sessionDate)).toHaveAttribute('aria-pressed', 'true')
  await expect(present).toBeChecked()
  const offline = await offlineCheckpoint(page)
  await day(selectedDate).click()
  await expect(absent).toBeChecked()
  await group.scrollIntoViewIfNeeded()
  await info.attach(`staff-calendar-${language}`, {
    body: await page.screenshot({ scale: 'css', animations: 'disabled' }),
    contentType: 'image/png',
  })
  for (const radio of [present, absent, excused]) {
    const bounds = await radio.locator('..').boundingBox()
    expect(bounds?.width).toBeGreaterThanOrEqual(44)
    expect(bounds?.height).toBeGreaterThanOrEqual(44)
  }
  expect((await group.boundingBox())?.height).toBeLessThanOrEqual(48)
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
    page.viewportSize()!.width + 1,
  )

  const write = page.waitForResponse(
    (response) => new URL(response.url()).pathname === '/api/attendance/sync' && response.ok(),
  )
  if (info.project.name === 'chromium') await absent.press('ArrowDown')
  else await excused.locator('..').tap()
  await expect(excused).toBeChecked()
  await expect(day(selectedDate)).toHaveAccessibleName(ar ? /معذور/ : /excused/i)
  await expect(page.getByRole('alertdialog')).toHaveCount(0)
  await expect(page).toHaveURL(new RegExp(`[?&]date=${sessionDate}(?:&|$)`))
  if (offline) {
    await expectQueued(page, 1)
    await page.reload()
    await day(selectedDate).click()
    await expect(excused).toBeChecked()
    await reconnect(page)
  }
  const { records } = offlineAttendanceSyncSchema.parse((await write).request().postDataJSON())
  expect(records).toHaveLength(1)
  expect(records[0]).toMatchObject({
    expectedEventId: original.id,
    event: { payload: { studentId, enrollmentId, date: selectedDate, status: 'excused' } },
  })
  await info.attach(`calendar-attendance-options-${language}`, {
    body: await group.screenshot({ animations: 'disabled' }),
    contentType: 'image/png',
  })

  await page.reload()
  await expect(present).toBeChecked()
  await day(selectedDate).click()
  await expect(excused).toBeChecked()
  await page.goto(
    `/?page=app&course=${closedCourseId}&view=student&tab=attendance&student=${studentId}`,
  )
  await page.locator('.student-details-history summary').click()
  await expect(day(selectedDate)).toHaveAccessibleName(ar ? /حاضر/ : /present/i)
  await expect(history.getByText(closedName, { exact: true })).toBeVisible()
  await expect(history.getByRole('radio')).toHaveCount(0)
}
