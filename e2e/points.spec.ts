import { expect, test, type Locator, type Page } from '@playwright/test'
import { verifyOfflinePoints } from './offlinePointsJourney'
import { disconnect, prepareOfflineShell, reconnect } from './offlineCheckpoint'
import { verifyPageEntry, verifySurahEntry } from './pageEntryJourney'
import { courseId, mockSyntheticNotebook } from './syntheticNotebook'

const student = { id: '40000000-0000-4000-8000-000000000010', name: 'أحمد الحموي' }
const other = { id: '40000000-0000-4000-8000-000000000011', name: 'أستاذ آخر' }
const teacher = { id: '40000000-0000-4000-8000-000000000012', name: 'أستاذ المجموعة' }
const courseCredit = '40000000-0000-4000-8000-000000000013'
const secondCourse = {
  id: '40000000-0000-4000-8000-000000000014',
  name: 'Second course',
  open: true,
}
const closedCourse = {
  id: '40000000-0000-4000-8000-000000000015',
  name: 'Closed course',
  open: false,
}
const sheet = {
  studentId: student.id,
  studentName: student.name,
  teacherName: teacher.name,
  date: '2026-11-27',
}

async function pointsFixtures(
  page: Page,
  {
    retryManual = false,
    courses,
  }: { retryManual?: boolean; courses?: (typeof secondCourse)[] } = {},
) {
  await mockSyntheticNotebook(page, { courses })
  await page.route('**/api/points/usage', (route) => route.fulfill({ json: { ok: true } }))
  await page.route('**/api/memorization?*', (route) => route.fulfill({ json: { pages: [] } }))
  const writes: unknown[] = []
  const pages = [12, 11].map((pageNumber) => ({ ...sheet, id: crypto.randomUUID(), pageNumber }))
  await page.route('**/api/points/records?*', (route) => {
    const params = new URL(route.request().url()).searchParams
    if (params.get('course') === secondCourse.id)
      return route.fulfill({ json: { records: [], nextBefore: null } })
    switch (params.get('kind')) {
      case 'pages':
        return route.fulfill({
          json: params.has('before')
            ? { records: [{ ...sheet, id: crypto.randomUUID(), pageNumber: 10 }], nextBefore: null }
            : { records: pages, nextBefore: '20' },
        })
      case 'manual':
        return route.fulfill({
          json: {
            records: [{ ...sheet, id: crypto.randomUUID(), points: 3, reason: 'Earlier bonus' }],
            nextBefore: null,
          },
        })
      default:
        return route.fulfill({
          json: {
            records: [
              { ...sheet, id: crypto.randomUUID(), sabr: 'Earlier assessment', mark: null },
            ],
            nextBefore: null,
          },
        })
    }
  })
  await page.route('**/api/points/options', (route) =>
    route.fulfill({
      json: {
        students: [{ ...student, teacherId: teacher.id }],
        teachers: [other, teacher],
        enrollments: [
          { id: courseCredit, studentId: student.id, courseId, courseName: 'Synthetic course' },
        ],
      },
    }),
  )
  let shouldRetry = retryManual
  await page.route(/\/api\/(memorization\/record|points\/(manual|cst))$/, (route) => {
    const body: unknown = route.request().postDataJSON()
    writes.push(body)
    const status = shouldRetry ? 503 : 200
    shouldRetry = false
    if (status === 200 && route.request().url().endsWith('/memorization/record')) {
      for (const pageNumber of [5, 6])
        pages.unshift({ ...sheet, id: crypto.randomUUID(), pageNumber })
    }
    return route.fulfill({ status, json: { ok: status === 200 } })
  })
  return writes
}

