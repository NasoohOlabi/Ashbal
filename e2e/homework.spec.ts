import { dirname, join } from 'node:path'
import { expect, test } from '@playwright/test'
import { attendanceToday } from '../src/queryState'
import { createSyntheticNotebook, mockSyntheticNotebook, courseId } from './syntheticNotebook'
import { shiftDay } from '../src/homework/api'

test.use({ trace: 'off' })
const assignment = '10000000-0000-4000-8000-000000000008'
const label = { ar: 'متابعة اليوم', en: 'Daily check-in' }
const date = attendanceToday()
const student = {
  studentId: '10000000-0000-4000-8000-000000000009',
  name: 'Synthetic Student',
  group: '',
  groupName: 'Synthetic Group',
}
const form = {
  label,
  cap: 10,
  sections: [
    {
      id: 'prayers',
      label: { ar: 'الصلوات الخمس', en: 'Five prayers' },
      items: [
        ['fajr', 'الفجر', 'Fajr'],
        ['dhuhr', 'الظهر', 'Dhuhr'],
        ['asr', 'العصر', 'Asr'],
        ['maghrib', 'المغرب', 'Maghrib'],
        ['isha', 'العشاء', 'Isha'],
      ].map(([id, ar, en]) => ({
        id,
        label: { ar, en },
        guidance: {
          ar: 'اختر قضاء إذا صُلّيت بعد خروج الوقت.',
          en: 'Choose Late for a prayer after its time.',
        },
        type: 'choice',
        options: [
          { id: 'mosque', label: { ar: 'في المسجد', en: 'At the mosque' }, marks: 3 },
          { id: 'alone', label: { ar: 'منفردًا', en: 'Alone' }, marks: 1 },
          { id: 'group', label: { ar: 'جماعة', en: 'In a group' }, marks: 2 },
          { id: 'qada', label: { ar: 'قضاء', en: 'Late' }, marks: 0 },
        ],
      })),
    },
    {
      id: 'activities',
      label: { ar: 'الأعمال', en: 'Activities' },
      items: [
        {
          id: 'kindness',
          type: 'rating',
          label: { ar: 'بر الوالدين', en: 'Kindness to parents' },
          min: 1,
          max: 10,
          step: 1,
          maxMarks: 1,
          lowLabel: { ar: 'يحتاج إلى تحسين', en: 'Needs work' },
          highLabel: { ar: 'ممتاز', en: 'Excellent' },
          feedback: 'star',
        },
        {
          id: 'reading',
          type: 'count',
          label: { ar: 'كم صفحة؟', en: 'How many pages?' },
          max: 604,
          target: 20,
          maxMarks: 4,
          unit: { ar: 'صفحة', en: 'pages' },
        },
      ],
    },
  ],
}

