import { expect, type Locator, type Page, type TestInfo } from '@playwright/test'
import { mockSyntheticNotebook } from './syntheticNotebook'

async function openPageEntry(
  page: Page,
  testInfo: TestInfo,
  language: 'en' | 'ar',
  switchPending = false,
) {
  const ar = language === 'ar'
  const touch = testInfo.project.use.hasTouch
  const activate = (item: Locator) => (touch ? item.tap() : item.click())
  const {
    students,
    enrollments,
    teacher: account,
  } = await mockSyntheticNotebook(page, {
    names: ar ? ['أحمد الحموي', 'عمر الدمشقي'] : ['Ahmad Hamwi', 'Omar Dimashqi'],
  })
  const teacher = { id: crypto.randomUUID(), name: account.name }
  const teacherLabel = `${teacher.name} (${ar ? 'معلم' : 'Teacher'})`
  const administratorLabel = `${account.name} (${ar ? 'مسؤول' : 'Administrator'})`
  await page.route('**/api/points/options', (route) =>
    route.fulfill({
      json: {
        students: students.map(({ studentId, name }, index) => ({
          id: studentId,
          name,
          teacherId: index === 0 ? teacher.id : null,
        })),
        teachers: [teacher],
        enrollments: enrollments.map((entry) => ({
          ...entry,
          courseName: ar ? 'دورة الشتاء' : 'Winter course',
        })),
      },
    }),
  )
  const writes: unknown[] = []
  let directionPrompt: { juz: number; anchor: string } | null = {
    juz: 5,
    anchor: crypto.randomUUID(),
  }
  await page.route('**/api/memorization/direction', (route) => {
    expect(route.request().postDataJSON()).toMatchObject({
      studentId: students[0].studentId,
      anchor: directionPrompt?.anchor,
      direction: 'ascending',
    })
    directionPrompt = null
    return route.fulfill({ json: { ok: true } })
  })
  await page.route('**/api/memorization?*', (route) => {
    const id = new URL(route.request().url()).searchParams.get('studentId')
    return route.fulfill({
      json: {
        suggestedPage: id === students[0].studentId ? 2 : 604,
        directionPrompt: switchPending && id === students[0].studentId ? directionPrompt : null,
        pages:
          id === students[0].studentId
            ? [
                { page: 1, memorizedOn: '2026-11-29' },
                { page: 450, memorizedOn: '2026-11-25' },
              ]
            : [],
      },
    })
  })
  await page.route('**/api/memorization/record', (route) => {
    directionPrompt = { juz: 5, anchor: crypto.randomUUID() }
    writes.push(route.request().postDataJSON())
    return route.fulfill({ json: { ok: true } })
  })
  await page.addInitScript(
    (lang) => localStorage.setItem('halaqa-language-preference', lang),
    language,
  )
  await page.goto('/?page=app&view=points&pointsAction=add')
  const student = page.getByRole('combobox', { name: ar ? 'الطالب' : 'Student' })
  const instructor = page.getByRole('combobox', { name: ar ? 'المعلم' : 'Teacher' })
  const from = page.getByLabel(ar ? 'من صفحة أو سورة' : 'From page or surah')
  const to = page.getByLabel(ar ? 'إلى صفحة أو سورة' : 'To page or surah')
  const save = page.getByRole('button', { name: ar ? 'حفظ' : 'Save', exact: true })
  const summary = page.locator('#points-range-summary')
  async function chooseInstructor(label: string) {
    await activate(instructor)
    await expect(page.getByRole('option', { name: teacherLabel, exact: true })).toBeVisible()
    await expect(page.getByRole('option', { name: administratorLabel, exact: true })).toBeVisible()
    await activate(page.getByRole('option', { name: label, exact: true }))
    await expect(page.locator('#points-teacher')).toHaveValue(label)
  }
  async function capture(state: string) {
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
    if (state === 'range' || state === 'surah-selected') {
      await expect(save).toBeInViewport({ ratio: 0.99 })
      expect(
        await save.evaluate((button) => {
          const { left, top, width, height } = button.getBoundingClientRect()
          return button.contains(document.elementFromPoint(left + width / 2, top + height / 2))
        }),
      ).toBe(true)
    }
    await testInfo.attach(`add-pages-${language}-${state}`, {
      body: await page.screenshot({ scale: 'css', animations: 'disabled' }),
      contentType: 'image/png',
    })
  }
  await expect(student).toBeEnabled()
  await expect(summary).toHaveAttribute('data-state', 'empty')
  await page.evaluate(() => document.fonts.ready)
  return {
    activate,
    capture,
    students,
    enrollments,
    teacher,
    teacherLabel,
    administratorLabel,
    chooseInstructor,
    writes,
    student,
    instructor,
    from,
    to,
    save,
    summary,
  }
}