for (const interruption of ['late receipt', 'closed tab', 'connection reset'] as const) {
  const restart = interruption === 'closed tab'
  const reset = interruption === 'connection reset'
  test(
    reset
      ? 'a Points save survives an immediate connection reset while the browser is online'
      : `a stalled Points save survives ${restart ? 'closing the tab and restarting offline' : 'a late receipt without replay'}`,
    { tag: '@offline' },
    async ({ page, context }) => {
      const roster = await mockSyntheticNotebook(page)
      const [learner] = roster.students
      const [credit] = roster.enrollments
      const reason = 'Stalled connection bonus'
      const delivery = Promise.withResolvers<void>()
      const writes: unknown[] = []
      const records = new Map<string, unknown>()
      let dropping = reset
      async function intercept(current: Page) {
        await current.route('**/api/points/records?*', (route) =>
          route.fulfill({ json: { records: [...records.values()], nextBefore: null } }),
        )
        await current.route('**/api/points/manual', async (route) => {
          const entry = route.request().postDataJSON()
          writes.push(entry)
          records.set(entry.id, { ...entry, studentName: learner.name, teacherName: teacher.name })
          if (dropping) return route.abort('connectionreset')
          if (writes.length === 1) await delivery.promise
          if (!current.isClosed()) await route.fulfill({ json: { ok: true } })
        })
      }
      await intercept(page)
      await page.route('**/api/points/options', (route) =>
        route.fulfill({
          json: {
            students: [{ id: learner.studentId, name: learner.name, teacherId: teacher.id }],
            teachers: [teacher],
            enrollments: [{ ...credit, courseName: 'Synthetic course' }],
          },
        }),
      )
      await page.goto(`/?page=app&view=points&pointsView=manual&course=${courseId}`)
      // Take control before starting the POST so disconnect never reloads
      // the page in the middle of the delivery under test.
      if (restart) await prepareOfflineShell(page)
      await page.getByRole('button', { name: 'Add manual points' }).click()
      await page.getByRole('combobox', { name: 'Student' }).click()
      await page.getByRole('option', { name: learner.name, exact: true }).click()
      await page.getByLabel('Points', { exact: true }).fill('7')
      await page.getByLabel('Reason').fill(reason)
      await page.getByLabel('Course credit').selectOption(credit.id)
      const pending = (tab: Page) => tab.getByRole('list', { name: 'Pending point entries' })
      let current = page
      try {
        await page.getByRole('button', { name: 'Save', exact: true }).click()
        await expect(page.getByText('Saved on this device.')).toBeVisible()
        await page.getByRole('button', { name: 'Back to points records' }).click()
        await expect(pending(page)).toContainText(reason)
        await expect(page.getByText(reason, { exact: true })).toHaveCount(1)
        if (reset) {
          expect(await page.evaluate(() => navigator.onLine)).toBe(true)
          const retry = page.getByRole('button', { name: 'Retry sync' })
          await expect(retry).toBeEnabled()
          dropping = false
          await retry.click()
        } else expect(writes).toHaveLength(1)
        if (restart) {
          await disconnect(page, 'signed-in')
          current = await context.newPage()
          const url = page.url()
          await page.close()
          await current.goto(url)
          await expect(pending(current)).toContainText(reason)
          await mockSyntheticNotebook(current, { sharedRoster: roster })
          await intercept(current)
          await reconnect(current)
        }
      } finally {
        delivery.resolve()
      }
      await expect(pending(current)).toHaveCount(0)
      await expect(current.getByText(reason, { exact: true })).toHaveCount(1)
      expect(records.size).toBe(1)
      if (reset) expect(writes.length).toBeGreaterThan(1)
      else expect(writes).toHaveLength(restart ? 2 : 1)
      for (const retry of writes.slice(1)) expect(retry).toEqual(writes[0])
    },
  )
}