for (const language of ['en', 'ar'] as const) {
  test(
    `@landscape student saves and corrects homework in ${language}`,
    { tag: '@offline' },
    async ({ page }, testInfo) => {
      const ar = language === 'ar'
      if (testInfo.project.name === 'mobile')
        await page.setViewportSize({ width: 320, height: 780 })
      await page.addInitScript((value) => {
        localStorage.setItem('halaqa-language-preference', value)
        localStorage.setItem('halaqa-theme', value === 'ar' ? 'dark' : 'light')
      }, language)
      if (ar) await page.emulateMedia({ reducedMotion: 'reduce' })
      const { userId, session } = createSyntheticNotebook()
      const defaultCourse = '10000000-0000-4000-8000-000000000075'
      const attendanceOnly = '10000000-0000-4000-8000-000000000077'
      let answers: Record<string, string | number> = {}
      let note = ''
      let grade: number | null = null
      let latest: string | null = null
      const inactiveCourse = '10000000-0000-4000-8000-000000000076'
      await page.addInitScript(
        ({ userId, inactiveCourse }) => {
          localStorage.setItem(`halaqa-course:${userId}`, JSON.stringify(inactiveCourse))
        },
        { userId, inactiveCourse },
      )
      let availability: 'error' | 'empty' | 'due' = 'error'
      let submissions = 0
      let interruptedRequest: string | undefined
      let draft:
        | {
            revision: string
            version: number
            answers: Record<string, string | number>
            familyNote: string
          }
        | undefined
      const current = () => ({
        draft,
        date,
        version: 1,
        revision: latest,
        form,
        answers,
        familyNote: note,
        editable: true,
        grade,
        earned: (grade ?? 0) / 5,
        available: grade === null ? 0 : 20,
        points: grade === null ? 0 : Math.round(grade / 10),
      })
      await page.route('**/api/**', (route) => {
        const request = route.request()
        switch (new URL(request.url()).pathname) {
          case '/api/auth/get-session':
            return route.fulfill({ json: session })
          case '/api/me':
            return route.fulfill({
              json: {
                account: {
                  role: 'student',
                  id: student.studentId,
                  name: student.name,
                  canRead: true,
                  canWrite: false,
                  expiresAt: null,
                },
              },
            })
          case '/api/device-accounts':
            return route.fulfill({ json: { accounts: [] } })
          case '/api/points/records':
            return route.fulfill({
              json: {
                records: [],
                nextBefore: null,
                summary: { pages: 1, assessments: 0, manual: 0, suggestedPage: 43 },
              },
            })
          case '/api/student/attendance':
            return route.fulfill({
              json: {
                courses: [
                  {
                    id: defaultCourse,
                    name: 'Other course',
                    open: true,
                    globalDefault: true,
                    enrolled: true,
                  },
                  { id: inactiveCourse, name: 'Past course', open: true, enrolled: false },
                  {
                    id: attendanceOnly,
                    name: 'Attendance only',
                    open: true,
                    enrolled: true,
                    pointsEnabled: false,
                  },
                  { id: courseId, name: 'Synthetic course', open: true, enrolled: true },
                ],
                student,
                attendance: [],
              },
            })
          case '/api/homework/mine':
            if (availability === 'error') return route.fulfill({ status: 503 })
            return route.fulfill({
              json: {
                today: date,
                from: shiftDay(date, -6),
                through: date,
                student: student.name,
                assignments:
                  availability === 'empty'
                    ? []
                    : [
                        {
                          id: assignment,
                          courseId,
                          courseName: 'Synthetic course',
                          pointsEnabled: true,
                          standings: true,
                          label,
                          due: true,
                          calendar: {
                            days: Array.from({ length: 7 }, (_, i) => ({
                              date: shiftDay(date, i - 6),
                              scheduled: i === 6,
                              saved: i === 6 && grade !== null,
                              grade: i === 6 ? grade : null,
                            })),
                            points: current().points,
                            grade,
                            scheduled: 1,
                            reported: grade === null ? 0 : 1,
                          },
                        },
                      ],
              },
            })
          case '/api/homework/day':
            return route.fulfill({ json: current() })
          case '/api/homework/standings':
            return route.fulfill({
              json: {
                rows: [
                  { name: 'Synthetic Leader A', isSelf: false, score: 20, rank: 1 },
                  { name: 'Synthetic Leader B', isSelf: false, score: 18, rank: 2 },
                  { name: 'Synthetic Leader C', isSelf: false, score: 16, rank: 3 },
                  { name: 'Synthetic Student', isSelf: true, score: 16, rank: 3 },
                  { name: 'Synthetic Classmate', isSelf: false, score: 0, rank: null },
                ],
              },
            })
          case '/api/homework/draft': {
            const change = request.postDataJSON()
            expect(change.draftRevision).toBe(draft?.revision)
            draft = {
              revision: change.requestId,
              version: change.version,
              familyNote: change.familyNote ?? '',
              answers: Object.fromEntries(
                change.answers.map((item: { key: string; answer: string | number }) => [
                  item.key,
                  item.answer,
                ]),
              ),
            }
            return route.fulfill({ json: current() })
          }
          case '/api/homework/submit': {
            const change = request.postDataJSON()
            if (!submissions && !interruptedRequest) {
              interruptedRequest = change.requestId
              return route.abort('internetdisconnected')
            }
            if (!submissions) expect(change.requestId).toBe(interruptedRequest)
            expect(request.headers()['x-user-id']).toBe(userId)
            expect(change.expectedRevision).toBe(latest)
            expect(change.draftRevision).toBe(draft?.revision)
            draft = undefined
            for (const answer of change.answers)
              answers = { ...answers, [answer.key]: answer.answer }
            if (change.familyNote !== undefined) note = change.familyNote
            const prayerMarks = Object.values(answers).reduce<number>(
              (sum, value) =>
                sum + (value === 'mosque' ? 3 : value === 'group' ? 2 : value === 'alone' ? 1 : 0),
              0,
            )
            grade =
              5 *
              (prayerMarks +
                Number(answers.kindness) / 10 +
                Math.min(Number(answers.reading), 20) / 5)
            latest = `10000000-0000-4000-8000-${String(++submissions).padStart(12, '0')}`
            return route.fulfill({ json: current() })
          }
          default:
            return route.fulfill({ status: 404, json: { error: 'Unknown fixture path' } })
        }
      })
      await page.goto('/?page=app&view=notebook')
      const switcher = page.locator('.workspace-course-switcher summary')
      await expect(switcher).toHaveText('Other course')
      await switcher.click()
      await expect(page.locator('.workspace-course-menu')).not.toContainText('Past course')
      await expect(page.locator('.workspace-course-menu')).toContainText('Synthetic course')
      const menu = page.locator('.workspace-course-menu')
      const action = menu.getByRole('button', {
        name: ar ? 'تعيين كافتراضية: Synthetic course' : 'Make default: Synthetic course',
      })
      await expect(action).toHaveText('')
      await expect(action.locator('svg')).toBeVisible()
      const icon = await action.boundingBox()
      const name = await menu
        .getByRole('button', { name: 'Synthetic course', exact: true })
        .boundingBox()
      if (!icon || !name) throw new Error('Missing course controls')
      expect(Math.min(icon.width, icon.height)).toBeGreaterThanOrEqual(44)
      expect(ar ? icon.x + icon.width <= name.x : name.x + name.width <= icon.x).toBe(true)
      await action.press('Enter')
      await expect(switcher).toHaveText('Other course')
      await switcher.click()
      const reset = menu.getByRole('button', {
        name: ar
          ? 'استخدام الدورة الافتراضية للجميع: Synthetic course'
          : 'Use global default: Synthetic course',
      })
      await expect(reset).toHaveAttribute('aria-pressed', 'true')
      await reset.click()
      const failure = page.getByText(ar ? /تعذّر تحميل الواجبات/ : /Could not load homework/)
      await expect(failure).toBeVisible()
      availability = 'empty'
      await page
        .getByRole('button', { name: ar ? 'حاول مرة أخرى' : 'Try again', exact: true })
        .click()
      await expect(failure).toBeHidden()
      const homeworkTab = page
        .locator('nav[data-student="true"]')
        .getByRole('button', { name: ar ? 'واجباتي' : 'My homework' })
      await expect(homeworkTab).toBeDisabled()
      await expect(page.locator('.student-homework-empty')).toBeVisible()
      availability = 'due'
      await page.evaluate(() => window.dispatchEvent(new Event('focus')))
      await switcher.click()
      await page
        .locator('.workspace-course-menu')
        .getByRole('button', { name: 'Synthetic course', exact: true })
        .click()
      await expect(homeworkTab).toBeEnabled()
      const row = page.locator('.student-suggestion + .student-homework:has(+ .student-score)')
      const dueToday = row.getByRole('button', {
        name: ar ? 'ابدأ واجب اليوم Synthetic course' : 'Start today’s homework Synthetic course',
      })
      await expect(dueToday).toBeInViewport({ ratio: 1 })
      await expect(page.locator('.student-overview')).toBeInViewport()
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
        true,
      )
      await testInfo.attach(`student-homework-shortcut-${language}`, {
        body: await page.screenshot({ scale: 'css' }),
        contentType: 'image/png',
      })
      await dueToday.click()
      await expect(page).toHaveURL(
        (url) =>
          url.searchParams.get('view') === 'homework' &&
          url.searchParams.get('homeworkAssignment') === assignment &&
          url.searchParams.get('course') === courseId,
      )
      const prayer = page.getByRole('radiogroup', { name: ar ? 'الفجر' : 'Fajr', exact: true })
      await expect(prayer).toBeVisible()
      const homework = page.locator('.homework')
      await expect(homework).not.toContainText(student.name)
      await expect(homework).not.toContainText('Synthetic course')
      const picker = homework.locator('.workspace-page-title input[type=date]')
      await expect(picker).toHaveValue(date)
      const week = homework.locator('.homework-calendar button')
      await expect(week).toHaveCount(7)
      const weekday = new Intl.DateTimeFormat(language, { weekday: 'long', timeZone: 'UTC' })
      await expect(week.locator('small:first-child')).toHaveText(
        Array.from({ length: 7 }, (_, i) => weekday.format(new Date(shiftDay(date, i - 6)))),
      )
      await testInfo.attach(`student-week-${language}`, {
        body: await page.screenshot({ scale: 'css' }),
        contentType: 'image/png',
      })
      for (const view of ['day', 'summary']) {
        if (view === 'summary')
          await homework.getByRole('tab', { name: ar ? 'آخر ٧ أيام' : 'Last 7 days' }).click()
        expect(
          await week.evaluateAll(
            (days) => new Set(days.map((day) => day.getBoundingClientRect().top)).size,
          ),
        ).toBe(!ar && testInfo.project.name === 'mobile' ? 2 : 1)
        expect(
          await week.evaluateAll((days) => days.every((day) => day.scrollWidth <= day.clientWidth)),
        ).toBe(true)
        expect(await homework.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true)
      }
      await week.first().click()
      await expect(picker).toHaveValue(shiftDay(date, -6))
      await expect(
        homework.getByRole('tab', { name: ar ? 'سجل اليوم' : 'Day', exact: true }),
      ).toHaveAttribute('aria-selected', 'true')
      await page.goBack()
      await expect(switcher).toHaveText('Synthetic course')
      await dueToday.click()
      await expect(prayer).toBeVisible()
      await switcher.click()
      await page
        .locator('.workspace-course-menu')
        .getByRole('button', { name: 'Attendance only', exact: true })
        .click()
      const attendanceTab = page
        .locator('nav')
        .getByRole('button', { name: ar ? 'حضوري' : 'My attendance' })
      await expect(page).not.toHaveURL(/homeworkAssignment=|view=homework/)
      await expect(attendanceTab).toHaveAttribute('aria-current', 'page')
      await expect(switcher).toHaveText('Attendance only')
      await expect(page).toHaveURL(new RegExp('course=' + attendanceOnly))
      await expect(page.locator('.student-overview')).toHaveCount(0)
      await expect(page.locator('.student-suggestion, .student-score')).toHaveCount(0)
      await expect(page.locator('.student-history')).toBeVisible()
      await expect(
        page.locator('nav').getByRole('button', { name: ar ? 'نقاطي' : 'My points' }),
      ).toHaveCount(0)
      await expect(homeworkTab).toHaveCount(0)
      await testInfo.attach('attendance-after-homework', {
        body: await page.screenshot({
          animations: 'disabled',
          scale: 'css',
          path: testInfo.outputPath('attendance-after-homework.png'),
        }),
        contentType: 'image/png',
      })
      await page.goto(`/?page=app&view=homework&course=${courseId}`)
      const guide = page.getByRole('button', {
        name: ar ? 'إرشادات الفجر' : 'Grading guidance for Fajr',
        exact: true,
      })
      await guide.focus()
      await page.keyboard.press('Enter')
      await expect(page.getByRole('dialog', { name: ar ? 'الفجر' : 'Fajr' })).toContainText(
        ar ? 'اختر قضاء إذا صُلّيت بعد خروج الوقت.' : 'Choose Late for a prayer after its time.',
      )
      await page.keyboard.press('Escape')
      await expect(guide).toBeFocused()
      await expect(prayer.getByRole('radio')).toHaveCount(4)
      await expect(prayer.locator('[aria-checked=true]')).toHaveCount(0)
      await page.getByRole('button', { name: ar ? 'حفظ اليوم' : 'Save day', exact: true }).click()
      expect(submissions).toBe(0)
      await prayer.getByRole('radio', { name: ar ? 'قضاء' : 'Late', exact: true }).click()
      await expect(
        prayer.getByRole('radio', { name: ar ? 'قضاء' : 'Late', exact: true }),
      ).toBeChecked()
      const saveDraft = page.getByRole('button', {
        name: ar ? 'حفظ مسودة' : 'Save draft',
        exact: true,
      })
      await saveDraft.click()
      const confirmation = page.getByText(ar ? /حُفظت المسودة/ : /Draft saved/)
      await expect(confirmation).toBeVisible()
      await confirmation.scrollIntoViewIfNeeded()
      expect(submissions).toBe(0)
      await testInfo.attach(`saved-draft-${language}`, {
        body: await page.screenshot({ scale: 'css' }),
        contentType: 'image/png',
      })
      await page.reload()
      await expect(
        prayer.getByRole('radio', { name: ar ? 'قضاء' : 'Late', exact: true }),
      ).toBeChecked()
      await prayer.scrollIntoViewIfNeeded()
      const bounds = await prayer.boundingBox()
      if (!bounds) throw new Error('Prayer segmented control is missing')
      const coordinate = (fraction: number) =>
        bounds.x + bounds.width * (ar ? 1 - fraction : fraction)
      const y = bounds.y + bounds.height / 2
      await page.mouse.move(coordinate(0.875), y)
      await page.mouse.down()
      await page.mouse.move(coordinate(0.125), y, { steps: 5 })
      await page.mouse.up()
      await expect(
        prayer.getByRole('radio', { name: ar ? 'المسجد' : 'Mosque', exact: true }),
      ).toBeChecked()
      await prayer.getByRole('radio', { name: ar ? 'منفردًا' : 'Alone', exact: true }).click()
      await page
        .getByRole('button', {
          name: ar ? 'تسجيل الصلوات الباقية في المسجد' : 'Fill unanswered prayers as at the mosque',
        })
        .click()
      await expect(
        prayer.getByRole('radio', { name: ar ? 'منفردًا' : 'Alone', exact: true }),
      ).toBeChecked()
      await saveDraft.click()
      await expect(confirmation).toBeVisible()
      await page.reload()
      await expect(
        prayer.getByRole('radio', { name: ar ? 'منفردًا' : 'Alone', exact: true }),
      ).toBeChecked()
      expect(submissions).toBe(0)
      const slider = page.getByRole('slider', {
        name: ar ? 'كيف كان التعامل مع الوالدين اليوم؟' : 'How did you treat your parents today?',
      })
      await expect(slider).toHaveAttribute('aria-valuetext', ar ? 'لم يُحدّد' : 'Not set')
      await slider.evaluate((node) => node.scrollIntoView({ block: 'center' }))
      await testInfo.attach(`rating-screen-${language}`, {
        body: await page.screenshot({ scale: 'css' }),
        contentType: 'image/png',
      })
      await expect(slider).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)')
      const hint = page.locator('.homework-rating-hint')
      await expect(hint).toHaveText(ar ? 'اسحب أو اضغط للتقييم' : 'Slide or tap to rate')
      await expect(hint.locator('.homework-star-body')).toHaveCount(2)
      await expect(hint.locator('.homework-rating-grip')).toHaveCSS(
        'animation-name',
        ar ? 'none' : 'homework-slide',
      )
      await testInfo.attach('unanswered kindness control', {
        body: await page.locator('.homework-rating').screenshot(),
        contentType: 'image/png',
      })
      const track = await slider.boundingBox()
      if (!track) throw new Error('Missing rating slider')
      const middle = track.y + track.height / 2
      await page.mouse.move(track.x + track.width / 2, middle)
      await page.mouse.down()
      await expect(hint).toHaveCount(0)
      await expect(page.locator('.homework-star-body')).toHaveCount(1)
      await page.mouse.move(track.x + (ar ? 2 : track.width - 2), middle, { steps: 4 })
      await page.mouse.up()
      await expect(slider).toHaveValue('10')
      await slider.press('Home')
      await expect(slider).toHaveValue('1')
      await expect(page.locator('.homework-star-tongue')).toBeVisible()
      for (let index = 0; index < 4; index++) await slider.press(ar ? 'ArrowLeft' : 'ArrowRight')
      await expect(slider).toHaveValue('5')
      await slider.press('End')
      await expect(slider).toHaveValue('10')
      await expect(page.locator('.homework-star-tongue')).toHaveCount(0)
      await testInfo.attach('kindness control', {
        body: await page.locator('.homework-rating').screenshot(),
        contentType: 'image/png',
      })
      if (ar) await expect(page.locator('.homework-star-body')).toHaveCSS('animation-name', 'none')
      await page
        .getByRole('textbox', { name: ar ? 'كم صفحة؟' : 'How many pages?', exact: true })
        .fill(ar ? '١٠' : '10')
      const noteInput = page.getByLabel(
        ar ? 'ملاحظات للمعلّم (اختيارية)' : 'Note to the teacher (optional)',
      )
      await noteInput.fill('<em>private synthetic note</em>')
      await page.getByRole('button', { name: ar ? 'حفظ اليوم' : 'Save day', exact: true }).click()
      await expect(noteInput).toHaveValue('<em>private synthetic note</em>')
      await page.getByRole('button', { name: ar ? 'إعادة المحاولة' : 'Retry', exact: true }).click()
      const gradeStatus = page.locator('.homework-score[role=status]')
      await expect(gradeStatus).toContainText(ar ? '٨٠' : '80%')
      await expect(page.getByText('<em>private synthetic note</em>', { exact: true })).toBeVisible()
      await expect(page.locator('.homework-note em')).toHaveCount(0)
      await expect(page.locator('.homework-star-character')).toHaveCount(0)
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
      ).toBe(true)
      await page.getByRole('button', { name: ar ? 'تعديل' : 'Edit', exact: true }).click()
      await prayer.getByRole('radio', { name: ar ? 'جماعة' : 'Group', exact: true }).click()
      await page
        .getByRole('button', { name: ar ? 'حفظ التعديلات' : 'Save changes', exact: true })
        .click()
      await expect(gradeStatus).toContainText(ar ? '٨٥' : '85%')
      await page.getByRole('button', { name: ar ? 'تعديل' : 'Edit', exact: true }).click()
      await noteInput.fill('')
      await page
        .getByRole('button', { name: ar ? 'حفظ التعديلات' : 'Save changes', exact: true })
        .click()
      await expect(page.locator('.homework-star-character')).toHaveCount(0)
      expect(submissions).toBe(3)
      await page.reload()
      await expect(gradeStatus).toBeVisible()
      await expect(page.locator('.homework-star-character')).toHaveCount(0)
      await expect(page.getByText('<em>private synthetic note</em>', { exact: true })).toHaveCount(
        0,
      )
      await page
        .getByRole('tab', { name: ar ? 'ترتيب المجموعة' : 'Group standings', exact: true })
        .click()
      await expect(page.locator('.homework-podium-bar')).toHaveCount(3)
      const remainder = page.locator('.homework-rank-table tbody tr')
      await expect(remainder).toHaveCount(2)
      await expect(remainder.first()).toContainText('Synthetic Student')
      await expect(remainder.first()).toHaveAttribute('data-self', 'true')
      await expect(remainder.first().locator('td').first()).toHaveText(/3|٣/)
      await expect(remainder.last().locator('td').first()).toHaveText('—')
    },
  )

  test(`@landscape administrator starts homework from empty Points in ${language}`, async ({
    page,
  }, testInfo) => {
    const ar = language === 'ar'
    if (testInfo.project.name === 'chromium')
      await page.setViewportSize({ width: 1141, height: 688 })
    if (testInfo.project.name === 'mobile') await page.setViewportSize({ width: 320, height: 780 })
    await page.addInitScript((value) => {
      localStorage.setItem('halaqa-language-preference', value)
      localStorage.setItem('halaqa-theme', value === 'ar' ? 'dark' : 'light')
    }, language)
    await mockSyntheticNotebook(page, { role: 'administrator' })
    await page.route('**/api/points/records?*', (route) =>
      route.fulfill({ json: { records: [], nextBefore: null } }),
    )
    await page.route('**/api/homework/reviews?*', (route) =>
      route.fulfill({ json: { rows: [], next: null, unread: 0, outstanding: 0 } }),
    )
    const program = '10000000-0000-4000-8000-000000000051'
    const assignment = '10000000-0000-4000-8000-000000000052'
    const proposal = '10000000-0000-4000-8000-000000000053'
    const draft = { ...form, label: { en: 'Practice journal', ar: 'سجل التدريب' } }
    const archived = { ...form, label: { en: 'Old journal', ar: 'السجل السابق' } }
    const retiredProgram = '10000000-0000-4000-8000-000000000056'
    const later = shiftDay(date, 1)
    const existing = { ...form, label: { en: 'Revision exercise', ar: 'تمرين المراجعة' } }
    const schedule = {
      course: courseId,
      audience: 'course',
      group: null,
      weekdays: [],
      endsOn: null,
      paused: false,
      retired: false,
      revision: 1,
    }
    const renamed = ar ? 'دفتر المراجعة' : 'Revision diary'
    let edited = false
    let paused = false
    let published = false
    await page.route('**/api/homework/programs', (route) =>
      route.fulfill({
        json: {
          today: date,
          templates: [{ id: 'daily', rubric: form }],
          programs: [
            { id: retiredProgram, revision: 1, retired: true, draft: archived },
            { id: program, revision: published ? 2 : 1, retired: false, draft },
          ],
          assignments: [
            {
              ...schedule,
              id: '10000000-0000-4000-8000-000000000057',
              retired: true,
              program: retiredProgram,
              cadence: 'daily',
              startsOn: date,
              versions: [{ date, version: 1, rubric: archived }],
            },
            {
              ...schedule,
              id: '10000000-0000-4000-8000-000000000054',
              program: '10000000-0000-4000-8000-000000000055',
              cadence: 'once',
              startsOn: later,
              versions: [{ date: later, version: 1, rubric: existing }],
            },
            ...(published
              ? [
                  {
                    ...schedule,
                    paused,
                    id: assignment,
                    program,
                    cadence: 'daily',
                    startsOn: date,
                    versions: [
                      {
                        date,
                        version: 1,
                        rubric: edited
                          ? { ...draft, label: { ...draft.label, [language]: renamed } }
                          : draft,
                      },
                    ],
                  },
                ]
              : []),
          ],
          courses: [{ id: courseId, name: 'Synthetic course' }],
        },
      }),
    )
    await page.route('**/api/homework/programs/preview', (route) => {
      if (paused) {
        expect(route.request().postDataJSON()).toMatchObject({
          operation: 'schedule',
          assignment,
          expectedRevision: 1,
          effectiveOn: date,
          rubric: { label: { ...draft.label, [language]: renamed }, cap: draft.cap },
        })
        return route.fulfill({ json: { proposal } })
      }
      if (published) {
        expect(route.request().postDataJSON()).toEqual({
          operation: 'pause',
          assignment,
          expectedRevision: 1,
        })
        return route.fulfill({ json: { proposal } })
      }
      expect(route.request().postDataJSON()).toMatchObject({
        operation: 'publish',
        program,
        expectedRevision: 1,
        rubric: draft,
        schedule: { course: courseId, startsOn: date, audience: { kind: 'course' } },
      })
      return route.fulfill({
        json: { proposal, context: { courseName: 'Synthetic course', count: 1 } },
      })
    })
    await page.route('**/api/homework/programs/confirm', (route) => {
      expect(route.request().postDataJSON()).toEqual({ proposal })
      if (paused) {
        edited = true
        return route.fulfill({ json: { assignment, effectiveOn: date } })
      }
      if (published) {
        paused = true
        return route.fulfill({ json: { assignment, paused } })
      }
      published = true
      return route.fulfill({ json: { assignment, effectiveOn: date } })
    })
    await page.route('**/api/assistant/chats', (route) => route.fulfill({ json: { chats: [] } }))
    const writes: string[] = []
    page.on('request', (request) => {
      const path = new URL(request.url()).pathname
      if (
        request.method() === 'POST' &&
        (path.startsWith('/api/homework/') || path === '/api/assistant')
      )
        writes.push(path)
    })
    await page.goto(`/?page=app&view=points&course=${courseId}`)
    const homework = page.getByRole('tab', { name: ar ? 'الواجبات' : 'Homework' })
    await homework.click()
    await expect(
      page.getByText(ar ? 'لا توجد واجبات بانتظار المراجعة.' : 'No homework awaiting review.'),
    ).toBeVisible()
    const create = page.getByRole('button', { name: ar ? 'إنشاء واجب' : 'Create homework' })
    await expect(create).toBeInViewport({ ratio: 1 })
    await expect(create).toHaveText('')
    await expect(create).toHaveAttribute('title', ar ? 'إنشاء واجب' : 'Create homework')
    await expect(create.locator('svg.lucide-plus')).toBeVisible()
    const box = await create.boundingBox()
    expect(box?.width).toBeGreaterThanOrEqual(44)
    expect(box?.height).toBeGreaterThanOrEqual(44)
    await expect(create).toHaveClass(/\bicon-button\b/)
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
    await testInfo.attach(`create-homework-${language}`, {
      body: await page.screenshot({ scale: 'css' }),
      contentType: 'image/png',
    })
    await create.click()
    await expect(page).toHaveURL(
      (url) =>
        url.searchParams.get('homeworkView') === 'programs' &&
        url.searchParams.get('course') === courseId,
    )
    await expect(page.getByText(label[language], { exact: true })).toBeVisible()
    await testInfo.attach(`manage-homework-${language}`, {
      body: await page.screenshot({ scale: 'css' }),
      contentType: 'image/png',
    })
    await expect(
      page.getByRole('link', { name: ar ? 'مراجعة الواجبات' : 'Review homework' }),
    ).toHaveCount(0)
    const dialog = page.locator('.site-assistant-dialog')
    const prompt = dialog.locator('textarea')
    async function expectAssistantBesideNavigation() {
      const nav = page.locator(
        testInfo.project.name === 'chromium' ? '.workspace-rail' : '.workspace-rail nav',
      )
      await expect(nav).toBeInViewport()
      const rail = await nav.boundingBox()
      const chat = await dialog.boundingBox()
      if (!rail || !chat) throw new Error('Missing workspace navigation or assistant')
      if (testInfo.project.name === 'mobile')
        expect(chat.y + chat.height).toBeLessThanOrEqual(rail.y + 1)
      else if (ar) expect(chat.x + chat.width).toBeLessThanOrEqual(rail.x + 1)
      else expect(chat.x).toBeGreaterThanOrEqual(rail.x + rail.width - 1)
      await prompt.click({ trial: true })
    }
    const assistant = page
      .locator('.workspace-page-header')
      .getByRole('button', { name: ar ? 'إنشاء مع المساعد' : 'Create with assistant' })
    await expect(assistant).toHaveText('')
    await assistant.click()
    await expect(prompt).toHaveValue(/Synthetic course/)
    await expectAssistantBesideNavigation()
    await page.keyboard.press('Escape')
    await expect(prompt).toBeHidden()
    await page.getByRole('button', { name: ar ? 'استخدام القالب' : 'Use template' }).click()
    await expect(prompt).toBeVisible()
    await expectAssistantBesideNavigation()
    expect(await prompt.inputValue()).toContain(label[language])
    expect(await prompt.inputValue()).toContain('Synthetic course')
    await testInfo.attach(`homework-assistant-${language}`, {
      body: await page.screenshot({ scale: 'css' }),
      contentType: 'image/png',
    })
    expect(writes).toEqual([])
    await page.keyboard.press('Escape')
    await expect(prompt).toBeHidden()
    const draftCard = page.getByRole('article').filter({ hasText: draft.label[language] })
    await expect(draftCard.getByText(ar ? 'مسودة' : 'Draft', { exact: true })).toBeVisible()
    const sectionHeadings = page
      .locator('.homework-program-section')
      .getByRole('heading', { level: 2 })
    await expect(sectionHeadings.first()).toHaveText(ar ? 'النماذج المحفوظة' : 'Saved forms')
    await expect(
      page
        .getByRole('article')
        .filter({ hasText: existing.label[language] })
        .getByText(ar ? 'مجدول' : 'Scheduled', { exact: true }),
    ).toBeVisible()
    await draftCard.scrollIntoViewIfNeeded()
    await testInfo.attach(`saved-homework-${language}`, {
      body: await page.screenshot({ scale: 'css' }),
      contentType: 'image/png',
    })
    await draftCard.getByRole('button', { name: ar ? 'نشر الواجب' : 'Publish assignment' }).click()
    const publishDialog = page.getByRole('dialog', {
      name: ar ? 'نشر الواجب' : 'Publish assignment',
    })
    await expect(
      publishDialog.getByRole('combobox', { name: ar ? 'الدورة' : 'Course' }),
    ).toHaveValue(courseId)
    await testInfo.attach(`publish-settings-${language}`, {
      body: await page.screenshot({ scale: 'css' }),
      contentType: 'image/png',
    })
    await publishDialog
      .getByRole('button', { name: ar ? 'راجع النشر' : 'Review publication' })
      .click()
    await expect(
      publishDialog.getByText(
        ar
          ? 'جميع الطلاب المسجّلين حاليًا في الدورة'
          : 'All actively enrolled students in the course',
      ),
    ).toBeVisible()
    await testInfo.attach(`publish-review-${language}`, {
      body: await page.screenshot({ scale: 'css' }),
      contentType: 'image/png',
    })
    expect(published).toBe(false)
    await publishDialog
      .getByRole('button', { name: ar ? 'انشر للطلاب' : 'Publish to students' })
      .click()
    await expect(publishDialog).toBeHidden()
    const publishedCard = page
      .getByRole('article')
      .filter({ hasText: draft.label[language] })
      .filter({
        hasText: ar
          ? 'جميع الطلاب المسجّلين حاليًا في الدورة'
          : 'All actively enrolled students in the course',
      })
    await expect(publishedCard.getByText(ar ? 'منشور' : 'Published', { exact: true })).toBeVisible()
    await expect(sectionHeadings.first()).toHaveText(
      ar ? 'الواجبات المنشورة' : 'Published assignments',
    )
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
    await page.evaluate(() => window.scrollTo(0, 0))
    await page.evaluate(() => document.fonts.ready)
    const capture = async (name: string) => {
      await testInfo.attach(`published-homework-${language}-${name}`, {
        body: await page.screenshot({ scale: 'css' }),
        contentType: 'image/png',
      })
    }
    await capture('top')
    await publishedCard.evaluate((el) => el.scrollIntoView({ block: 'center' }))
    await capture('card')
    await page
      .locator('.homework-card-tools')
      .first()
      .evaluate((el) => el.scrollIntoView({ block: 'center' }))
    await capture('forms')
    const inspect = publishedCard.getByRole('button', { name: draft.label[language], exact: true })
    const pause = publishedCard.getByRole('button', {
      name: ar ? 'إيقاف مؤقت' : 'Pause',
      exact: true,
    })
    await expect(publishedCard.getByRole('button')).toHaveCount(2)
    const preview = page.getByRole('dialog', { name: draft.label[language] })
    for (const target of [
      publishedCard.locator('svg').first(),
      publishedCard.locator('strong'),
      publishedCard,
    ]) {
      await target.evaluate((el) => el.scrollIntoView({ block: 'center' }))
      const box = await target.boundingBox()
      if (!box) throw new Error('Missing card target')
      await page.mouse.click(
        box.x + box.width / 2,
        box.y + (target === publishedCard ? 6 : box.height / 2),
      )
      await expect(preview).toBeVisible()
      await page.keyboard.press('Escape')
      await expect(preview).toBeHidden()
    }
    await inspect.focus()
    await inspect.press('Tab')
    await expect(pause).toBeFocused()
    await pause.press('Shift+Tab')
    await expect(inspect).toBeFocused()
    await inspect.press('Enter')
    await capture('preview')
    await expect(preview).toBeVisible()
    await page.keyboard.press('Escape')
    await pause.click()
    await expect(preview).toBeHidden()
    await publishedCard.getByRole('button', { name: ar ? 'إلغاء' : 'Cancel' }).click()
    expect(paused).toBe(false)
    await pause.click()
    await publishedCard
      .getByRole('button', { name: ar ? 'تأكيد الإيقاف' : 'Confirm pause' })
      .click()
    await expect(
      publishedCard.getByText(ar ? 'متوقف مؤقتًا' : 'Paused', { exact: true }),
    ).toBeVisible()
    const archive = page.locator('.homework-archive')
    await expect(page.getByRole('button', { name: archived.label[language] })).toHaveCount(0)
    await archive.locator('summary').click()
    const archivedCards = archive.getByRole('button', { name: archived.label[language] })
    await expect(archivedCards).toHaveCount(2)
    await archive.evaluate((el) => el.scrollIntoView({ block: 'center' }))
    await capture('archive')
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
    for (const card of await archivedCards.all()) {
      await card.click()
      await expect(page.getByRole('dialog', { name: archived.label[language] })).toBeVisible()
      await page.keyboard.press('Escape')
    }
    await archive.locator('summary').click()
    await inspect.click()
    await preview.getByRole('button', { name: ar ? 'تعديل النصوص' : 'Edit wording' }).click()
    const editor = page.getByRole('dialog', { name: ar ? 'تعديل النصوص' : 'Edit wording' })
    const save = editor.getByRole('button', { name: ar ? 'حفظ التعديلات' : 'Save changes' })
    await expect(save).toBeDisabled()
    await capture('edit')
    const title = editor.getByRole('textbox').first()
    await title.fill(renamed)
    await editor
      .locator('textarea')
      .first()
      .fill(ar ? 'قبل النوم' : 'Before bedtime')
    await editor.locator('textarea').last().scrollIntoViewIfNeeded()
    await capture('hint')
    expect(await editor.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true)
    await save.click()
    await expect(editor).toBeHidden()
    await expect(page.getByRole('button', { name: renamed, exact: true })).toBeVisible()
    await page.goBack()
    await expect(homework).toHaveAttribute('aria-selected', 'true')
  })

  test(`@landscape staff filters and sorts homework in ${language}`, async ({ page }, testInfo) => {
    const ar = language === 'ar'
    if (testInfo.project.name === 'mobile') await page.setViewportSize({ width: 320, height: 780 })
    await page.addInitScript(
      (value) => localStorage.setItem('halaqa-language-preference', value),
      language,
    )
    await mockSyntheticNotebook(page, { role: 'teacher' })
    await page.route('**/api/homework/**', (route) => {
      if (new URL(route.request().url()).pathname.endsWith('/summary')) {
        const record = {
          ...student,
          reported: 1,
          scheduled: 2,
          review: 1,
          grade: 80,
          officialGrade: null,
          points: 8,
          officialPoints: 0,
          days: [],
        }
        return route.fulfill({
          json: {
            assignment: null,
            assignments: [],
            truncated: false,
            rows: [record, { ...record, studentId: assignment, name: 'Amal' }],
          },
        })
      }
      const notice = {
        id: assignment,
        date,
        sequence: '1',
        reportRevision: assignment,
        revision: assignment,
        unread: true,
        reportedAt: new Date().toISOString(),
        corrected: false,
        grade: 80,
        officialGrade: null,
        points: 8,
        officialPoints: 0,
        outstanding: true,
        courseId,
        courseName: 'Synthetic course',
        assignment,
        label,
        student: student.name,
      }
      const row = {
        ...notice,
        studentId: student.studentId,
        answers: {},
        officialAnswers: {},
        pending: [],
        rubric: form,
      }
      return route.fulfill({
        json: {
          rows:
            new URL(route.request().url()).searchParams.get('filter') === 'reviewed'
              ? []
              : [row, { ...row, id: student.studentId, student: 'Amal', grade: 90 }],
          unread: 2,
          outstanding: 2,
          next: null,
        },
      })
    })
    await page.goto(`/?page=app&view=homework&homeworkView=reviews&course=${courseId}`)
    await expect(page.locator('.homework-report-row')).toHaveCount(2)
    await page.evaluate(() => document.fonts.ready)
    const capture = async (state: string) => {
      await page.screenshot({
        path: `.artifacts/verification/${state}/${testInfo.project.name}-${language}.png`,
      })
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
        true,
      )
    }
    await capture('after355')
    const filters = ar ? 'خيارات التصفية' : 'Filter options'
    const sort = ar ? 'خيارات الفرز' : 'Sort options'
    const status = page.getByLabel(ar ? 'حالة السجل' : 'Report status')
    await expect(status).toBeHidden()
    await page.getByRole('button', { name: filters }).click()
    await expect(status).toHaveValue('all')
    await capture('filters355')
    await expect(
      page.getByRole('button', { name: ar ? 'مسح التصفية' : 'Clear filters' }),
    ).toBeInViewport({ ratio: 1 })
    await status.selectOption('reviewed')
    await expect(page.locator('.homework-review-section')).toHaveCount(1)
    await expect(page.locator('.homework-report-row')).toHaveCount(0)
    await status.selectOption('unread')
    await page.getByLabel(ar ? 'نوع السجل' : 'Report type').selectOption('changed')
    await expect(page).toHaveURL(/homeworkType=changed/)
    await page.getByRole('button', { name: ar ? 'مسح التصفية' : 'Clear filters' }).click()
    await expect(status).toHaveValue('all')
    await page.keyboard.press('Escape')
    await page.getByRole('button', { name: sort }).click()
    await page.getByLabel(ar ? 'إضافة عمود' : 'Add column').selectOption('name')
    const first = page.locator('.homework-report-row').first()
    await expect(first).toContainText('Amal')
    await capture('sort355')
    await page.getByRole('button', { name: /Sort direction|اتجاه الفرز/ }).click()
    await expect(first).toContainText(student.name)
    await page.keyboard.press('Escape')
    await page.getByRole('searchbox').fill('Amal')
    await expect(page.locator('.homework-report-row')).toHaveCount(1)
    await page.getByRole('searchbox').clear()
    await page.goto(`/?page=app&view=homework&homeworkView=summary&course=${courseId}`)
    await expect(page.locator('.homework-course-student')).toHaveCount(2)
    await page.getByRole('button', { name: filters }).click()
    await page.getByLabel(ar ? 'الفترة' : 'Date range').selectOption('custom')
    await expect(page.locator('input[type=date]')).toHaveCount(2)
    await page.keyboard.press('Escape')
    await page.getByRole('button', { name: sort }).click()
    await page.getByLabel(ar ? 'إضافة عمود' : 'Add column').selectOption('name')
    await expect(page.locator('.homework-course-student').first()).toContainText('Amal')
  })

  test(`@landscape staff reviews individual homework answers in ${language}`, async ({
    page,
  }, testInfo) => {
    const ar = language === 'ar'
    if (testInfo.project.name === 'mobile') await page.setViewportSize({ width: 320, height: 780 })
    await page.addInitScript((value) => {
      localStorage.setItem('halaqa-language-preference', value)
      localStorage.setItem('halaqa-theme', value === 'ar' ? 'dark' : 'light')
    }, language)
    await mockSyntheticNotebook(page, { role: 'teacher' })
    const answers = {
      fajr: 'mosque',
      dhuhr: 'alone',
      asr: 'group',
      maghrib: 'mosque',
      isha: 'group',
      kindness: 1,
      reading: 20,
    }
    const report = {
      id: assignment,
      date,
      sequence: '1',
      studentId: student.studentId,
      rubric: form,
      answers,
      officialAnswers: {},
      pending: Object.keys(answers),
      reportRevision: assignment,
      revision: assignment,
      unread: false,
      reportedAt: new Date().toISOString(),
      corrected: false,
      grade: 75.5,
      officialGrade: null,
      points: 8,
      officialPoints: 0,
      outstanding: true,
      courseId,
      courseName: 'Synthetic course',
      assignment,
      label,
      student: student.name,
      familyNote: ar ? 'شاغب' : 'Needs focus',
    }
    const correction = {
      ...report,
      id: student.studentId,
      student: ar ? 'أمل' : 'Amal',
      sequence: '2',
      corrected: true,
      officialGrade: 65.5,
      officialPoints: 7,
      officialAnswers: { ...answers, fajr: 'alone' },
      pending: ['fajr'],
    }
    const decisions: { operation: string; items: string[] }[] = []
    await page.route('**/api/homework/**', (route) => {
      const url = new URL(route.request().url())
      if (url.pathname.endsWith('/read')) return route.fulfill({ json: { ok: true } })
      if (url.pathname.endsWith('/decisions')) {
        const [decision] = route.request().postDataJSON()
        expect(decision.occurrence).toBe(assignment)
        decisions.push(decision)
        return route.fulfill({
          json: {
            results: [
              {
                occurrence: assignment,
                requestId: decision.requestId,
                outcome: { status: 'ok', revision: assignment },
              },
            ],
          },
        })
      }
      const occurrence = url.searchParams.get('occurrence')
      const last = decisions.at(-1)
      const approved = last && last.operation !== 'undo'
      const remaining = Object.fromEntries(
        Object.entries(answers).filter(([id]) => !last?.items.includes(id)),
      )
      const reviewed = {
        ...report,
        outstanding: false,
        pending: [],
        answers: remaining,
        officialAnswers: remaining,
        officialPoints: last?.items.length ? 6 : 8,
        officialGrade: last?.items.length ? 60.5 : report.grade,
      }
      const rows = [approved ? reviewed : report, correction].filter((row) =>
        occurrence
          ? row.id === occurrence
          : row.outstanding === (url.searchParams.get('filter') !== 'reviewed'),
      )
      return route.fulfill({ json: { rows, unread: 0, outstanding: approved ? 1 : 2, next: null } })
    })
    await page.goto(`/?page=app&view=points&pointsView=homework&course=${courseId}`)
    await page.locator('.homework-report-row').getByText(student.name).click()
    const detail = page.getByRole('region', { name: ar ? 'تفاصيل الواجب' : 'Report details' })
    const next = detail.getByRole('button', {
      name: ar ? 'السجل التالي للمراجعة' : 'Next unreviewed',
    })
    const capture = async (state: string, position: 'top' | 'bottom' | 'items') => {
      await page.evaluate(() => document.fonts.ready)
      if (position === 'items') {
        await detail.locator('.homework-detail-sections').evaluate((el) => el.scrollIntoView())
      } else {
        await page.evaluate(
          (end) => window.scrollTo(0, end ? document.documentElement.scrollHeight : 0),
          position === 'bottom',
        )
      }
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
        true,
      )
      const name = `${testInfo.project.name}-${language}-${state}`
      await testInfo.attach(name, {
        body: await page.screenshot({
          path: process.env.PLAYWRIGHT_JSON_OUTPUT_FILE
            ? join(dirname(process.env.PLAYWRIGHT_JSON_OUTPUT_FILE), `${name}.png`)
            : testInfo.outputPath(`${name}.png`),
          scale: 'css',
        }),
        contentType: 'image/png',
      })
    }
    await expect(detail.getByRole('heading', { name: student.name })).toBeVisible()
    await expect(detail.locator('.homework-detail-note')).toContainText(report.familyNote)
    await capture('first-top', 'top')
    await capture('first-items', 'items')
    if (testInfo.project.name === 'mobile') {
      const lastDestination = page.locator('.workspace-rail nav :is(button, a)').last()
      await lastDestination.click({ trial: true })
    }
    await capture('first-bottom', 'bottom')
    for (const section of form.sections) {
      await expect(detail.getByRole('heading', { name: section.label[language] })).toBeVisible()
    }
    await expect(detail.getByText(/Changed answer|إجابة متغيرة/)).toHaveCount(0)
    const badges = detail.locator('.homework-item-question .homework-status')
    await expect(badges).toHaveCount(0)
    const backLabel = ar ? 'العودة إلى السجلات' : 'Back to reports'
    const back = detail.getByRole('button', { name: backLabel })
    await expect(back).toHaveAttribute('title', backLabel)
    await expect(back).toHaveAttribute('aria-label', backLabel)
    expect(await back.boundingBox()).toMatchObject({ width: 44, height: 44 })
    const rows = detail.locator('.homework-item-row')
    await expect(rows).toHaveCount(7)
    for (const row of await rows.all()) {
      const box = await row.getByRole('checkbox').boundingBox()
      const text = await row.locator('.homework-item-question > span').boundingBox()
      if (!box || !text) throw new Error('Missing checkbox or label')
      expect(box.y).toBeLessThan(text.y + text.height)
      expect(text.y).toBeLessThan(box.y + box.height)
      expect(ar ? box.x >= text.x + text.width : text.x >= box.x + box.width).toBe(true)
    }
    const labelBox = await next.locator('span').boundingBox()
    const icon = await next.locator('svg').boundingBox()
    const copyButton = page.locator('.copy-view-link > button')
    await expect(copyButton).toBeInViewport({ ratio: 1 })
    const copy = await copyButton.boundingBox()
    const footer = await next.boundingBox()
    if (!labelBox || !icon || !copy || !footer) throw new Error('Missing footer controls')
    expect(Math.abs(labelBox.y + labelBox.height / 2 - icon.y - icon.height / 2)).toBeLessThan(1)
    expect(footer.y + footer.height).toBeLessThanOrEqual(copy.y)
    const fajr = rows.first().getByRole('checkbox')
    const guidance = rows.last().getByRole('button')
    expect(await guidance.boundingBox()).toMatchObject({ width: 44, height: 44 })
    await guidance.click()
    await expect(page.locator('.homework-guidance')).toContainText(
      ar ? 'أدخل العدد الفعلي.' : 'Enter the actual count.',
    )
    await page.keyboard.press('Escape')
    await expect(page.locator('.homework-guidance')).toBeHidden()
    const selection = detail.locator('.homework-detail-selection')
    const projected = detail.locator('.homework-detail-score strong bdi')
    const confirm = detail.getByRole('button', { name: ar ? 'تأكيد اليوم' : 'Confirm day' })
    await expect(projected).toHaveText('8')
    await fajr.check()
    await expect(projected).toHaveText('6')
    await expect(selection.getByRole('status')).toContainText(ar ? 'محدد 1' : '1 selected')
    await expect(selection.getByRole('status')).toContainText('6')
    await expect(confirm).toHaveCount(0)
    await capture('first-selected', 'items')
    await capture('first-selection', 'bottom')
    await selection.getByRole('button', { name: ar ? 'إلغاء التحديد' : 'Clear' }).click()
    await expect(fajr).not.toBeChecked()
    await expect(selection).toHaveCount(0)
    await expect(projected).toHaveText('8')
    await fajr.check()
    await selection
      .getByRole('button', {
        name: ar ? 'إزالة المحدد وتأكيد الباقي' : 'Remove selected and confirm the rest',
      })
      .click()
    const status = detail.locator('.homework-detail-status')
    await expect(status).toHaveText(ar ? 'تمت المراجعة' : 'Reviewed')
    await expect(fajr).toHaveCount(0)
    await expect(rows.first().locator('.homework-item-answer')).toHaveText('—')
    await detail.getByRole('button', { name: ar ? 'تراجع' : 'Undo' }).click()
    await expect(status).toHaveText(ar ? 'بانتظار المراجعة' : 'Awaiting review')
    await expect(fajr).not.toBeChecked()
    await confirm.click()
    await expect(status).toHaveText(ar ? 'تمت المراجعة' : 'Reviewed')
    await expect(projected).toHaveCount(0)
    expect(decisions).toMatchObject([
      { operation: 'removeSelectedAndApproveRest', items: ['fajr'] },
      { operation: 'undo', items: [] },
      { operation: 'approve', items: [] },
    ])
    await next.click()
    await expect(detail.getByRole('heading', { name: correction.student })).toBeVisible()
    await expect(status).toHaveText(ar ? 'معدّل للمراجعة' : 'Updated')
    await expect(badges).toHaveCount(1)
    await expect(rows.first()).toContainText(ar ? 'معدّلة' : 'Changed')
    await capture('corrected-top', 'top')
    await capture('corrected-items', 'items')
    await capture('corrected-bottom', 'bottom')
    await fajr.check()
    await capture('corrected-selected', 'items')
    await capture('corrected-selection', 'bottom')
    await page.evaluate(() => {
      document.documentElement.dataset.palette = 'tile-blue'
    })
    await capture('tile-blue-top', 'top')
    await capture('tile-blue-selection', 'bottom')
    await back.click()
    await expect(page.locator('.homework-report-row')).toHaveCount(2)
    await expect(page).not.toHaveURL(/homeworkOccurrence=/)
  })

  test(`@landscape staff opens the activity bell and approves in ${language}`, async ({
    page,
  }, testInfo) => {
    const ar = language === 'ar'
    if (testInfo.project.name === 'mobile') await page.setViewportSize({ width: 320, height: 780 })
    await page.addInitScript((value) => {
      localStorage.setItem('halaqa-language-preference', value)
      localStorage.setItem('halaqa-theme', value === 'ar' ? 'dark' : 'light')
    }, language)
    await mockSyntheticNotebook(page, { role: 'teacher' })
    await page.route('**/api/points/records?*', (route) =>
      route.fulfill({ json: { records: [], nextBefore: null } }),
    )
    let approved = false
    let read = false
    await page.route('**/api/homework/**', (route) => {
      const url = new URL(route.request().url())
      const notice = {
        id: assignment,
        date,
        sequence: '1',
        studentId: student.studentId,
        rubric: form,
        answers: { fajr: 'mosque' },
        officialAnswers: approved ? { fajr: 'mosque' } : {},
        pending: approved ? [] : ['fajr'],
        reportRevision: assignment,
        revision: assignment,
        unread: !read && !approved,
        reportedAt: new Date().toISOString(),
        corrected: false,
        grade: 80,
        officialGrade: approved ? 80 : null,
        points: 8,
        officialPoints: approved ? 8 : 0,
        outstanding: !approved,
        courseId,
        courseName: 'Synthetic course',
        assignment,
        label,
        student: student.name,
      }
      if (url.pathname.endsWith('/notifications/read')) {
        expect(route.request().postDataJSON()).toEqual({
          occurrence: assignment,
          reportRevision: assignment,
        })
        read = true
        return route.fulfill({ json: { ok: true } })
      }
      if (url.pathname.endsWith('/notifications')) {
        expect(url.searchParams.get('filter')).toBe('all')
        return route.fulfill({
          json: {
            rows: [
              notice,
              {
                ...notice,
                id: '10000000-0000-4000-8000-000000000057',
                student: ar ? 'سليم أحمد' : 'Sam Ali',
                unread: false,
                corrected: true,
                reportedAt: new Date(Date.now() - 3600000).toISOString(),
              },
            ],
            unread: notice.unread ? 1 : 0,
            outstanding: 2,
            next: null,
          },
        })
      }
      if (url.pathname.endsWith('/decisions')) {
        const [decision] = route.request().postDataJSON()
        expect(decision.operation).toBe(approved ? 'undo' : 'approve')
        approved = decision.operation === 'approve'
        return route.fulfill({
          json: {
            results: [
              {
                occurrence: assignment,
                requestId: decision.requestId,
                outcome: { status: 'ok', revision: assignment },
              },
            ],
          },
        })
      }
      return route.fulfill({
        json: {
          rows:
            url.searchParams.get('filter') === (approved ? 'outstanding' : 'reviewed')
              ? []
              : [notice],
          unread: approved ? 0 : 1,
          outstanding: approved ? 0 : 1,
          next: null,
        },
      })
    })
    await page.goto(`/?page=app&view=points&course=${courseId}`)
    await page.getByRole('tab', { name: ar ? 'الواجبات' : 'Homework' }).click()
    await expect(
      page.getByRole('button', { name: ar ? 'إنشاء واجب' : 'Create homework' }),
    ).toHaveCount(0)
    const bell = page.getByLabel(ar ? 'النشاط، 1 غير مقروءة' : 'Activity, 1 unread', {
      exact: true,
    })
    const inbox = page.locator('.homework-inbox')
    await bell.click()
    await expect(inbox.locator('.homework-notification')).toHaveCount(2)
    await testInfo.attach('activity-' + language, {
      body: await page.screenshot({ scale: 'css' }),
      contentType: 'image/png',
    })
    const update = inbox.getByRole('button', { name: /Unread|غير مقروءة/ })
    await expect(update).toContainText(student.name)
    await expect(inbox.getByRole('button')).toHaveCount(3)
    await inbox.getByRole('heading').click()
    await expect(inbox).toBeVisible()
    const outsideX = ar ? 6 : (page.viewportSize()?.width ?? 320) - 6
    if (testInfo.project.use.hasTouch) await page.touchscreen.tap(outsideX, 150)
    else await page.mouse.click(outsideX, 150)
    await expect(inbox).toBeHidden()
    await bell.click()
    await inbox.getByRole('button', { name: ar ? 'إغلاق' : 'Close', exact: true }).focus()
    await page.keyboard.press('Tab')
    await expect(update).toBeFocused()
    await page.keyboard.press('Escape')
    await expect(inbox).toBeHidden()
    await expect(bell).toBeFocused()
    await bell.click()
    await update.click({ position: { x: 6, y: 12 } })
    await expect(inbox).toBeHidden()
    await expect(
      page.getByRole('region', { name: ar ? 'تفاصيل الواجب' : 'Report details' }),
    ).toBeVisible()
    await expect.poll(() => read).toBe(true)
    expect(approved).toBe(false)
    await page.goBack()
    await expect(page).toHaveURL(
      (url) =>
        url.searchParams.get('view') === 'points' &&
        url.searchParams.get('pointsView') === 'homework' &&
        url.searchParams.get('course') === courseId,
    )
    const pending = page.getByRole('region', { name: ar ? 'بانتظار المراجعة' : 'Awaiting review' })
    const reviewed = page.getByRole('region', { name: ar ? 'تمت المراجعة' : 'Reviewed' })
    await expect(pending.getByText(student.name)).toBeVisible()
    await expect(
      reviewed.getByText(ar ? 'لم تتم مراجعة أي واجب بعد.' : 'No homework reviewed yet.'),
    ).toBeVisible()
    await pending.scrollIntoViewIfNeeded()
    await testInfo.attach(`pending-${language}`, {
      body: await page.screenshot({ scale: 'css' }),
      contentType: 'image/png',
    })
    await pending
      .getByRole('button', { name: ar ? `تأكيد ${student.name}` : `Confirm ${student.name}` })
      .click()
    await expect(reviewed.getByText(student.name)).toBeVisible()
    await expect(pending.getByText(student.name)).toHaveCount(0)
    await expect(reviewed).toContainText(ar ? '8 نقطة' : '8 points')
    await reviewed.scrollIntoViewIfNeeded()
    await testInfo.attach(`done-${language}`, {
      body: await page.screenshot({ scale: 'css' }),
      contentType: 'image/png',
    })
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
    await pending.getByRole('button', { name: ar ? 'تراجع' : 'Undo' }).click()
    await expect(pending.getByText(student.name)).toBeVisible()
    const readBell = page.getByLabel(ar ? 'النشاط، 0 غير مقروءة' : 'Activity, 0 unread', {
      exact: true,
    })
    await readBell.click()
    await expect(inbox.locator('.homework-notification[data-unread="false"]')).toHaveCount(2)
    await inbox.getByRole('button', { name: ar ? 'إغلاق' : 'Close', exact: true }).click()
    await expect(readBell).toBeFocused()
    await pending
      .getByRole('button', { name: ar ? `تأكيد ${student.name}` : `Confirm ${student.name}` })
      .click()
    await reviewed.getByText(student.name).click()
    await expect(
      page.getByRole('region', { name: ar ? 'تفاصيل الواجب' : 'Report details' }),
    ).toBeVisible()
    await page.goBack()
    await expect(reviewed.getByText(student.name)).toBeVisible()
    await page.goto(`/?page=app&view=homework&homeworkView=reviews&course=${courseId}`)
    await expect(reviewed.getByText(student.name)).toBeVisible()
  })
}