export async function verifyPageEntry(page: Page, testInfo: TestInfo, language: 'en' | 'ar') {
  const {
    activate,
    capture,
    students,
    enrollments,
    teacher,
    teacherLabel,
    administratorLabel,
    chooseInstructor,
    writes,
    student,
    instructor,
    from,
    to,
    save,
    summary,
  } = await openPageEntry(page, testInfo, language, true)
  await capture('empty')
  await activate(student)
  const option = page.getByRole('option', { name: students[0].name })
  await expect(option).toBeVisible()
  expect((await option.boundingBox())?.height).toBeGreaterThanOrEqual(44)
  await activate(option)
  await expect(from).toBeFocused()
  await expect(instructor).toHaveValue(teacherLabel)
  await chooseInstructor(teacherLabel)
  await expect(page.getByLabel(language === 'ar' ? 'احتساب الدورة' : 'Course credit')).toHaveCount(
    0,
  )
  const suggestion = summary.getByRole('button', { name: /2/ })
  await expect(summary.getByRole('button', { name: /6$/ })).toBeVisible()
  await expect(from).toHaveValue('')
  await capture('next-page')
  const up = summary.getByRole('button', { name: /6$/ })
  await activate(up)
  await expect(up).toHaveCount(0)
  await expect(suggestion).toBeVisible()
  await activate(suggestion)
  await expect(from).toHaveValue('2')
  expect(writes).toHaveLength(0)
  await from.fill('سورة الكهف')
  await expect(to).toHaveValue('')
  await expect(summary).toHaveAttribute('data-state', 'valid')
  await expect(summary).toContainText('293')
  await expect(summary).toContainText('304')
  await expect(summary).toContainText('12')
  const start = await from.boundingBox()
  const end = await to.boundingBox()
  expect(start?.y).toBe(end?.y)
  expect((start?.x ?? 0) > (end?.x ?? 0)).toBe(language === 'ar')
  await save.scrollIntoViewIfNeeded()
  for (const control of [from, to, save]) {
    const box = await control.boundingBox()
    expect(box?.width).toBeGreaterThanOrEqual(44)
    expect(box?.height).toBeGreaterThanOrEqual(44)
  }
  await capture('range')
  await to.fill('٢٩٢')
  await expect(summary).toHaveAttribute('data-state', 'invalid')
  await activate(save)
  await expect(page.locator('[data-workspace-toast][data-kind="warning"]:visible')).toBeVisible()
  expect(writes).toHaveLength(0)
  await to.clear()
  await expect(summary).toHaveAttribute('data-state', 'valid')
  await activate(save)
  const dialog = page.getByRole('dialog', { name: students[0].name, exact: true })
  await expect(dialog).toBeVisible()
  await expect(page.locator('[data-workspace-toast]:visible')).toHaveCount(0, { timeout: 15000 })
  await capture('saved-direction')
  await activate(dialog.getByRole('button', { name: /6$/ }))
  await expect(dialog).toHaveCount(0)
  await activate(student)
  expect(writes).toEqual([
    expect.objectContaining({
      studentId: students[0].studentId,
      teacherId: teacher.id,
      enrollmentId: enrollments[0].id,
      fromPage: 293,
      toPage: 304,
    }),
  ])
  await expect(from).toHaveValue('')
  await expect(summary).toHaveAttribute('data-state', 'empty')
  await activate(page.getByRole('option', { name: students[1].name }))
  await expect(from).toBeFocused()
  await expect(instructor).toHaveValue(administratorLabel)
  await expect(suggestion).toHaveCount(0)
  await from.fill('٦٠٥')
  await expect(summary).toHaveAttribute('data-state', 'invalid')
  await from.fill('٦٠٤')
  await expect(summary).toHaveAttribute('data-state', 'valid')
  await activate(save)
  await expect(student).toBeFocused()
  expect(writes).toHaveLength(2)
  expect(writes[1]).toMatchObject({
    studentId: students[1].studentId,
    enrollmentId: enrollments[1].id,
    fromPage: 604,
    toPage: 604,
  })
  expect(writes[1]).not.toHaveProperty('teacherId')
}