for (const ar of [false, true]) {
  test(
    `opens cached Points lists and saves all three kinds offline in ${ar ? 'Arabic' : 'English'}`,
    { tag: '@offline' },
    async ({ page }, info) => verifyOfflinePoints(page, info, ar ? 'ar' : 'en'),
  )

  test(`records whole surahs by number and name in ${ar ? 'Arabic' : 'English'}`, async ({
    page,
  }, testInfo) => {
    await page.setViewportSize({
      width: testInfo.project.name === 'mobile' ? 320 : 1440,
      height: 844,
    })
    await verifySurahEntry(page, testInfo, ar ? 'ar' : 'en')
  })

  test(`previews and saves pages by pointer in ${ar ? 'Arabic' : 'English'}`, async ({
    page,
  }, testInfo) => {
    await page.setViewportSize({
      width: testInfo.project.name === 'mobile' ? 320 : 1440,
      height: 844,
    })
    await verifyPageEntry(page, testInfo, ar ? 'ar' : 'en')
  })

  test(`records pages through the keyboard in ${ar ? 'Arabic' : 'English'}`, async ({
    page,
  }, testInfo) => {
    const writes = await pointsFixtures(page)
    const t = (en: string, arabic: string) => (ar ? arabic : en)
    if (ar) await page.addInitScript(() => localStorage.setItem('halaqa-language-preference', 'ar'))
    await page.setViewportSize({
      width: testInfo.project.name === 'mobile' ? 320 : 1280,
      height: 844,
    })
    await page.goto('/?page=app')
    await page.getByRole('button', { name: t('Points', 'نقاط'), exact: true }).click()
    await expect(page.getByText(student.name, { exact: true })).toBeVisible()
    await expect(page.getByText('11 → 12', { exact: true })).toBeVisible()
    await page.getByRole('button', { name: t('Load more', 'تحميل المزيد') }).click()
    await expect(page.getByText('10 → 12', { exact: true })).toBeVisible()
    const studentField = page.getByRole('combobox', { name: t('Student', 'الطالب') })
    const teacherField = page.getByRole('combobox', { name: t('Teacher', 'المعلم') })
    const courseCreditField = page.getByLabel(t('Course credit', 'احتساب الدورة'))
    const from = page.getByLabel(t('From page or surah', 'من صفحة أو سورة'))
    const to = page.getByLabel(t('To page or surah', 'إلى صفحة أو سورة'))
    const date = page.getByLabel(t('Date', 'التاريخ'), { exact: true })
    const save = page.getByRole('button', { name: t('Save', 'حفظ'), exact: true })

    await expect(studentField).toHaveCount(0)
    await page.getByRole('button', { name: t('Add pages', 'إضافة صفحات'), exact: true }).click()
    await expect(page).toHaveURL(/pointsAction=add/)
    await studentField.fill('احمد الحموي')
    await expect(page.getByRole('option', { name: student.name })).toBeVisible()
    await studentField.press('Tab')
    await expect(teacherField).toBeFocused()
    await expect(teacherField).toHaveValue(teacher.name)
    await expect(courseCreditField).toHaveCount(0)
    await teacherField.press('ArrowUp')
    await teacherField.press('Enter')
    await expect(teacherField).toHaveValue(other.name)
    await expect(from).toBeFocused()
    await from.fill('٥')
    await page.getByRole('heading', { name: t('Add pages', 'إضافة صفحات') }).click()
    await expect(from).toHaveValue('٥')
    await from.press('Tab')
    await expect(to).toBeFocused()
    await expect(to).toHaveValue('5')
    await expect.poll(() => to.evaluate((input) => Reflect.get(input, 'selectionEnd'))).toBe(1)
    await expect.poll(() => to.evaluate((input) => Reflect.get(input, 'selectionStart'))).toBe(0)
    await to.press('6')
    await to.press('Enter')
    await expect(date).toBeFocused()
    await date.fill('2026-11-29')
    await date.press('Tab')
    await expect(save).toBeFocused()
    expect(writes).toHaveLength(0)
    const recording = page.waitForRequest('**/api/memorization/record')
    const counters = page.waitForRequest('**/api/points/usage')
    await save.press('Enter')
    await expect(page.getByText(t('Saved.', 'تم الحفظ.'))).toBeVisible()
    const account = (await recording).headers()['x-user-id']
    expect(account).toBeTruthy()
    const usage = await counters
    expect(usage.headers()['x-user-id']).toBe(account)
    expect(usage.postDataJSON()).toMatchObject({ saved: 1 })
    expect(writes).toEqual([
      expect.objectContaining({
        studentId: student.id,
        teacherId: other.id,
        fromPage: 5,
        toPage: 6,
        memorizedOn: '2026-11-29',
        enrollmentId: courseCredit,
      }),
    ])
    await expect(studentField).toBeFocused()

    await studentField.fill('احمد الحموي')
    await studentField.press('Enter')
    await teacherField.press('Tab')
    await from.fill('سورة الكهف')
    await from.press('Enter')
    await expect(to).toHaveValue('304')
    await from.fill('٢٩٣')
    await expect(to).toHaveValue('293')
    await to.fill('304')
    await from.fill('294')
    await expect(to).toHaveValue('304')
    await from.fill('سورة الكهف')
    await expect(to).toHaveValue('304')
    await save.click()
    await expect.poll(() => writes.length).toBe(2)
    expect(writes[1]).toEqual(
      expect.objectContaining({ teacherId: teacher.id, fromPage: 293, toPage: 304 }),
    )
    await expect(page.locator('input[type=number]')).toHaveCount(0)
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  })

  test(`selects and switches Points courses in ${ar ? 'Arabic' : 'English'}`, async ({
    page,
  }, testInfo) => {
    const writes = await pointsFixtures(page, {
      courses: [closedCourse, { id: courseId, name: 'Synthetic course', open: true }, secondCourse],
    })
    const t = (en: string, arabic: string) => (ar ? arabic : en)
    if (ar) await page.addInitScript(() => localStorage.setItem('halaqa-language-preference', 'ar'))
    await page.setViewportSize({
      width: testInfo.project.name === 'mobile' ? 320 : 1280,
      height: 844,
    })
    await page.goto('/?page=app&view=points&course=none')
    const switcher = page
      .getByText('Synthetic course', { exact: true })
      .and(page.locator('.workspace-course-switcher summary span'))
    await expect(switcher).toBeVisible()
    await expect(page).toHaveURL(new RegExp(`course=${courseId}`))
    await expect(page.getByText('11 → 12', { exact: true })).toBeVisible()
    const older = page.waitForRequest((request) => {
      const { pathname, searchParams } = new URL(request.url())
      return pathname === '/api/points/records' && searchParams.get('before') === '20'
    })
    await page.getByRole('button', { name: t('Load more', 'تحميل المزيد') }).click()
    expect(new URL((await older).url()).searchParams.get('course')).toBe(courseId)

    const changeCourse = page.getByLabel(t('Change course', 'تغيير الدورة'), { exact: true })
    await changeCourse.click()
    await expect(page.getByRole('button', { name: closedCourse.name })).toHaveCount(0)
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
    await page.getByRole('button', { name: secondCourse.name, exact: true }).click()
    await expect(page.getByText(t('No records yet.', 'لا توجد سجلات بعد.'))).toBeVisible()
    await page.getByRole('tab', { name: t('Manual points', 'نقاط يدوية') }).click()
    await expect(page.getByText(t('No records yet.', 'لا توجد سجلات بعد.'))).toBeVisible()
    await page.reload()
    await expect(page).toHaveURL(new RegExp(`course=${secondCourse.id}`))
    await changeCourse.click()
    await page.getByRole('button', { name: t('All points', 'كل النقاط') }).click()
    await expect(page.getByText('Earlier bonus')).toBeVisible()
    await page.reload()
    await expect(page).toHaveURL(/course=all/)
    await expect(page.getByText('Earlier bonus')).toBeVisible()

    await page.getByRole('tab', { name: t('Pages', 'الصفحات'), exact: true }).click()
    await page.getByRole('button', { name: t('Add pages', 'إضافة صفحات'), exact: true }).click()
    const studentField = page.getByRole('combobox', { name: t('Student', 'الطالب') })
    const from = page.getByLabel(t('From page or surah', 'من صفحة أو سورة'))
    const save = page.getByRole('button', { name: t('Save', 'حفظ'), exact: true })
    for (const [name, selectedCourse, pageNumber] of [
      ['Synthetic course', courseId, 5],
      [t('All points', 'كل النقاط'), 'all', 6],
    ] as const) {
      await studentField.click()
      await page.getByRole('option', { name: student.name, exact: true }).click()
      await from.fill(String(pageNumber))
      await changeCourse.click()
      await page.getByRole('button', { name, exact: true }).click()
      await expect(page).toHaveURL(new RegExp(`course=${selectedCourse}(?:&|$)`))
      await expect(page).toHaveURL(/pointsAction=add/)
      await save.click()
      await expect(studentField).toBeFocused()
    }
    expect(writes).toEqual([
      expect.objectContaining({ studentId: student.id, fromPage: 5, enrollmentId: courseCredit }),
      expect.objectContaining({ studentId: student.id, fromPage: 6, enrollmentId: null }),
    ])
  })
}

