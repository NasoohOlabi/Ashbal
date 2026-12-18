import { expect, type Page, type TestInfo } from '@playwright/test'
import { attendanceToday } from '../src/queryState'
import { clickAccountAction } from './profileActions'
import { courseId, mockSyntheticNotebook } from './syntheticNotebook'

export async function verifyAttendanceDateNavigation(page: Page) {
  const date = attendanceToday()
  const priorDay = previousDay(date)
  await mockSyntheticNotebook(page)

  const nav = page.getByRole('navigation', { name: 'Main navigation' })
  const attendance = nav.getByRole('button', { name: 'Attendance', exact: true })
  const sessionDate = page.getByLabel('Session date', { exact: true })
  for (const destination of ['Settings', 'Dashboard']) {
    await page.goto(`/?page=app&tab=attendance&course=${courseId}&date=${priorDay}`)
    await expect(sessionDate).toHaveValue(priorDay)
    await nav.getByRole('button', { name: destination, exact: true }).click()
    await attendance.click()
    await expect(sessionDate).toHaveValue(date)
    await page.goBack()
    await expect(page.locator('.dashboard')).toBeVisible()
    await page.goForward()
    await expect(sessionDate).toHaveValue(date)
  }

  await sessionDate.fill(date)
  await clickAccountAction(page, 'Homepage')
  await page.getByRole('button', { name: 'Go to app', exact: true }).click()
  await attendance.click()
  await expect(sessionDate).toHaveValue(date)
}

function previousDay(date: string) {
  const day = new Date(`${date}T12:00:00Z`)
  day.setUTCDate(day.getUTCDate() - 1)
  return day.toISOString().slice(0, 10)
}

export async function verifyAttendanceDateGuard(
  page: Page,
  testInfo: TestInfo,
  language: 'en' | 'ar',
) {
  const ar = language === 'ar'
  const student = ar ? 'طالب تجريبي' : 'Synthetic student'
  const date = attendanceToday()
  const priorDay = previousDay(date)
  const { events } = await mockSyntheticNotebook(page, { names: [student], sessionDate: date })
  const marks = () =>
    events.flatMap(({ payload }) => (payload.kind === 'attendance' ? [payload] : []))
  await page.addInitScript(
    (value) => localStorage.setItem('halaqa-language-preference', value),
    language,
  )
  await page.goto(`/?page=app&tab=attendance&course=${courseId}&date=${priorDay}`)

  const sessionDate = page.getByLabel(ar ? 'تاريخ الجلسة' : 'Session date', { exact: true })
  const controls = page.getByLabel(`${ar ? 'الحضور للطالب' : 'Attendance for'} ${student}`)
  const present = controls.getByRole('button', { name: ar ? 'حاضر' : 'present', exact: true })
  const dialog = page.getByRole('alertdialog', {
    name: ar ? 'تأكيد تاريخ الحضور' : 'Confirm attendance date',
  })
  const cancel = dialog.getByRole('button', { name: ar ? 'إلغاء' : 'Cancel', exact: true })
  const confirm = dialog.getByRole('button', {
    name: ar ? 'التسجيل لهذا التاريخ' : 'Record for this date',
    exact: true,
  })
  await expect(sessionDate).toHaveValue(priorDay)
  await present.click()
  await expect(dialog.locator('time')).toHaveAttribute('datetime', priorDay)
  await expect(cancel).toBeFocused()
  await expect(dialog).toBeInViewport({ ratio: 0.99 })
  for (const button of [cancel, confirm]) {
    await expect(button).toBeInViewport({ ratio: 0.99 })
    const box = await button.boundingBox()
    expect(box?.width).toBeGreaterThanOrEqual(44)
    expect(box?.height).toBeGreaterThanOrEqual(44)
  }
  await testInfo.attach(`past-attendance-confirmation-${language}`, {
    body: await page.screenshot({ scale: 'css', animations: 'disabled' }),
    contentType: 'image/png',
  })
  await cancel.click()
  await expect(dialog).toHaveCount(0)
  await expect(present).toHaveAttribute('aria-pressed', 'false')
  expect(marks()).toHaveLength(1)

  await present.click()
  await confirm.click()
  await expect.poll(() => marks()).toHaveLength(2)
  expect(marks().at(-1)).toMatchObject({ date: priorDay, status: 'present' })
  await expect(present).toHaveAttribute('aria-pressed', 'true')
  await present.click()
  await expect.poll(() => marks()).toHaveLength(3)
  expect(marks().at(-1)).toMatchObject({ date: priorDay, status: null })
  await expect(dialog).toHaveCount(0)

  await page.evaluate(() => {
    Object.defineProperty(document, 'hidden', { value: true, configurable: true })
    document.dispatchEvent(new Event('visibilitychange'))
    Reflect.deleteProperty(document, 'hidden')
    document.dispatchEvent(new Event('visibilitychange'))
  })
  await present.click()
  await expect(dialog).toBeVisible()
  await cancel.click()
  expect(marks()).toHaveLength(3)

  await sessionDate.fill(date)
  await expect(present).toHaveAttribute('aria-pressed', 'true')
  await present.click()
  await expect.poll(() => marks()).toHaveLength(4)
  expect(marks().at(-1)).toMatchObject({ date, status: null })
  await expect(dialog).toHaveCount(0)
  await sessionDate.fill(priorDay)
  await present.click()
  await expect(dialog).toBeVisible()
  await cancel.click()
  expect(marks()).toHaveLength(4)
}