export async function verifySurahEntry(page: Page, testInfo: TestInfo, language: 'en' | 'ar') {
  const ar = language === 'ar'
  const {
    activate,
    capture,
    students,
    enrollments,
    teacher,
    teacherLabel,
    administratorLabel,
    chooseInstructor,
    writes,
    student,
    instructor,
    from,
    save,
    summary,
  } = await openPageEntry(page, testInfo, language)
  const pages = page.getByRole('radio', { name: ar ? 'صفحات' : 'Pages', exact: true })
  const surah = page.getByRole('radio', { name: ar ? 'سورة' : 'Surah', exact: true })
  const picker = page.getByRole('combobox', { name: ar ? 'السورة' : 'Surah', exact: true })
  await expect(pages).toBeChecked()
  await activate(student)
  const studentOption = page.getByRole('option', { name: students[0].name })
  await activate(studentOption)
  await from.fill('5')
  await activate(surah)
  await expect(picker).toBeFocused()
  await expect(from).toHaveCount(0)
  await expect(page.getByLabel(ar ? 'احتساب الدورة' : 'Course credit')).toHaveCount(0)
  await expect(summary).toHaveAttribute('data-state', 'empty')
  const first = page.getByRole('option', { name: /الفاتحة/ })
  await expect(first).toBeInViewport({ ratio: 0.99 })
  expect((await first.boundingBox())?.height).toBeGreaterThanOrEqual(44)
  await capture('surahs')
  await picker.press('Escape')
  await expect(instructor).toHaveValue(teacherLabel)
  await activate(summary.getByRole('button', { name: /البقرة/ }))
  await expect(picker).toHaveValue(/البقرة/)
  await expect(summary).toContainText('48')
  await picker.fill('١٨')
  await activate(page.getByRole('option', { name: /الكهف/ }))
  await expect(summary).toContainText('293')
  await expect(summary).toContainText('304')
  await expect(summary).toContainText('12')
  await activate(pages)
  await expect(from).toHaveValue('5')
  await activate(surah)
  await expect(picker).toHaveValue(/الكهف/)
  await picker.fill('سورة البقرة')
  await expect(summary).toHaveAttribute('data-state', 'empty')
  await expect(page.getByRole('option', { name: /البقرة/ })).toBeVisible()
  await picker.press('Enter')
  await expect(summary).toContainText('49')
  await expect(summary).toContainText('48')
  await save.scrollIntoViewIfNeeded()
  await capture('surah-selected')
  expect(writes).toHaveLength(0)
  await activate(save)
  await expect(student).toBeFocused()
  expect(writes).toEqual([
    expect.objectContaining({
      studentId: students[0].studentId,
      teacherId: teacher.id,
      enrollmentId: enrollments[0].id,
      fromPage: 2,
      toPage: 49,
    }),
  ])
  await expect(surah).toBeChecked()
  await expect(picker).toHaveValue('')
  await activate(studentOption)
  await expect(picker).toBeFocused()
  await picker.press('Escape')
  await chooseInstructor(administratorLabel)
  await expect(picker).toBeFocused()
  await picker.fill('114')
  await activate(page.getByRole('option', { name: /الناس/ }))
  await expect(summary).toContainText('604')
  await activate(save)
  await expect(student).toBeFocused()
  expect(writes).toHaveLength(2)
  expect(writes[1]).toMatchObject({ surah: 114, fromPage: 604, toPage: 604 })
  await activate(studentOption)
  await picker.fill('114')
  await activate(page.getByRole('option', { name: /الناس/ }))
  await page.getByLabel(ar ? 'من آية' : 'From verse').fill('٢')
  const endVerse = page.getByLabel(ar ? 'إلى آية' : 'To verse')
  await endVerse.fill('7')
  await activate(save)
  expect(writes).toHaveLength(2)
  await endVerse.fill('٦')
  await activate(save)
  await expect(student).toBeFocused()
  expect(writes[2]).toMatchObject({ verses: { surah: 114, from: 2, to: 6 } })
  expect(writes[1]).not.toHaveProperty('teacherId')
}