test('prefills the signed-in teacher and allows another instructor when history fails', async ({
  page,
}) => {
  const { teacher: signedIn } = await mockSyntheticNotebook(page, { role: 'teacher' })
  await page.route('**/api/points/options', (route) =>
    route.fulfill({
      json: {
        students: [{ ...student, teacherId: other.id }],
        teachers: [other, signedIn],
      },
    }),
  )
  await page.route('**/api/memorization?*', (route) => route.fulfill({ status: 503 }))
  const writes: unknown[] = []
  await page.route('**/api/memorization/record', (route) => {
    writes.push(route.request().postDataJSON())
    return route.fulfill({ json: { ok: true } })
  })
  await page.goto('/?page=app&view=points&pointsAction=add&studentScope=all')
  const instructor = page.getByRole('combobox', { name: 'Teacher' })
  const learner = page.getByRole('combobox', { name: 'Student', exact: true })
  await expect(instructor).toHaveValue(signedIn.name)
  await learner.click()
  await page.getByRole('option', { name: student.name }).click()
  await expect(instructor).toHaveValue(signedIn.name)
  await page.setViewportSize({ width: 390, height: 844 })
  await instructor.click()
  await instructor.evaluate((field) => {
    const viewport = window.visualViewport!
    Object.defineProperty(viewport, 'height', { value: field.getBoundingClientRect().bottom + 30 })
    viewport.dispatchEvent(new Event('resize'))
  })
  const list = page.getByRole('listbox')
  await expect(list).toBeVisible()
  expect((await list.boundingBox())!.y).toBeLessThan((await instructor.boundingBox())!.y)
  await page.getByRole('option', { name: other.name }).click()
  await page.getByLabel('From page or surah').fill('42')
  await page.getByRole('button', { name: 'Save', exact: true }).click()
  await expect(learner).toBeFocused()
  await expect(instructor).toHaveValue(signedIn.name)
  expect(writes).toEqual([
    expect.objectContaining({ teacherId: other.id, fromPage: 42, toPage: 42 }),
  ])
})

