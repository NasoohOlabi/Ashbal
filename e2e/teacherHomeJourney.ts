import { expect, type Page, type TestInfo } from '@playwright/test'
import { makeEvent } from '../shared/ledger'
import { offlineCheckpoint, reconnect } from './offlineCheckpoint'
import { courseId, mockSyntheticNotebook } from './syntheticNotebook'

export async function verifyTeacherHome(page: Page, testInfo: TestInfo, language: 'en' | 'ar') {
  const ar = language === 'ar'
  const label = (en: string, arabic: string) => (ar ? arabic : en)
  const date = '2026-12-05'
  const name = label('Amina Ali', 'آمنة علي')
  const { students, teacher, events, enrollments } = await mockSyntheticNotebook(page, {
    role: 'teacher',
    names: [name, 'Omar', 'Inactive', 'Other group'],
    sessionDate: date,
  })
  students[2].active = false
  students[3].teacherId = crypto.randomUUID()
  events.push(
    makeEvent(teacher.name, {
      kind: 'attendance',
      studentId: students[1].studentId,
      enrollmentId: enrollments[1].id,
      date,
      status: 'absent',
    }),
  )
  const points: unknown[] = []
  const pages: unknown[] = []
  await page.route('**/api/points/manual', (route) => {
    points.push(route.request().postDataJSON())
    return route.fulfill({
      status: points.length === 1 ? 503 : 200,
      json: { ok: points.length > 1 },
    })
  })
  await page.route('**/api/memorization/record', (route) => {
    pages.push(route.request().postDataJSON())
    return route.fulfill({ json: { ok: true } })
  })
  await page.addInitScript(
    (value) => localStorage.setItem('halaqa-language-preference', value),
    language,
  )
  await page.goto(`/?page=app&date=${date}&course=${courseId}`)
  const home = page.locator('.dashboard')
  const search = home.getByRole('searchbox', { name: label('Find a student', 'ابحث عن طالب') })
  await expect(search).toBeVisible()
  const offline = await offlineCheckpoint(page)
  const sheet = page.getByRole('dialog', { name: new RegExp(`^(Omar|${name})$`) })
  const action = (en: string, arabic: string) =>
    sheet.getByRole('button', { name: label(en, arabic), exact: true })
  const note = action('Add note', 'إضافة ملاحظة')
  const award = action('Award points', 'منح نقاط')
  const record = action('Record memorization', 'تسجيل الحفظ')
  const profile = action('View full profile', 'عرض الملف الكامل')
  const save = action('Save', 'حفظ')
  async function capture(stage: string) {
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(
      true,
    )
    if (await sheet.isVisible()) {
      expect(await sheet.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true)
      // Success notifications from a previous action must leave the next form usable.
      for (const field of await sheet.getByRole('textbox').all()) {
        expect(
          await field.evaluate((input) => {
            const { x, y, width, height } = input.getBoundingClientRect()
            return document.elementFromPoint(x + width / 2, y + height / 2) === input
          }),
        ).toBe(true)
      }
    }
    await testInfo.attach(`teacher-home-${stage}-${language}`, {
      body: await page.screenshot({ scale: 'css', animations: 'disabled' }),
      contentType: 'image/png',
    })
  }
  const followup = home.getByRole('button', { name: 'Omar', exact: true })
  if (testInfo.project.name === 'mobile-landscape') {
    await expect(followup).toBeInViewport()
    expect(
      await followup.evaluate((button) => {
        const name = new Range()
        name.selectNodeContents(button)
        const { top, bottom } = name.getBoundingClientRect()
        return top >= 0 && bottom <= innerHeight
      }),
    ).toBe(true)
  }
  await capture('start')
  await followup.click()
  await expect(sheet).toContainText('Omar')
  await page.keyboard.press('Escape')
  await expect(sheet).toBeHidden()
  await expect(followup).toBeFocused()
  for (const excluded of ['Other group', 'Inactive']) {
    await search.fill(excluded)
    await expect(home.getByRole('button', { name: excluded, exact: true })).toHaveCount(0)
  }
  await search.fill(name)
  const student = home.getByRole('button', { name, exact: true })
  await student.click()
  await expect(sheet).toContainText(name)
  for (const button of [note, award, record, profile]) {
    await expect(button).toBeInViewport()
    expect((await button.boundingBox())?.height).toBeGreaterThanOrEqual(44)
  }
  await capture('actions')
  if (offline) {
    await expect(award).toBeDisabled()
    await expect(record).toBeDisabled()
  }
  await note.click()
  await expect(sheet.locator('time')).toHaveAttribute('datetime', date)
  const text = label('Practise the last verse', 'مراجعة الآية الأخيرة')
  await sheet.getByRole('textbox', { name: ar ? /ملاحظة/ : 'Note' }).fill(text)
  await sheet
    .getByLabel(label('Tags, separated by commas', 'الوسوم، مفصولة بفواصل'))
    .fill('Review، #Review')
  await capture('note')
  await save.click()
  await expect(sheet).toBeHidden()
  if (offline) {
    expect(events).toHaveLength(3)
    await reconnect(page)
  }
  await expect
    .poll(() => events.map((event) => event.payload))
    .toContainEqual({
      kind: 'note',
      studentId: students[0].studentId,
      tags: ['review'],
      text,
      date,
    })
  await expect(search).toHaveValue(name)
  const credit = {
    studentId: students[0].studentId,
    enrollmentId: enrollments[0].id,
    teacherId: teacher.id,
  }
  await student.click()
  await expect(award).toBeEnabled()
  await award.click()
  await sheet.getByLabel(label('Points', 'النقاط'), { exact: true }).fill(label('7', '٧'))
  await sheet.getByLabel(label('Reason', 'السبب')).fill('Participation')
  await capture('points')
  await save.click()
  await expect(action('Retry save', 'إعادة الحفظ')).toBeEnabled()
  await action('Close', 'إغلاق').click()
  await student.click()
  await award.click()
  await expect(sheet.getByLabel(label('Reason', 'السبب'))).toHaveValue('Participation')
  await action('Retry save', 'إعادة الحفظ').click()
  await expect(sheet).toBeHidden()
  expect(points).toHaveLength(2)
  expect(points[0]).toEqual({
    ...credit,
    id: expect.any(String),
    points: 7,
    date,
    reason: 'Participation',
  })
  expect(points[1]).toEqual(points[0])
  await student.click()
  await record.click()
  await sheet.getByLabel(label('From page', 'من الصفحة')).fill(label('12', '١٢'))
  await sheet.getByLabel(label('To page', 'إلى الصفحة')).fill('11')
  await save.click()
  await expect(sheet.getByRole('alert')).toBeVisible()
  expect(pages).toHaveLength(0)
  await action('Back', 'رجوع').click()
  await expect(record).toBeFocused()
  await record.click()
  await sheet.getByLabel(label('From page', 'من الصفحة')).fill(label('12', '١٢'))
  await sheet.getByLabel(label('To page', 'إلى الصفحة')).fill(label('14', '١٤'))
  await capture('pages')
  await save.click()
  await expect(sheet).toBeHidden()
  expect(pages).toEqual([
    { ...credit, id: expect.any(String), fromPage: 12, toPage: 14, memorizedOn: date },
  ])
  const before = page.url()
  const scroll = await page.evaluate(() => window.scrollY)
  await student.click()
  await profile.click()
  await expect(page.locator('.student-detail-profile')).toContainText(name)
  await expect(sheet).toBeHidden()
  await page.goBack()
  await expect(page).toHaveURL(before)
  await expect(search).toHaveValue(name)
  await expect(student).toBeFocused()
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBeCloseTo(scroll, 0)
}