test('keeps Points usable when all courses are closed', async ({ page }) => {
  await pointsFixtures(page, { courses: [closedCourse] })
  await page.goto('/?page=app&view=points')
  await expect(page.getByLabel('Change course')).toHaveText('All points')
  await expect(page.getByText('11 → 12', { exact: true })).toBeVisible()
})

test('records manual points with exact retry and an Awqaf assessment with a blank mark', async ({
  page,
}) => {
  const writes = await pointsFixtures(page, { retryManual: true })
  await page.goto('/?page=app&view=points&pointsView=manual&pointsAction=add')
  const studentField = page.getByRole('combobox', { name: 'Student' })
  const teacherField = page.getByRole('combobox', { name: 'Teacher' })
  const save = page.getByRole('button', { name: 'Save', exact: true })
  const shownToasts = page.locator('[data-workspace-toast]:visible')
  await save.click({ clickCount: 2 })
  await expect(shownToasts).toHaveCount(1)
  await expect(shownToasts.first()).toHaveAttribute('data-kind', 'warning')
  await studentField.fill('احمد')
  await studentField.press('Enter')
  await teacherField.press('Tab')
  await page.getByLabel('Points', { exact: true }).fill('٧')
  await page.getByLabel('Reason').fill('Helped a classmate')
  await page.getByLabel('Course credit').selectOption(courseCredit)
  await save.click()
  await expect(page.locator('[data-workspace-toast][data-kind="error"]:visible')).toContainText(
    'Retry the same request',
  )
  await page.getByRole('button', { name: 'Retry save', exact: true }).click()
  await expect(page.getByText('Saved.')).toBeVisible()
  expect(writes[0]).toEqual(
    expect.objectContaining({
      points: 7,
      teacherId: teacher.id,
      reason: 'Helped a classmate',
      enrollmentId: courseCredit,
    }),
  )
  expect(writes[1]).toEqual(writes[0])

  await page.getByRole('button', { name: 'Back to points records' }).click()
  await expect(page.getByText('Earlier bonus')).toBeVisible()
  await page.route(
    `**/api/points/records?kind=cst&course=${courseId}`,
    (route) => route.fulfill({ status: 503 }),
    { times: 1 },
  )
  await page.getByRole('tab', { name: 'Awqaf assessment' }).click()
  await expect(shownToasts.filter({ hasText: 'Could not load records.' })).toBeVisible()
  expect(await shownToasts.count()).toBeLessThanOrEqual(3)
  await page.getByRole('button', { name: 'Retry', exact: true }).click()
  await expect(page.getByText('Earlier assessment')).toBeVisible()
  await page.getByRole('button', { name: 'Add CST' }).click()
  await studentField.fill('احمد')
  await studentField.press('Tab')
  await expect(page.getByLabel('Assessment', { exact: true })).toBeFocused()
  await page.getByLabel('Assessment', { exact: true }).fill('Revision assessment')
  await page.getByLabel('Course credit').selectOption(courseCredit)
  await page.getByRole('button', { name: 'Save', exact: true }).click()
  await expect.poll(() => writes.length).toBe(3)
  expect(writes[2]).toEqual(
    expect.objectContaining({
      studentId: student.id,
      sabr: 'Revision assessment',
      mark: '',
      enrollmentId: courseCredit,
    }),
  )
})

test('lists saved pages with pagination and back refreshes the records after saving', async ({
  page,
}) => {
  await pointsFixtures(page)
  await page.goto('/?page=app&view=points')
  await expect(page.getByText('11 → 12', { exact: true })).toBeVisible()
  await expect(page.getByText('10', { exact: true })).toHaveCount(0)
  await page.getByRole('button', { name: 'Load more' }).click()
  await expect(page.getByText('10 → 12', { exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Load more' })).toHaveCount(0)

  await page.getByRole('button', { name: 'Add pages' }).click()
  const studentField = page.getByRole('combobox', { name: 'Student' })
  await studentField.fill('احمد')
  await studentField.press('Enter')
  await page.getByRole('combobox', { name: 'Teacher' }).press('Tab')
  const from = page.getByLabel('From page or surah')
  await from.fill('5')
  await from.press('Enter')
  await page.getByLabel('To page or surah').fill('6')
  await page.getByRole('button', { name: 'Save', exact: true }).click()
  await expect(page.getByText('Saved.')).toBeVisible()
  await page.getByRole('button', { name: 'Back to points records' }).click()
  await expect(page).not.toHaveURL(/pointsAction=add/)
  await expect(page.getByText('5 → 6', { exact: true })).toBeVisible()
  await page.reload()
  await expect(page.getByText('5 → 6', { exact: true })).toBeVisible()
})

for (const ar of [false, true]) {
  test(`workspace sections keep labels separate in ${ar ? 'Arabic' : 'English'}`, async ({
    page,
  }, testInfo) => {
    await pointsFixtures(page, { courses: [{ id: courseId, name: 'رجال الفجر', open: true }] })
    if (ar) await page.addInitScript(() => localStorage.setItem('halaqa-language-preference', 'ar'))
    await page.setViewportSize({
      width: testInfo.project.name === 'mobile' ? 320 : 1280,
      height: 844,
    })
    const style = async (trigger: Locator) => {
      await expect(trigger).toBeVisible()
      return trigger.evaluate((element) => {
        const {
          borderBlockEndColor,
          borderBlockEndWidth,
          fontSize,
          fontWeight,
          minHeight,
          paddingInline,
        } = getComputedStyle(element)
        return {
          borderBlockEndColor,
          borderBlockEndWidth,
          fontSize,
          fontWeight,
          minHeight,
          paddingInline,
        }
      })
    }
    const checkSpacing = async (items: Locator, count: number) => {
      await expect(items).toHaveCount(count)
      await items.first().scrollIntoViewIfNeeded()
      const bounds = await items.evaluateAll((elements) =>
        elements.map((element) => {
          const { left, right, top, width, height } = element.getBoundingClientRect()
          const label = document.createRange()
          label.selectNodeContents(element)
          const text = label.getBoundingClientRect()
          return { left, right, top, width, height, textLeft: text.left, textRight: text.right }
        }),
      )
      const viewportWidth = await page.evaluate(() => document.documentElement.clientWidth)
      expect(new Set(bounds.map(({ top }) => top)).size).toBe(1)
      for (const [index, item] of bounds.entries()) {
        expect(item.left).toBeGreaterThanOrEqual(0)
        expect(item.right).toBeLessThanOrEqual(viewportWidth)
        expect(Math.min(item.width, item.height)).toBeGreaterThanOrEqual(44)
        const next = bounds[index + 1]
        if (next && next.top === item.top) {
          const gap = ar ? item.textLeft - next.textRight : next.textLeft - item.textRight
          expect(gap).toBeGreaterThanOrEqual(12)
        }
      }
    }

    await page.goto('/?page=app&view=points')
    const points = page.getByRole('tablist', { name: ar ? 'نماذج النقاط' : 'Points forms' })
    await expect(points).toHaveAttribute('data-variant', 'line')
    const line = await style(points.getByRole('tab', { selected: true }))
    expect(line.borderBlockEndWidth).toBe('3px')
    expect(line.minHeight).toBe('44px')
    await checkSpacing(points.getByRole('tab'), 4)

    await page.getByRole('button', { name: ar ? 'الحضور' : 'Attendance', exact: true }).click()
    const attendance = page.getByRole('navigation', {
      name: ar ? 'صفحات الحضور' : 'Attendance pages',
    })
    expect(
      await style(attendance.getByRole('button', { name: ar ? 'الجلسة' : 'Session' })),
    ).toEqual({ ...line, borderBlockEndColor: 'rgb(242, 199, 112)' })
    await checkSpacing(attendance.getByRole('button').or(attendance.getByRole('link')), 3)

    await page.getByRole('button', { name: ar ? 'الإعدادات' : 'Settings', exact: true }).click()
    await page.getByRole('link', { name: ar ? 'الطلاب' : 'Students', exact: true }).click()
    await expect(
      page.getByRole('navigation', { name: ar ? 'أقسام الإعدادات' : 'Settings sections' }),
    ).toHaveCount(0)
    await expect(
      page.getByRole('button', { name: ar ? 'العودة إلى الإعدادات' : 'Back to settings' }),
    ).toBeVisible()

    await page.getByRole('button', { name: ar ? 'الطلاب' : 'Students', exact: true }).click()
    const roster = page.getByRole('navigation', { name: ar ? 'عرض الطلاب' : 'Student view' })
    await checkSpacing(roster.getByRole('link'), 2)

    await page.goto(`/?page=app&view=courses&course=${courseId}&courseView=students`)
    const course = page.getByRole('navigation', { name: ar ? 'أقسام الدورة' : 'Course sections' })
    await expect(course.locator('[aria-current="page"]')).toHaveCSS('border-block-end-width', '3px')
    await checkSpacing(course.getByRole('link'), 6)
  })
}
