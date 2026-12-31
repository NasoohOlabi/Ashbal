import { chatFixture } from './assistantHistory'
import { offlineCheckpoint, reconnect } from './offlineCheckpoint'
import { clickAccountAction, openProfile } from './profileActions'
import { expect, test, type Page, type TestInfo } from '@playwright/test'
import { randomBytes } from 'node:crypto'
import { mkdir } from 'node:fs/promises'
import { compactHeader } from './headerLayout'
import { verifyRosterAccounts } from './rosterAccountJourney'
import { mockSyntheticNotebook } from './syntheticNotebook'

test.use({ trace: 'off' })
let auth = ''
let api = ''
const adminId = '10000000-0000-4000-8000-000000000001'
const teacherId = '10000000-0000-4000-8000-000000000002'
const studentUserId = '10000000-0000-4000-8000-000000000003'
const courseId = '40000000-0000-4000-8000-000000000001'
const studentId = '20000000-0000-4000-8000-000000000001'
let origin = ''
test.beforeEach(({ baseURL }) => {
  if (!baseURL) throw new Error('Role tests require the suite preview baseURL')
  origin = baseURL
  auth = `${origin}/api/auth`
  api = `${origin}/api`
})

for (const language of ['en', 'ar'] as const) {
  test(`roles and access are editable from the roster in ${language}`, async ({
    page,
  }, testInfo) => {
    await page.setViewportSize({
      width: testInfo.project.name === 'mobile' ? 320 : 1440,
      height: 900,
    })
    await verifyRosterAccounts(page, testInfo, language)
  })
}

async function mockAuth(page: Page, id: string, image: string | null = null) {
  await page.route(`${auth}/**`, async (route) => {
    const request = route.request()
    const headers = {
      'access-control-allow-origin': origin,
      'access-control-allow-credentials': 'true',
      'access-control-allow-methods': 'GET, POST, OPTIONS',
      'access-control-allow-headers':
        request.headers()['access-control-request-headers'] ?? 'content-type',
    }
    if (request.method() === 'OPTIONS') return route.fulfill({ status: 204, headers })
    const now = new Date().toISOString()
    return route.fulfill({
      headers,
      json: {
        user: {
          id,
          name: 'Synthetic User',
          image,
          email: 'synthetic@example.test',
          emailVerified: true,
          createdAt: now,
          updatedAt: now,
        },
        session: {
          id: 'synthetic-session',
          userId: id,
          token: 'opaque-session',
          expiresAt: new Date(Date.now() + 3600000).toISOString(),
          createdAt: now,
          updatedAt: now,
        },
      },
    })
  })
}
function cors(requestedHeaders: string | undefined) {
  return {
    'access-control-allow-origin': origin,
    'access-control-allow-credentials': 'true',
    'access-control-allow-methods': 'GET, POST, OPTIONS',
    'access-control-allow-headers': requestedHeaders ?? 'content-type',
  }
}

async function utilityIcon(page: Page, name: string) {
  const profileAction = [
    'Sign out',
    'English',
    '\u0627\u0644\u0639\u0631\u0628\u064a\u0629',
    '\u062a\u0633\u062c\u064a\u0644 \u0627\u0644\u062e\u0631\u0648\u062c',
  ].includes(name)
  if (profileAction) {
    await openProfile(page)
    const action = page.getByRole('button', { name, exact: true })
    await expect(action).toBeVisible()
    await page.keyboard.press('Escape')
    return action
  }
  const opensStudent = name === 'Open student' || name === 'فتح الطالب'
  const button = page.getByRole('button', { name, exact: !opensStudent })
  await expect(button).toBeVisible()
  if (opensStudent) {
    await expect(button).toHaveText('Synthetic Student')
  } else await expect(button).toHaveText('')
  await expect(button).toHaveAttribute('title', /\S/)
  await expect(button.locator('svg[aria-hidden="true"]')).toHaveClass(/lucide/)
  const box = await button.boundingBox()
  expect(box?.width).toBeGreaterThanOrEqual(44)
  expect(box?.height).toBeGreaterThanOrEqual(44)
  return button
}

for (const language of ['en', 'ar']) {
  test(
    `empty student overview in ${language}`,
    { tag: '@landscape' },
    async ({ page }, testInfo) => {
      await mockAuth(page, studentUserId)
      await page.addInitScript((lang) => {
        localStorage.setItem('halaqa-language-preference', lang)
        localStorage.setItem('halaqa-theme', lang === 'ar' ? 'dark' : 'light')
      }, language)
      await page.route('**/api/me', (route) =>
        route.fulfill({
          json: {
            account: {
              role: 'student',
              id: studentId,
              name: 'Synthetic Student',
              canRead: true,
              canWrite: false,
              expiresAt: null,
            },
          },
        }),
      )
      const history = chatFixture(language === 'ar')
      await page.route('**/api/assistant/chats', (route) => history.history(route))
      await page.route('**/api/messages/direct/rooms*', (route) =>
        route.fulfill({ json: { rooms: [] } }),
      )
      const homeworkRequests: string[] = []
      page.on('request', (request) => {
        if (request.url().includes('/api/homework/')) homeworkRequests.push(request.url())
      })
      let earlierHomeworkInCourse = false
      await page.route('**/api/homework/mine?*', (route) =>
        route.fulfill({
          json: {
            today: '2026-11-14',
            from: '2026-11-14',
            through: '2026-11-14',
            student: studentId,
            assignments: [
              {
                id: '40000000-0000-4000-8000-000000000002',
                courseId: earlierHomeworkInCourse
                  ? courseId
                  : '40000000-0000-4000-8000-000000000003',
                courseName: earlierHomeworkInCourse ? 'Synthetic course' : 'Other course',
                pointsEnabled: true,
                label: { en: 'Practice', ar: 'تدريب' },
                due: !earlierHomeworkInCourse,
              },
            ],
          },
        }),
      )
      let pointsEnabled = false
      let enrolled = true
      await page.route('**/api/student/attendance', (route) =>
        route.fulfill({
          json: {
            courses: [
              {
                id: courseId,
                name: 'Synthetic course',
                open: true,
                globalDefault: true,
                pointsEnabled,
                enrolled,
              },
            ],
            student: {
              studentId,
              name: 'Synthetic Student',
              group: 'Legacy',
              groupName: 'Synthetic Group',
            },
            attendance: [],
          },
        }),
      )
      await page.route('**/api/points/records?*', (route) =>
        route.fulfill({
          json: {
            records: [],
            nextBefore: null,
            summary: { pages: 0, assessments: 0, manual: 0, suggestedPage: 582 },
          },
        }),
      )
      await page.goto('/?page=app')
      const overview = page.locator('.student-overview')
      const ar = language === 'ar'
      const nav = page.locator('nav[data-student="true"]')
      const homeworkLabel = ar ? 'واجباتي' : 'My homework'
      await expect(page.locator('.student-empty')).toBeVisible()
      await expect(overview).toHaveCount(0)
      const pointsTab = nav.getByRole('button', { name: ar ? 'نقاطي' : 'My points' })
      await expect(pointsTab).toHaveCount(0)
      await expect(nav.getByRole('button', { name: homeworkLabel })).toHaveCount(0)
      await page.evaluate(() => document.fonts.ready)
      await expect(page.locator('.family-child')).toHaveCount(0)
      await page.screenshot({
        path: `.artifacts/verification/family-after/student-${testInfo.project.name}-${language}.png`,
        scale: 'css',
      })
      await testInfo.attach(`student-empty-full-${language}`, {
        body: await page.screenshot({ fullPage: true }),
        contentType: 'image/png',
      })
      await expect(page.locator('.student-empty')).toBeVisible()
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
        true,
      )
      await testInfo.attach(`student-empty-${language}`, {
        body: await page.screenshot(),
        contentType: 'image/png',
      })
      await nav.getByRole('link', { name: ar ? 'الرسائل' : 'Messages' }).click()
      await expect(page).toHaveURL(/view=messages/)
      await expect(nav.getByRole('link')).toHaveAttribute('aria-current', 'page')
      await expect(pointsTab).toHaveCount(0)
      await nav.getByRole('button', { name: ar ? 'حضوري' : 'My attendance' }).click()
      await expect(page.locator('.student-empty')).toBeVisible()
      await page.goto(`/?page=app&view=points&course=${courseId}`)
      await expect(page.locator('.student-empty')).toBeVisible()
      await expect(page).not.toHaveURL(/view=points/)

      await page.goto(`/?page=app&view=homework&course=${courseId}`)
      await expect(page.locator('.student-empty')).toBeVisible()
      await expect(page).not.toHaveURL(/view=homework/)
      expect(homeworkRequests).toEqual([])

      pointsEnabled = true
      await page.reload()
      await expect(overview).toContainText(ar ? 'لا توجد واجبات حالياً' : 'No homework assigned')
      await expect(nav.getByRole('button', { name: homeworkLabel })).toBeDisabled()
      earlierHomeworkInCourse = true
      await page.reload()
      await expect(nav.getByRole('button', { name: homeworkLabel })).toBeEnabled()
      await expect(overview.locator('.student-homework-empty')).toHaveCount(0)

      earlierHomeworkInCourse = false
      await page.reload()
      const label = language === 'ar' ? 'نقاطي' : 'My points'
      await expect(overview).toContainText(new Intl.NumberFormat(language).format(582))
      const row = overview.getByRole('button', { name: label })
      await expect(row).toHaveText(label + new Intl.NumberFormat(language).format(0))
      await testInfo.attach(`student-points-row-${language}`, {
        body: await overview.screenshot(),
        contentType: 'image/png',
      })
      await row.click({ position: { x: 8, y: 8 } })
      await expect(page.getByRole('heading', { name: label })).toBeVisible()
      await page.locator('.workspace-course-switcher summary').click()
      await expect(
        page.getByRole('button', { name: ar ? 'كل النقاط' : 'All points', exact: true }),
      ).toHaveCount(0)
      await testInfo.attach(`course-picker-${language}`, {
        body: await page.screenshot({ scale: 'css' }),
        contentType: 'image/png',
      })
      enrolled = false
      await page.goto('/?page=app&view=points&course=all')
      await expect(
        page.getByText(
          language === 'ar'
            ? 'لست مسجلاً في أي دورة حالياً.'
            : 'You are not enrolled in any courses yet.',
        ),
      ).toBeVisible()
      await expect(page.locator('.student-total, .workspace-course-switcher')).toHaveCount(0)
      await testInfo.attach(`no-enrollment-${language}`, {
        body: await page.screenshot(),
        contentType: 'image/png',
      })
    },
  )
}

for (const language of ['en', 'ar']) {
  test(
    `student calendar totals follow the selected course in ${language}`,
    { tag: ['@landscape', '@offline'] },
    async ({ page }, testInfo) => {
      const ar = language === 'ar'
      const courseName = ar ? 'الدورة التجريبية' : 'Synthetic course'
      const otherCourseName = ar ? 'دورة أخرى' : 'Other course'
      const otherCourseId = '40000000-0000-4000-8000-000000000002'
      await mockAuth(page, studentUserId)
      await page.addInitScript((lang) => {
        localStorage.setItem('halaqa-language-preference', lang)
      }, language)
      await page.route('**/api/me', (route) =>
        route.fulfill({
          json: {
            account: {
              role: 'student',
              id: studentId,
              name: 'Synthetic Student',
              canRead: true,
              canWrite: false,
              expiresAt: null,
            },
          },
        }),
      )
      await page.route('**/api/student/attendance', (route) =>
        route.fulfill({
          json: {
            courses: [
              {
                id: courseId,
                name: courseName,
                open: true,
                globalDefault: true,
                pointsEnabled: false,
              },
              { id: otherCourseId, name: otherCourseName, open: true, pointsEnabled: false },
            ],
            student: {
              studentId,
              name: ar ? 'طالب تجريبي' : 'Synthetic Student',
              group: '',
              groupName: ar ? 'مجموعة تجريبية' : 'Synthetic Group',
            },
            attendance: [
              { courseId, date: '2026-12-30', status: 'present', course: courseName },
              {
                courseId: otherCourseId,
                date: '2026-12-30',
                status: 'excused',
                course: otherCourseName,
              },
            ],
          },
        }),
      )
      const capture = async (name: string) => {
        expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
          page.viewportSize()!.width,
        )
        await testInfo.attach(`${name}-${language}`, {
          body: await page.screenshot({ scale: 'css', animations: 'disabled' }),
          contentType: 'image/png',
        })
      }

      await page.goto('/?page=app')
      const counts = page.locator('.student-counts')
      await expect(counts).toBeVisible()
      const offline = await offlineCheckpoint(page, 'signed-in')
      if (offline) await page.reload()
      const excused = counts.locator('[data-status="excused"]')
      const legend = page.locator('.student-calendar-legend')
      await expect(counts.locator('strong')).toHaveText(['1', '0'])
      await expect(counts.locator('[data-status="absent"] strong')).toHaveText('0')
      await expect(excused).toHaveCount(0)
      await expect(legend).toContainText(ar ? 'غياب مبرر' : 'Excused')
      if (!offline) await capture('zero-excused')
      await page.locator('.workspace-course-switcher summary').click()
      await page.getByRole('button', { name: otherCourseName, exact: true }).click()
      await expect(counts.locator('strong')).toHaveText(['0', '0', '1'])
      await expect(counts.locator('[data-status="present"] strong')).toHaveText('0')
      await expect(excused).toContainText(ar ? 'غياب مبرر' : 'excused')
      const markedDay = page.locator('.student-calendar-grid td').filter({
        has: page.locator('time[datetime="2026-12-30"]'),
      })
      await expect(markedDay).toHaveAccessibleName(ar ? /غياب مبرر/ : /Excused/)
      if (!offline) await capture('positive-excused')
      if (!offline) {
        await legend.evaluate((element) => {
          element.scrollIntoView({ block: 'center' })
        })
        await capture('calendar-legend')
      }
    },
  )
}

test(
  'student sees only their attendance and loses it after access is denied',
  { tag: '@landscape' },
  verifyStudentAccess,
)

async function verifyStudentAccess({ page }: { page: Page }, testInfo: TestInfo) {
  await page.setViewportSize({ width: 320, height: 568 })
  await mockAuth(
    page,
    studentUserId,
    'data:image/svg+xml,%3Csvg xmlns=%22http://www.w3.org/2000/svg%22 width=%2244%22 height=%2244%22%3E%3Crect width=%2244%22 height=%2244%22 fill=%22teal%22/%3E%3C/svg%3E',
  )
  const paths: string[] = []
  let pageReads = 0
  let denied = false
  const previous = { id: crypto.randomUUID(), name: 'First course', open: true }
  let hasGlobalCourse = false
  await page.route(`${api}/**`, async (route) => {
    if (new URL(route.request().url()).pathname.startsWith('/api/auth/')) return route.fallback()
    const req = route.request()
    const headers = cors(req.headers()['access-control-request-headers'])
    if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers })
    const path = new URL(req.url()).pathname
    paths.push(path)
    if (path === '/api/device-accounts')
      return route.fulfill({
        headers,
        json: {
          accounts: [
            {
              userId: studentUserId,
              name: 'Synthetic Student',
              identifier: 'student@example.test',
            },
          ],
        },
      })
    if (path === '/api/homework/mine')
      return route.fulfill({
        headers,
        json: {
          today: '2026-11-14',
          from: '2026-11-14',
          through: '2026-11-14',
          student: studentId,
          assignments: [
            {
              id: '40000000-0000-4000-8000-000000000002',
              courseId: hasGlobalCourse ? courseId : previous.id,
              courseName: hasGlobalCourse ? 'Synthetic course' : previous.name,
              pointsEnabled: true,
              label: { en: 'Practice', ar: 'تدريب' },
              due: false,
            },
          ],
        },
      })
    if (path === '/api/me')
      return route.fulfill({
        headers,
        json: {
          account: {
            role: 'student',
            id: studentId,
            name: 'Synthetic Student',
            canRead: true,
            canWrite: false,
            expiresAt: null,
          },
        },
      })
    if (path === '/api/points/records') {
      const params = new URL(req.url()).searchParams
      expect(params.get('scope')).toBe('self')
      expect(req.method()).toBe('GET')
      if (params.get('kind') === 'pages') pageReads++
      if (params.get('course') === courseId)
        return route.fulfill({
          headers,
          json: {
            records: [],
            nextBefore: null,
            summary: { pages: 0, assessments: 0, manual: 0, homework: 0 },
          },
        })
      const detail =
        params.get('kind') === 'manual'
          ? { points: 7, reason: 'Practice' }
          : params.get('kind') === 'cst'
            ? { sabr: 'First assessment', mark: '95' }
            : params.get('kind') === 'homework'
              ? { points: 5, label: { en: 'Practice journal', ar: 'سجل التدريب' } }
              : { pageNumber: 42 }
      return route.fulfill({
        headers,
        json: {
          records: [
            {
              id: 'one',
              studentId,
              studentName: 'Synthetic Student',
              teacherName: 'Instructor',
              date: '2026-11-14',
              ...detail,
            },
          ],
          nextBefore: null,
          summary: { pages: 1, assessments: 1, manual: 7, homework: 5, suggestedPage: 43 },
        },
      })
    }
    if (path === '/api/student/achievements' && !denied) {
      expect(req.method()).toBe('GET')
      expect(new URL(req.url()).search).toBe('')
      return route.fulfill({
        headers,
        json: {
          pages: [42],
          assessments: [{ sabr: 'First assessment', mark: '95', date: '2026-11-14' }],
        },
      })
    }
    if (path === '/api/student/attendance' && !denied)
      return route.fulfill({
        headers,
        json: {
          courses: hasGlobalCourse
            ? [
                { id: courseId, name: 'Synthetic course', open: true, globalDefault: true },
                previous,
              ]
            : [previous],
          student: {
            studentId,
            name: 'Synthetic Student',
            group: 'Legacy',
            groupName: 'Synthetic Group',
          },
          attendance: [
            {
              date: '2026-11-12',
              status: 'present',
              ...(hasGlobalCourse
                ? { courseId, course: 'Synthetic course' }
                : { courseId: previous.id, course: previous.name }),
            },
            { date: '2026-11-14', status: 'excused', courseId: previous.id, course: previous.name },
          ],
        },
      })
    return route.fulfill({ status: 403, headers, json: { error: 'Forbidden' } })
  })
  await page.goto(`${origin}/?page=app&view=history`)
  await expect(page.getByRole('heading', { name: 'My attendance' })).toBeVisible()
  await expect(page.getByRole('region', { name: 'Memorization and points' })).toContainText('43')
  await expect(page.getByRole('region', { name: 'Memorization and points' })).toContainText('322')
  const overviewReads = pageReads
  await page
    .locator('.student-overview')
    .getByRole('button', { name: /My points.*322/ })
    .press('Enter')
  await expect(page.getByRole('heading', { name: 'My points' })).toBeVisible()
  await expect(page.getByRole('tabpanel', { name: 'Pages' })).toContainText('42')
  expect(pageReads).toBe(overviewReads)
  await page
    .locator('nav[data-student=true]')
    .getByRole('button', { name: 'My attendance' })
    .click()
  await expect(page.getByRole('heading', { name: 'History & corrections' })).toHaveCount(0)
  await expect(page.getByText('Synthetic Student')).toBeVisible()
  await expect(page.locator('.student-welcome p')).toHaveText('Group Synthetic Group')
  for (const width of [320, 390, 430]) {
    await page.setViewportSize({ width, height: 844 })
    const welcome = page.locator('.student-welcome')
    await expect(welcome.locator('h1')).toContainText('Welcome, Synthetic Student')
    expect(
      await welcome
        .locator('h1, p')
        .evaluateAll((fields) => fields.every((el) => el.scrollWidth <= el.clientWidth)),
    ).toBe(true)
    expect(
      await page.locator('table').evaluate((table) => table.scrollWidth <= table.clientWidth),
    ).toBe(true)
    await expect(page.locator('.student-calendar-day').first()).toBeVisible()
  }
  await expect(page.locator('.student-counts strong')).toHaveText(['1', '0', '1'])
  await expect(page.getByText('No attendance recorded today.')).toBeVisible()
  const calendar = page.locator('.student-calendar-grid')
  await expect(
    calendar.locator('time[datetime="2026-11-14"] + span [data-status="excused"]'),
  ).toBeVisible()
  await expect(
    calendar.locator('time[datetime="2026-11-12"] + span [data-status="present"]'),
  ).toBeVisible()
  await expect(page.locator('.profile-trigger img')).toBeVisible()
  await expect
    .poll(() =>
      page
        .locator('.profile-trigger img')
        .evaluate((image) => image instanceof HTMLImageElement && image.naturalWidth),
    )
    .toBe(44)
  await page.setViewportSize({ width: 320, height: 844 })
  await openProfile(page)
  const menuBounds = await page.locator('.profile-panel').boundingBox()
  expect(menuBounds?.x).toBeGreaterThanOrEqual(0)
  expect(menuBounds ? menuBounds.x + menuBounds.width : 999).toBeLessThanOrEqual(320)
  await page.keyboard.press('Escape')
  await compactHeader(page, '.role-header')
  await expect(page.getByRole('button', { name: /Notes|Students|History|^Settings$/ })).toHaveCount(
    0,
  )
  const studentNav = page.locator('nav[data-student=true]')
  async function checkPoints(ar: boolean) {
    await studentNav.getByRole('button', { name: ar ? 'نقاطي' : 'My points' }).click()
    await expect(page.locator('tbody')).toContainText('42')
    await expect(page.locator('.student-total strong')).toHaveText('322')
    const tiles = page.locator('.student-total > div:has(> bdi)')
    await expect(tiles.locator('bdi')).toHaveText(['1 × 10', '1 × 300', '7', '5'])
    await expect(page.locator('.points-record-student')).toHaveCount(0)
    await expect(page.locator('.points form, .points input, .points .primary')).toHaveCount(0)
    const root = page.locator('html')
    await clickAccountAction(page, ar ? 'داكن' : 'Dark')
    await expect(root).toHaveAttribute('data-theme', 'dark')
    const tileBlue = (await root.getAttribute('data-palette')) === 'tile-blue'
    const darkBackground = tileBlue ? 'rgb(33, 63, 86)' : 'rgb(58, 56, 46)'
    const darkText = tileBlue ? 'rgb(240, 247, 252)' : 'rgb(245, 242, 232)'
    for (const [width, height] of [
      [1280, 800],
      [800, 360],
      [320, 640],
    ] as const) {
      await page.setViewportSize({ width, height })
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1),
      ).toBe(true)
      for (const tile of await tiles.all()) {
        await expect(tile).toHaveCSS('background-color', darkBackground)
        await expect(tile).toHaveCSS('color', darkText)
      }
      const tabs = page.getByRole('tablist')
      const total = page.locator('.student-total')
      const panel = page.getByRole('tabpanel')
      const card = await total.elementHandle()
      expect((await total.boundingBox())!.width).toBeCloseTo((await tabs.boundingBox())!.width, 0)
      const requests = paths.filter((path) => path === '/api/points/records').length
      const flashes = await page.evaluateHandle(() => {
        const loading: string[] = []
        const observer = new MutationObserver((changes) => {
          for (const change of changes)
            for (const node of change.addedNodes)
              if (/Loading…|جارٍ التحميل…/.test(node.textContent ?? ''))
                loading.push(node.textContent ?? '')
        })
        observer.observe(document.querySelector('main')!, { childList: true, subtree: true })
        return { loading, observer }
      })
      for (const [name, detail] of [
        [ar ? 'نقاط يدوية' : 'Manual points', 'Practice'],
        [ar ? 'الواجبات' : 'Homework', ar ? 'سجل التدريب' : 'Practice journal'],
        [ar ? 'سبر أوقاف' : 'Awqaf assessment', 'First assessment'],
        [ar ? 'الصفحات' : 'Pages', '42'],
      ]) {
        await tabs.getByRole('tab', { name }).click()
        await expect(panel.locator('tbody')).toContainText(detail)
        await expect(panel.locator('tbody tr')).toHaveCount(1)
        await expect(total.locator('strong')).toHaveText('322')
      }
      await studentNav.getByRole('button', { name: ar ? 'حضوري' : 'My attendance' }).click()
      await expect(page.locator('.student-overview')).toContainText('322')
      await studentNav.getByRole('button', { name: ar ? 'نقاطي' : 'My points' }).click()
      await expect(panel.locator('tbody')).toContainText('42')
      expect(
        await flashes.evaluate(({ loading, observer }) => {
          observer.disconnect()
          return loading
        }),
      ).toEqual([])
      expect(paths.filter((path) => path === '/api/points/records')).toHaveLength(requests)
      expect(await card.evaluate((element) => element.isConnected)).toBe(true)
      expect(
        (await total.boundingBox())!.y + (await total.boundingBox())!.height,
      ).toBeLessThanOrEqual((await tabs.boundingBox())!.y + 1)
      expect(
        (await tabs.boundingBox())!.y + (await tabs.boundingBox())!.height,
      ).toBeLessThanOrEqual((await panel.boundingBox())!.y + 1)
      const homework = { name: ar ? 'واجباتي' : 'My homework', exact: true }
      await expect(studentNav.getByRole('button', homework)).toBeVisible()
      await expect(page.getByRole('button', homework)).toHaveCount(1)
      const [first, second, third, fourth] = await tiles.evaluateAll((items) =>
        items.map((item) => {
          const { x, y } = item.getBoundingClientRect()
          return { x, y }
        }),
      )
      expect(first.y).toBe(second.y)
      expect(third.y).toBe(fourth.y)
      expect(third.y).toBeGreaterThan(first.y)
      expect(first.x).not.toBe(second.x)
      expect([third.x, fourth.x]).toEqual([first.x, second.x])
      const title = page.getByRole('heading', { name: ar ? 'نقاطي' : 'My points' })
      await title.evaluate((node) => node.scrollIntoView({ block: 'start', behavior: 'instant' }))
      const label = `points-${ar ? 'ar' : 'en'}-${width}`
      for (const position of height < 800 ? ['top', 'details'] : ['top']) {
        if (position === 'details')
          await page
            .locator('.points tbody')
            .evaluate((node) => node.scrollIntoView({ block: 'center', behavior: 'instant' }))
        await testInfo.attach(`${label}-${position}`, {
          body: await page.screenshot({
            scale: 'css',
            path: testInfo.outputPath(`${label}-${position}.png`),
          }),
          contentType: 'image/png',
        })
      }
    }
    await clickAccountAction(page, ar ? 'فاتح' : 'Light')
    await expect(root).toHaveAttribute('data-theme', 'light')
    for (const tile of await tiles.all()) {
      await expect(tile).toHaveCSS(
        'background-color',
        tileBlue ? 'rgb(245, 249, 252)' : 'rgb(250, 248, 239)',
      )
    }
    await page.getByRole('tab', { name: ar ? 'نقاط يدوية' : 'Manual points' }).click()
    await expect(page.locator('tbody')).toContainText('Practice')
    await page.getByRole('tab', { name: ar ? 'سبر أوقاف' : 'Awqaf assessment' }).click()
    await expect(page.locator('tbody')).toContainText('First assessment')
    await studentNav.getByRole('button', { name: ar ? 'حضوري' : 'My attendance' }).click()
  }
  await checkPoints(false)
  expect(paths).not.toContain('/api/student/achievements')
  await studentNav.getByRole('button', { name: 'Profile settings' }).click()
  await expect(page.getByRole('heading', { name: 'Profile settings' })).toBeVisible()
  await expect(page.getByRole('region', { name: 'My achievements' }).locator('strong')).toHaveText([
    '1',
    '1',
  ])
  await expect(studentNav.getByRole('button', { name: 'Profile settings' })).toHaveAttribute(
    'aria-current',
    'page',
  )
  await studentNav.getByRole('button', { name: 'My attendance' }).click()
  await expect(page.getByRole('heading', { name: 'My attendance' })).toBeVisible()
  await clickAccountAction(page, 'العربية')
  await expect(page.getByRole('heading', { name: 'حضوري' })).toBeVisible()
  await expect(page.getByRole('region', { name: 'الحفظ والنقاط' })).toContainText('43')
  await expect(page.getByRole('region', { name: 'الحفظ والنقاط' })).toContainText('322')
  await checkPoints(true)
  for (const width of [320, 390]) {
    await page.setViewportSize({ width, height: 844 })
    const welcome = page.locator('.student-welcome')
    await expect(welcome.locator('h1')).toContainText('أهلًا يا Synthetic Student')
    expect(
      await welcome
        .locator('h1, p')
        .evaluateAll((fields) => fields.every((el) => el.scrollWidth <= el.clientWidth)),
    ).toBe(true)
  }
  await expect(
    page.locator('.student-calendar-legend').getByText('حاضر', { exact: true }),
  ).toBeVisible()
  await compactHeader(page, '.role-header')
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(
    true,
  )
  await mkdir('.artifacts/verification', { recursive: true })
  await page.screenshot({
    path: '.artifacts/verification/student-attendance.png',
    fullPage: true,
  })
  hasGlobalCourse = true
  await page.evaluate(() => localStorage.setItem('halaqa-language-preference', 'en'))
  await page.goto(`${origin}/?page=app`)
  await expect(page.locator('.workspace-course-name')).toHaveText('Synthetic course')
  await expect(calendar.locator('time[datetime="2026-11-12"]')).toBeVisible()
  await expect(calendar.locator('time[datetime="2026-11-14"]')).toHaveCount(0)
  await studentNav.getByRole('button', { name: 'My points' }).click()
  await expect(page.locator('.student-total strong')).toHaveText('0')
  for (const name of ['Homework', 'Manual points', 'Awqaf assessment', 'Pages']) {
    await page.getByRole('tab', { name }).click()
    await expect(page.getByRole('tabpanel', { name })).toHaveText('No records yet.')
  }
  await page.getByLabel(/Change course/).click()
  await expect(page.getByRole('button', { name: 'All points' })).toHaveCount(0)
  await page.getByRole('button', { name: previous.name, exact: true }).click()
  await expect(page.locator('.student-total strong')).toHaveText('322')
  await expect(page.getByRole('tabpanel', { name: 'Pages' })).toContainText('42')
  await page.getByRole('tab', { name: 'Homework' }).click()
  await expect(page.getByRole('tabpanel', { name: 'Homework' })).toContainText('Practice journal')
  await page.context().setOffline(true)
  await page.getByRole('tab', { name: 'Pages' }).click()
  await expect(page.getByRole('tabpanel', { name: 'Pages' })).toContainText('42')
  await page.getByRole('tab', { name: 'Homework' }).click()
  await expect(page.getByRole('tabpanel', { name: 'Homework' })).toContainText('Practice journal')
  await expect(page.locator('.student-total strong')).toHaveText('322')
  await page.context().setOffline(false)
  await page.goto(`${origin}/?page=app`)
  await expect(page.locator('.workspace-course-name')).toHaveText('Synthetic course')
  await page.getByLabel(/Change course/).click()
  await expect(page.getByRole('button', { name: 'All courses' })).toHaveCount(0)
  await page.getByRole('button', { name: previous.name, exact: true }).click()
  await expect(calendar.locator('time[datetime="2026-11-14"]')).toBeVisible()
  denied = true
  await page.evaluate(() => window.dispatchEvent(new Event('focus')))
  await expect(page.getByRole('alert')).toBeVisible()
  await expect(calendar.locator('time[datetime="2026-11-12"]')).toHaveCount(0)
  await expect(page.getByText('Synthetic Student')).toHaveCount(0)
  expect(paths.filter((path) => path === '/api/student/attendance').length).toBeGreaterThanOrEqual(
    2,
  )
  expect(new Set(paths)).toEqual(
    new Set([
      '/api/me',
      '/api/points/records',
      '/api/student/achievements',
      '/api/student/attendance',
      '/api/device-accounts',
      '/api/homework/mine',
    ]),
  )
}

test('Settings Teachers lists imported instructors and distinguishes approved access', async ({
  page,
}, testInfo) => {
  await mockSyntheticNotebook(page)
  await page.route('**/api/admin', (route) =>
    route.fulfill({
      json: {
        accounts: [],
        teachers: [],
        students: [],
        teacherDirectory: [
          {
            teacherId,
            name: 'Synthetic approved teacher',
            groups: ['Group A'],
            approvedAccess: true,
          },
          {
            teacherId: '10000000-0000-4000-8000-000000000009',
            name: 'Synthetic imported instructor',
            groups: [],
            approvedAccess: false,
          },
        ],
      },
    }),
  )
  await page.setViewportSize({
    width: testInfo.project.name === 'mobile' ? 320 : 1280,
    height: 844,
  })
  await page.goto('/?page=app&view=settings&settingsSection=hub')
  await page.getByRole('link', { name: 'Teachers', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Teachers', exact: true })).toBeVisible()
  await expect(page).toHaveURL(/settingsSection=teachers/)
  const rows = page.locator('main tbody tr')
  await expect(rows).toHaveCount(2)
  const approved = rows.filter({ hasText: 'Synthetic approved teacher' })
  const imported = rows.filter({ hasText: 'Synthetic imported instructor' })
  await expect(approved).toContainText('Group A')
  await expect(approved).toContainText('Approved')
  await expect(imported).toContainText('No active access')
  await page.reload()
  await expect(rows).toHaveCount(2)
  await clickAccountAction(page, 'العربية')
  await expect(page.getByRole('heading', { name: 'المعلمون', exact: true })).toBeVisible()
  await expect(rows).toHaveCount(2)
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
})

test('administrator assigns roles and manages student profiles', async ({ page }, testInfo) => {
  test.setTimeout(45_000)
  await mockAuth(page, adminId)
  const posts: { path: string; body: unknown }[] = []
  const verifiedPhone = '+12025550150'
  let notebookReads = 0
  const board = {
    accounts: [
      {
        authUserId: adminId,
        email: 'admin@example.test',
        name: 'Synthetic Admin',
        role: 'administrator',
        active: true,
        expiresAt: null,
        teacherId: adminId,
        studentId: null,
      },
      {
        authUserId: teacherId,
        email: 'teacher@example.test',
        name: 'Synthetic Teacher',
        verifiedPhone,
        role: 'teacher',
        active: true,
        expiresAt: null,
        teacherId,
        studentId: null,
      },
      {
        authUserId: studentUserId,
        email: 'student@example.test',
        name: 'Synthetic Account',
        role: null,
        active: false,
        expiresAt: null,
        teacherId: null,
        studentId: null,
      },
    ],
    teachers: [{ teacherId, name: 'Synthetic Teacher', active: true }],
    students: [
      {
        studentId,
        name: 'Synthetic Student',
        firstName: 'Synthetic Student',
        lastName: '',
        group: 'Legacy A',
        groupName: 'Group A',
        active: true,
        teacherId,
      },
      {
        studentId: '20000000-0000-4000-8000-000000000002',
        name: 'أحمد محمد علي',
        firstName: 'أحمد محمد',
        lastName: 'علي',
        group: 'Legacy B',
        groupName: 'Assigned B',
        active: false,
        teacherId,
      },
      {
        studentId: '20000000-0000-4000-8000-000000000003',
        name: 'Mononym',
        firstName: 'Mononym',
        lastName: '',
        group: 'Legacy C',
        groupName: 'Assigned C',
        active: true,
        teacherId: null,
      },
    ],
  }
  await page.route(`${api}/**`, async (route) => {
    if (new URL(route.request().url()).pathname.startsWith('/api/auth/')) return route.fallback()
    const req = route.request()
    const headers = cors(req.headers()['access-control-request-headers'])
    if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers })
    const path = new URL(req.url()).pathname
    if (path === '/api/notebook') {
      notebookReads++
      return route.fulfill({
        headers,
        json: {
          teacher: {
            role: 'administrator',
            id: adminId,
            name: 'Synthetic Admin',
            canRead: true,
            canWrite: true,
            expiresAt: null,
          },
          students: [
            {
              kind: 'student',
              studentId,
              name: 'Synthetic Student',
              group: 'Group A',
              active: true,
            },
          ],
          events: [],
          courses: [{ id: courseId, name: 'Synthetic course', open: true }],
          enrollments: [
            {
              id: studentId,
              courseId,
              studentId,
              level: 'Group A',
              practical: null,
              theory: null,
              active: true,
            },
          ],
        },
      })
    }
    if (path === '/api/me')
      return route.fulfill({
        headers,
        json: {
          account: {
            role: 'administrator',
            id: adminId,
            name: 'Synthetic Admin',
            canRead: true,
            canWrite: true,
            expiresAt: null,
          },
        },
      })
    if (path === '/api/device-accounts')
      return route.fulfill({
        headers,
        json: {
          accounts: [
            { userId: adminId, name: 'Synthetic Admin', identifier: 'admin@example.test' },
          ],
        },
      })
    if (path === '/api/student/name-suggestions')
      return route.fulfill({ headers, json: { suggestions: [] } })
    if (req.method() === 'POST') {
      const body = req.postDataJSON()
      posts.push({ path, body })
      if (path === '/api/admin/students' && body.studentId === board.students[1].studentId) {
        board.students[1] = {
          ...board.students[1],
          ...body,
          name: [body.firstName, body.lastName].filter(Boolean).join(' '),
        }
      }
      if (path === '/api/admin/students')
        return route.fulfill({ headers, json: { workspaceSaved: true, revision: '2' } })
    }
    return route.fulfill({ headers, json: board })
  })
  await page.goto(`${origin}/?page=app`)
  await expect(page.getByRole('button', { name: 'Take attendance' })).toBeVisible()
  await expect(page.getByRole('heading', { name: 'Accounts' })).toHaveCount(0)
  await page.reload()
  await expect(page.getByRole('heading', { name: 'Accounts' })).toHaveCount(0)
  await page.getByRole('button', { name: 'Add student', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Add student', level: 1 })).toBeVisible()
  await expect(page.locator('form.role-editor').getByLabel('First name')).toBeVisible()
  await expect(page.getByRole('table')).toHaveCount(0)
  const navigation = page.getByRole('navigation', { name: 'Main navigation' })
  await expect(navigation.getByRole('button', { name: 'Dashboard' })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Open notebook', exact: true })).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Sort options' })).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Filter options' })).toHaveCount(0)
  await clickAccountAction(page, 'العربية')
  await expect(page.getByRole('button', { name: 'فتح الدفتر', exact: true })).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'حفظ الطالب' })).toBeVisible()
  await expect(page.getByRole('table')).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'خيارات الفرز' })).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'خيارات التصفية' })).toHaveCount(0)
  await expect(
    page
      .getByRole('navigation', { name: 'التنقل الرئيسي' })
      .getByRole('button', { name: 'الرئيسية' }),
  ).toBeVisible()
  await clickAccountAction(page, 'English')
  await page.getByRole('button', { name: 'Cancel', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Accounts' })).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Take attendance' })).toBeVisible()
  await page.getByRole('button', { name: 'Add student', exact: true }).click()
  await page.locator('form.role-editor').getByLabel('First name').fill('Synthetic Direct')
  await page.locator('form.role-editor').getByLabel('Last name').fill('Student')
  await expect(page.locator('form.role-editor').getByLabel('Level', { exact: true })).toHaveCount(0)
  await expect(page.locator('form.role-editor').getByLabel('Teacher')).toHaveCount(0)
  await page.getByRole('button', { name: 'Save student' }).click()
  await expect(page.getByRole('button', { name: 'Take attendance' })).toBeVisible()
  await expect(page.getByRole('heading', { name: 'Accounts' })).toHaveCount(0)
  expect(posts[0].path).toBe('/api/admin/students')
  expect(posts[0].body).toMatchObject({ teacherId: null })
  posts.length = 0
  await navigation.getByRole('button', { name: 'Dashboard' }).click()
  await page.reload()
  await expect(page.getByRole('button', { name: 'Take attendance' })).toBeVisible()
  await page.goto(`${origin}/?page=app&view=invalid`)
  await page.getByRole('button', { name: 'Take attendance' }).click()
  await page.getByLabel(/Change course/).click()
  await page.getByRole('button', { name: 'Synthetic course', exact: true }).click()
  await page.getByLabel(/Change course/).click()
  await page.getByRole('button', { name: 'Make default: Synthetic course', exact: true }).click()
  await expect(page.getByLabel('Attendance for Synthetic Student')).toBeVisible()
  await clickAccountAction(page, 'Settings')
  await expect(page).toHaveURL(/view=settings/)
  await expect(page.getByRole('heading', { name: 'Settings', exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Open notebook', exact: true })).toHaveCount(0)
  await navigation.getByRole('button', { name: 'Dashboard' }).click()
  await expect(page.getByRole('button', { name: 'Take attendance' })).toBeVisible()
  await navigation.getByRole('button', { name: 'Attendance' }).click()
  await expect(page.getByLabel('Attendance for Synthetic Student')).toBeVisible()
  await page.goBack()
  await expect(page.locator('.dashboard')).toBeVisible()
  await navigation.getByRole('button', { name: 'Settings' }).click()
  await page.getByRole('link', { name: 'Courses', exact: true }).click()
  await expect(page).toHaveURL(/view=courses/)
  await page.goBack()
  await navigation.getByRole('button', { name: 'Students' }).click()
  await expect(page.getByRole('heading', { name: 'Your students', exact: true })).toBeVisible()
  await page.goto(`${origin}/?page=app&view=settings&account=${teacherId}`)
  await expect(page.getByLabel('Sign-in phone number')).toHaveValue(verifiedPhone)
  await expect(page.getByLabel('Role')).toBeVisible()
  await page.reload()
  await expect(page.getByLabel('Role')).toBeVisible()
  await page.getByRole('button', { name: 'Back to students' }).click()
  await expect(page.getByText('admin@example.test')).toHaveCount(0)
  await page.goForward()
  await expect(page.getByLabel('Role')).toBeVisible()
  await page.goto(`${origin}/?page=app&view=settings&account=missing`)
  await expect(page.getByText('Account unavailable')).toBeVisible()
  expect(posts).toHaveLength(0)
  await page.goto(`${origin}/?page=app&view=settings`)
  await expect(page.getByRole('heading', { name: 'Students', exact: true })).toBeVisible()
  await page.goto(`${origin}/?page=app&view=administration`)
  await expect(page.getByRole('heading', { name: 'Students', exact: true })).toBeVisible()
  await expect(page.getByText('admin@example.test')).toHaveCount(0)
  await expect(page.getByLabel('Role').filter({ visible: true })).toHaveCount(0)
  await mkdir('.artifacts/verification', { recursive: true })
  await page.setViewportSize({ width: 320, height: 844 })
  const lastControl = page.locator('.workspace-main button:visible').last()
  await lastControl.scrollIntoViewIfNeeded()
  const controlBox = await lastControl.boundingBox()
  const navBox = await page.locator('.workspace-rail nav').boundingBox()
  expect(controlBox && navBox && controlBox.y + controlBox.height <= navBox.y).toBe(true)
  for (const language of ['en', 'ar']) {
    if (language === 'ar') await clickAccountAction(page, 'العربية')
    const boxes = await page.locator('.workspace-rail nav button').evaluateAll((buttons) =>
      buttons.map((button) => {
        const box = button.getBoundingClientRect()
        return { top: box.top, width: box.width, height: box.height }
      }),
    )
    expect(boxes).toHaveLength(5)
    for (const box of boxes) {
      expect(box.width).toBeGreaterThanOrEqual(44)
      expect(box.height).toBeGreaterThanOrEqual(44)
      expect(box.top).toBe(boxes[0].top)
    }
  }
  await clickAccountAction(page, 'English')
  await page.goto(`${origin}/?page=app&view=settings&account=${studentUserId}`)
  const account = page.locator('details').filter({ hasText: 'Synthetic Account' })
  await account.getByLabel('Role').selectOption('student')
  await expect(account.locator('select').nth(1).locator(`option[value="${studentId}"]`)).toHaveText(
    'Synthetic Student',
  )
  await account.locator('select').nth(1).selectOption(studentId)
  await account.getByRole('button', { name: 'Save account' }).click()
  await expect(page.locator('[data-workspace-toast][data-kind="success"]:visible')).toHaveText(
    'Saved.',
  )
  expect(posts[0]).toEqual({
    path: '/api/admin/accounts/grant',
    body: { role: 'student', authUserId: studentUserId, studentId, expiresAt: null },
  })
  await page.goto(`${origin}/?page=app&view=settings&account=${teacherId}`)
  const teacher = page.locator('details').filter({ hasText: 'Synthetic Teacher' })
  await expect(teacher.getByRole('button', { name: 'Confirm phone' })).toHaveCount(0)
  await expect(teacher.getByLabel('Sign-in phone number')).toHaveAttribute('readonly')
  const resetRequests: unknown[] = []
  const temporaryPassword = randomBytes(12).toString('base64url')
  await page.route('**/api/admin/accounts/reset-password-generated', async (route) => {
    resetRequests.push(route.request().postDataJSON())
    return route.fulfill({
      json: {
        loginIdentifier: verifiedPhone,
        loginMethod: 'phone',
        temporaryPassword,
      },
    })
  })
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write'])
  for (const arabic of [false, true]) {
    if (arabic) await clickAccountAction(page, 'العربية')
    await clickAccountAction(page, arabic ? 'داكن' : 'Light')
    const saveTeacher = teacher.getByRole('button', {
      name: arabic ? 'حفظ بيانات المعلم' : 'Save teacher',
    })
    const deleteLabel = arabic ? 'حذف الحساب' : 'Delete account'
    const deleteAccount = teacher.getByRole('button', { name: deleteLabel })
    for (const width of testInfo.project.name === 'mobile' ? [320, 390] : [1440]) {
      await page.setViewportSize({ width, height: 900 })
      await expect(saveTeacher).toBeVisible()
      await expect(deleteAccount).toHaveAttribute('title', deleteLabel)
      const box = await deleteAccount.boundingBox()
      expect(box?.width).toBeGreaterThanOrEqual(44)
      expect(box?.height).toBeGreaterThanOrEqual(44)
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
        true,
      )
    }
    await deleteAccount.click()
    const confirmDelete = page.getByRole('alertdialog', { name: deleteLabel })
    await expect(confirmDelete).toContainText('Synthetic Teacher')
    await confirmDelete.getByRole('button', { name: arabic ? 'إلغاء' : 'Cancel' }).click()
    await expect(confirmDelete).toHaveCount(0)
    await expect(deleteAccount).toBeFocused()
    expect(posts).toHaveLength(1)
    await teacher.screenshot({
      path: `.artifacts/verification/settings-teacher-${testInfo.project.name}-${arabic ? 'ar' : 'en'}.png`,
    })
    const reset = teacher.getByRole('button', {
      name: arabic ? 'إعادة تعيين كلمة المرور' : 'Reset password',
    })
    await expect(teacher.locator('input[type=password]')).toHaveCount(0)
    await reset.click()
    const dialog = page.getByRole('dialog', {
      name: arabic ? 'تمت إعادة تعيين كلمة المرور' : 'Password reset',
    })
    const message = dialog.getByRole('textbox')
    await expect(message).toBeVisible()
    await expect(message).toHaveAttribute('readonly')
    await expect(message).toHaveCSS('direction', arabic ? 'rtl' : 'ltr')
    const value = await message.inputValue()
    expect(value).toContain(verifiedPhone)
    expect(value).toContain(temporaryPassword)
    expect(value.split('\n')).toContain(`${origin}/?page=app`)
    for (const width of testInfo.project.name === 'mobile' ? [320, 390] : [1440]) {
      await page.setViewportSize({ width, height: 900 })
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
        true,
      )
      const box = await dialog.boundingBox()
      expect(box?.x).toBeGreaterThanOrEqual(0)
      expect(box ? box.x + box.width : Infinity).toBeLessThanOrEqual(width)
      expect(await message.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(
        true,
      )
    }
    await dialog.screenshot({
      path: `.artifacts/verification/password-reset-${testInfo.project.name}-${arabic ? 'ar' : 'en'}.png`,
    })
    const copy = dialog.getByRole('button', { name: arabic ? 'نسخ الرسالة' : 'Copy message' })
    await copy.click()
    await expect
      .poll(() =>
        page.evaluate(async () => (await navigator.clipboard.readText()).replaceAll('\r\n', '\n')),
      )
      .toBe(value)
    if (arabic) {
      await page.evaluate(() => {
        Object.defineProperty(navigator.clipboard, 'writeText', {
          configurable: true,
          value: () => Promise.reject(new DOMException('Clipboard denied', 'NotAllowedError')),
        })
      })
      await copy.click()
      await expect(dialog.getByRole('status')).toContainText('انسخها يدوياً')
      await expect(message).toBeFocused()
      expect(
        await message.evaluate((field) =>
          field instanceof HTMLTextAreaElement
            ? field.value.slice(field.selectionStart, field.selectionEnd)
            : '',
        ),
      ).toBe(value)
      await dialog.getByRole('button', { name: 'إغلاق' }).click()
    } else {
      await page.keyboard.press('Escape')
    }
    await expect(dialog).toHaveCount(0)
    await expect(reset).toBeFocused()
  }
  expect(resetRequests).toEqual([{ authUserId: teacherId }, { authUserId: teacherId }])
  await clickAccountAction(page, 'English')
  await clickAccountAction(page, 'Light')
  await expect(teacher.getByLabel('Access', { exact: true })).toHaveCount(0)
  const expires = '2099-05-18T16:00'
  await teacher.getByLabel('Name', { exact: true }).fill('Updated Synthetic Teacher')
  await teacher.getByLabel('Expires (optional)').fill(expires)
  await teacher.getByRole('button', { name: 'Save teacher' }).click()
  await expect.poll(() => posts.length).toBe(2)
  expect(posts[1]).toEqual({
    path: '/api/admin/accounts/grant',
    body: {
      role: 'teacher',
      authUserId: teacherId,
      name: 'Updated Synthetic Teacher',
      expiresAt: await page.evaluate((value) => new Date(value).toISOString(), expires),
    },
  })
  await page.getByRole('button', { name: 'Back to students' }).click()
  await expect(page.getByLabel('Role')).toHaveCount(0)
  const list = page.getByRole('region', { name: 'Student list' })
  await list.focus()
  await page.keyboard.press('Tab')
  await page.keyboard.press('Shift+Tab')
  await expect(list).toBeFocused()
  await expect(list).toHaveCSS('outline-style', 'none')
  await expect(list).not.toHaveCSS('background-color', 'rgba(0, 0, 0, 0)')
  const studentStatus = page.getByRole('combobox', { name: 'Student status' })
  const rows = list.locator('tbody tr')
  const headers = list.locator(
    'thead th > button.table-sort, thead th:not(:has(button.table-sort))',
  )
  await expect(studentStatus).toHaveValue('active')
  await expect(headers).toHaveText([
    'First name',
    'Last name',
    'Group name',
    'WhatsApp',
    'Teacher',
    'Actions',
  ])
  await expect(rows).toHaveCount(2)
  await expect(list.getByText('أحمد محمد')).toHaveCount(0)
  const search = page.getByRole('searchbox', { name: 'Find a student' })
  await expect(search).toBeVisible()
  await search.fill('synthetic stu')
  await expect(rows).toHaveCount(1)
  await expect(rows.first()).toContainText('Synthetic Student')
  await page.reload()
  await expect(search).toHaveValue('synthetic stu')
  await expect(rows).toHaveCount(1)
  await search.fill('احمد محمد')
  await expect(rows).toHaveCount(0)
  await expect(list.getByRole('status')).toHaveText('No students match your search.')
  await studentStatus.selectOption('inactive')
  await expect(page).toHaveURL(/studentStatus=inactive/)
  await expect(rows).toHaveCount(1)
  await expect(rows.first()).toContainText('أحمد محمد')
  await search.clear()
  await expect(headers).toHaveText([
    'First name',
    'Last name',
    'Group name',
    'WhatsApp',
    'Teacher',
    'Actions',
  ])
  await studentStatus.selectOption('all')
  await expect(rows).toHaveCount(3)
  await expect(
    list.locator('thead th > button.table-sort, thead th:not(:has(button.table-sort))'),
  ).toHaveText([
    'First name',
    'Last name',
    'Group name',
    'WhatsApp',
    'Teacher',
    'Status',
    'Actions',
  ])
  await expect(list.locator('th[scope="col"]')).toHaveCount(7)
  await expect(rows.nth(0).locator('td')).toHaveText([
    'Synthetic Student',
    '—',
    'Group A',
    '—',
    'Synthetic Teacher',
    'Active',
    '',
  ])
  await expect(rows.nth(1).locator('td')).toHaveText([
    'أحمد محمد',
    'علي',
    'Assigned B',
    '—',
    'Synthetic Teacher',
    'Inactive',
    '',
  ])
  await expect(rows.nth(2).locator('td')).toHaveText([
    'Mononym',
    '—',
    'Assigned C',
    '—',
    'Unassigned',
    'Active',
    '',
  ])
  await rows.nth(2).getByRole('button', { name: 'Edit' }).click()
  await expect(page.locator('form.role-editor').getByLabel('Teacher')).toHaveCount(0)
  await page.getByRole('button', { name: 'Save student' }).click()
  await expect.poll(() => posts.length).toBe(3)
  expect(posts.at(-1)?.body).toMatchObject({ teacherId: null })
  posts.pop()
  await page.screenshot({
    path: `.artifacts/verification/student-table-${testInfo.project.name}.png`,
    fullPage: true,
  })
  await rows.nth(1).getByRole('button', { name: 'Edit' }).click()
  await expect(page.locator('form.role-editor').getByLabel('First name')).toHaveValue('أحمد محمد')
  await expect(page.locator('form.role-editor').getByLabel('Last name')).toHaveValue('علي')
  await page.locator('form.role-editor').getByLabel('Last name').fill('خالد')
  await page.getByLabel('Phone number: Unspecified').fill('+963 123')
  await page.locator('form.role-editor').getByLabel('Location').fill('Area')
  await page.locator('form.role-editor').getByLabel('Birth year').fill('2000')
  await page.getByRole('button', { name: 'Save student' }).click()
  await expect.poll(() => posts.length).toBe(3)
  expect(posts[2]).toEqual({
    path: '/api/admin/students',
    body: {
      studentId: '20000000-0000-4000-8000-000000000002',
      updateOnly: true,
      firstName: 'أحمد محمد',
      lastName: 'خالد',
      group: 'Legacy B',
      active: false,
      teacherId,
      whatsapp: '+963 123',
      location: 'Area',
      birthYear: 2000,
    },
  })
  posts.pop()
  await rows.nth(1).getByRole('button', { name: 'Edit' }).click()
  await expect(page.locator('form.role-editor').getByLabel('First name')).toHaveValue('أحمد محمد')
  await expect(page.locator('form.role-editor').getByLabel('Last name')).toHaveValue('خالد')
  await expect(page.getByLabel('Phone number: Unspecified')).toHaveValue('+963 123')
  await expect(page.locator('form.role-editor').getByLabel('Location')).toHaveValue('Area')
  await expect(page.locator('form.role-editor').getByLabel('Birth year')).toHaveValue('2000')
  if (testInfo.project.name === 'mobile') {
    await page.setViewportSize({ width: 320, height: 844 })
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(
      true,
    )
  }
  await page.locator('form.role-editor').screenshot({
    path: `.artifacts/verification/student-profile-${testInfo.project.name}-en.png`,
  })
  await clickAccountAction(page, 'العربية')
  await expect(page.locator('form.role-editor').getByLabel('سنة الميلاد')).toHaveValue('2000')
  await expect(page.locator('form.role-editor').getByLabel('سنة الميلاد')).toHaveAttribute(
    'inputmode',
    'numeric',
  )
  await page.locator('form.role-editor').screenshot({
    path: `.artifacts/verification/student-profile-${testInfo.project.name}-ar.png`,
  })
  await clickAccountAction(page, 'English')
  await page.getByRole('button', { name: 'Cancel', exact: true }).click()
  await page.setViewportSize({ width: 320, height: 844 })
  for (const width of [320, 390, 430]) {
    await page.setViewportSize({ width, height: 844 })
    expect(await list.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true)
    await expect(rows.nth(0).getByRole('button', { name: 'Edit' })).toBeVisible()
  }
  await clickAccountAction(page, 'العربية')
  await expect(
    page.locator('thead th > button.table-sort, thead th:not(:has(button.table-sort))'),
  ).toHaveText([
    'الاسم الأول',
    'اسم العائلة',
    'اسم المجموعة',
    'واتساب',
    'المعلم',
    'الحالة',
    'الإجراءات',
  ])
  await page.setViewportSize({ width: 320, height: 844 })
  const arabicSearch = page.getByRole('searchbox', { name: 'ابحث عن طالب' })
  await expect(arabicSearch).toBeVisible()
  await arabicSearch.fill('محمد خالد')
  const arabicRows = page.getByRole('region', { name: 'قائمة الطلاب' }).locator('tbody tr')
  await expect(arabicRows).toHaveCount(1)
  await expect(arabicRows.first()).toContainText('خالد')
  await arabicSearch.clear()
  await expect(arabicRows).toHaveCount(3)
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(
    true,
  )
  await page.screenshot({
    path: `.artifacts/verification/student-table-ar-${testInfo.project.name}.png`,
    fullPage: true,
  })
  await clickAccountAction(page, 'English')
  await page.getByRole('button', { name: 'Add student' }).click()
  await page.locator('form.role-editor').getByLabel('First name').fill('Synthetic New')
  await expect(list).toHaveCount(0)
  await page.locator('form.role-editor').getByLabel('Last name').fill('Student')
  await expect(page.locator('form.role-editor').getByLabel('Level', { exact: true })).toHaveCount(0)
  await expect(page.locator('form.role-editor').getByLabel('Teacher')).toHaveCount(0)
  await page.getByRole('button', { name: 'Save student' }).click()
  await expect.poll(() => posts.length).toBe(3)
  expect(posts[2].path).toBe('/api/admin/students')
  expect(posts[2].body).toEqual({
    studentId: expect.stringMatching(/^[0-9a-f-]{36}$/),
    firstName: 'Synthetic New',
    lastName: 'Student',
    group: '',
    teacherId: null,
    active: true,
    whatsapp: null,
    location: null,
    birthYear: null,
  })
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(
    true,
  )
  await mkdir('.artifacts/verification', { recursive: true })
  await page.screenshot({ path: '.artifacts/verification/role-administration.png', fullPage: true })
  await utilityIcon(page, 'Sign out')
  await utilityIcon(page, 'Refresh')
  for (const width of [320, 390, 844]) {
    await page.setViewportSize({ width, height: 844 })
    await compactHeader(page, '.role-header')
  }
  await clickAccountAction(page, 'العربية')
  for (const width of [320, 390, 844]) {
    await page.setViewportSize({ width, height: 844 })
    await compactHeader(page, '.role-header')
  }
  await expect(page.getByRole('button', { name: 'فتح الدفتر', exact: true })).toHaveCount(0)
  await page.screenshot({
    path: '.artifacts/verification/compact-role-header-ar.png',
    fullPage: true,
  })
  await clickAccountAction(page, 'English')
  await navigation.getByRole('button', { name: 'Dashboard' }).click()
  await expect(page.locator('.workspace')).toBeVisible()
  await page.getByRole('button', { name: 'Students', exact: true }).click()
  await openProfile(page)
  await expect(
    page.locator('.profile-panel').getByRole('button', { name: 'Settings', exact: true }),
  ).toHaveCount(0)
  await expect(navigation.getByRole('button', { name: 'Settings', exact: true })).toBeVisible()
  await page.keyboard.press('Escape')
  await utilityIcon(page, 'Sign out')
  await utilityIcon(page, 'العربية')
  for (const width of [320, 390, 844]) {
    await page.setViewportSize({ width, height: 844 })
    await compactHeader(page, '.workspace-topline')
  }
  const refresh = await utilityIcon(page, 'Refresh')
  await expect(refresh).toBeEnabled()
  const readsBeforeRefresh = notebookReads
  await refresh.click()
  await expect.poll(() => notebookReads).toBeGreaterThan(readsBeforeRefresh)
  await utilityIcon(page, 'Open student')
  await clickAccountAction(page, 'العربية')
  await openProfile(page)
  await expect(
    page.locator('.profile-panel').getByRole('button', { name: 'إعدادات الملف الشخصي' }),
  ).toBeVisible()
  await page.keyboard.press('Escape')
  await utilityIcon(page, 'تسجيل الخروج')
  await utilityIcon(page, 'تحديث')
  await utilityIcon(page, 'فتح الطالب')
  for (const width of [320, 390, 844]) {
    await page.setViewportSize({ width, height: 844 })
    await compactHeader(page, '.workspace-topline')
  }
  await page.screenshot({ path: '.artifacts/verification/utility-icons-ar.png', fullPage: true })
  await clickAccountAction(page, 'English')
  const openStudent = await utilityIcon(page, 'Open student')
  await openStudent.focus()
  await page.keyboard.press('Enter')
  await expect(page).toHaveURL(new RegExp(`student=${studentId}`))
  await expect(page.getByRole('heading', { name: 'Student information' })).toBeVisible()
  await page.getByRole('button', { name: 'Edit student', exact: true }).click()
  await expect(page).toHaveURL(/view=edit-student/)
  await expect(page.locator('form.role-editor').getByLabel('First name')).toHaveValue(
    'Synthetic Student',
  )
  await page.reload()
  await expect(page.locator('form.role-editor').getByLabel('First name')).toHaveValue(
    'Synthetic Student',
  )
  await expect(page.locator('form.role-editor').getByLabel('Level', { exact: true })).toHaveCount(0)
  await expect(page.locator('form.role-editor').getByLabel('Teacher')).toHaveCount(0)
  const savedStudent = page.waitForResponse(
    (response) =>
      response.url().endsWith('/api/admin/students') && response.request().method() === 'POST',
  )
  await page.getByRole('button', { name: 'Save student' }).click()
  await savedStudent
  expect(posts.pop()).toMatchObject({
    path: '/api/admin/students',
    body: { studentId, teacherId, updateOnly: true },
  })
  await expect(page.getByRole('heading', { name: 'Student information' })).toBeVisible()
  await page.getByRole('button', { name: 'Edit student', exact: true }).click()
  await page.getByRole('button', { name: 'Back to student' }).click()
  await expect(page.getByRole('heading', { name: 'Student information' })).toBeVisible()
  await page.goto(`${origin}/?page=app&view=settings&student=missing`)
  await expect(page.getByText('Student unavailable')).toBeVisible()
  await expect(page.locator('form.role-editor')).toHaveCount(0)
  await page.goto(`${origin}/?page=app&view=student&student=${studentId}&course=${courseId}`)
  await page.getByRole('button', { name: 'Take attendance' }).click()
  await expect(page.getByLabel('Attendance for Synthetic Student')).toBeVisible()
  await clickAccountAction(page, 'Settings')
  await expect(page.getByRole('heading', { name: 'Settings', exact: true })).toBeVisible()
  const deleteRequests: unknown[] = []
  await page.route('**/api/admin/accounts/delete', async (route) => {
    deleteRequests.push(route.request().postDataJSON())
    board.accounts = board.accounts.filter((entry) => entry.authUserId !== teacherId)
    return route.fulfill({ json: board })
  })
  await page.goto(`${origin}/?page=app&view=settings&account=${teacherId}`)
  await page.getByRole('button', { name: 'Delete account' }).click()
  await page.getByRole('alertdialog').getByRole('button', { name: 'Delete account' }).click()
  await expect(page).not.toHaveURL(/account=/)
  await expect(teacher).toHaveCount(0)
  expect(deleteRequests).toEqual([{ authUserId: teacherId }])
  await expect(page.getByRole('region', { name: 'Student list' })).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(
    true,
  )
  expect(posts).toHaveLength(3)
})

for (const language of ['en', 'ar']) {
  test(
    `guardian reviews linked children in ${language}`,
    { tag: ['@landscape', '@offline'] },
    async ({ page }, testInfo) => {
      const ar = language === 'ar'
      await mockAuth(page, studentUserId)
      await page.addInitScript((lang) => {
        localStorage.setItem('halaqa-language-preference', lang)
      }, language)
      const today = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Damascus' }).format(
        new Date(),
      )
      const children = [
        ar ? 'أحمد خالد' : 'Ahmad Khaled',
        ar ? 'عمر خالد' : 'Omar Khaled',
        ar ? 'يوسف خالد' : 'Yusuf Khaled',
      ].map((name, i) => ({
        student: {
          studentId: crypto.randomUUID(),
          name,
          group: '',
          groupName: ar
            ? ['حلقة النور', 'حلقة الفجر', 'حلقة الإحسان'][i]
            : ['Al Noor', 'Al Fajr', 'Al Ihsan'][i],
        },
        attendance:
          i === 2
            ? []
            : [
                {
                  date: today,
                  status: i ? 'absent' : 'present',
                  course: ar ? 'القرآن الكريم' : 'Quran',
                  courseId,
                  enrollmentId: crypto.randomUUID(),
                },
              ],
      }))
      await page.route('**/api/me', (route) =>
        route.fulfill({
          json: {
            account: {
              role: 'student',
              id: studentUserId,
              guardian: true,
              name: 'Guardian',
              canRead: true,
              canWrite: false,
              expiresAt: null,
            },
          },
        }),
      )
      let fail = false
      await page.route('**/api/student/attendance', (route) =>
        fail ? route.abort() : route.fulfill({ json: { children } }),
      )
      await page.goto('/?page=app')
      const cards = page.locator('.family-child')
      await expect(cards).toHaveCount(3)
      await expect(cards.last()).toContainText(ar ? 'لم يُسجَّل' : 'No attendance recorded')
      const capture = async (name: string) => {
        await page.evaluate(() => document.fonts.ready)
        expect(
          await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1),
        ).toBe(true)
        await page.screenshot({
          path: `.artifacts/verification/family-after/${name}-${testInfo.project.name}-${language}.png`,
          scale: 'css',
          animations: 'disabled',
        })
      }
      await capture('children')
      if (testInfo.project.name === 'mobile-landscape') {
        await cards.last().scrollIntoViewIfNeeded()
        await capture('more')
      }
      await cards.first().focus()
      await page.keyboard.press('Enter')
      const picker = page.getByRole('combobox', { name: ar ? 'الطالب' : 'Student' })
      await expect(picker).toHaveValue(children[0].student.studentId)
      await expect(page.locator('.student-counts strong')).toHaveText(['1', '0', '0'])
      await picker.selectOption(children[1].student.studentId)
      await expect(page.locator('.student-counts strong')).toHaveText(['0', '1', '0'])
      await capture('detail')
      if (testInfo.project.name === 'mobile-landscape') {
        await page.locator('.student-history').scrollIntoViewIfNeeded()
        await capture('history')
      }
      await page.reload()
      await expect(picker).toHaveValue(children[1].student.studentId)
      await page.getByRole('button', { name: ar ? 'أبنائي' : 'My children', exact: true }).click()
      await cards.last().click({ position: { x: 9, y: 12 } })
      await expect(page.locator('.student-empty')).toBeVisible()
      await page.goBack()
      await expect(cards).toHaveCount(3)
      fail = true
      await page.getByRole('button', { name: ar ? 'تحديث' : 'Refresh', exact: true }).click()
      await expect(cards).toHaveCount(0)
      fail = false
      await page.getByRole('button', { name: ar ? 'تحديث' : 'Refresh', exact: true }).click()
      await expect(cards).toHaveCount(3)
    },
  )
}
for (const language of ['en', 'ar']) {
  test(
    'student lifetime achievements in ' + language,
    { tag: ['@landscape', '@offline'] },
    async ({ page }, info) => {
      await mockAuth(page, studentUserId)
      await page.addInitScript(
        (lang) => localStorage.setItem('halaqa-language-preference', lang),
        language,
      )
      await page.route('**/api/me', (r) =>
        r.fulfill({
          json: {
            account: {
              invitationProfile: {
                verifiedPhone: '+12025550101',
                phone: null,
                requiresSetup: false,
                hasPassword: false,
              },
              role: 'student',
              id: studentId,
              name: 'Synthetic Student',
              canRead: true,
              canWrite: false,
              expiresAt: null,
            },
          },
        }),
      )
      await page.route('**/api/student/attendance', (route) =>
        route.fulfill({
          json: {
            student: { studentId, name: 'Synthetic Student', group: '' },
            courses: [{ id: courseId, name: 'Synthetic course', open: true, pointsEnabled: false }],
            attendance: [],
          },
        }),
      )
      await page.route('**/api/student/achievements', (r) =>
        r.fulfill({
          json: {
            pages: [1, 2, 3, 590],
            assessments: [{ date: '2026-03-05', sabr: 'الجزء الأول', mark: '95' }],
          },
        }),
      )
      await page.goto('/?page=app&view=profile')
      await expect(page.locator('#profile-appearance-title')).toBeVisible()
      await page.evaluate(() => document.fonts.ready)
      const shot = async (label: string) =>
        page.screenshot({
          path: `.artifacts/verification/achievements/${label}-${info.project.name}-${language}.png`,
          scale: 'css',
        })
      const region = page.locator('.achievements')
      const buttons = region.getByRole('button')
      await expect(buttons).toHaveCount(2)
      await shot('after')
      await page
        .locator('#profile-appearance-title')
        .evaluate((el) =>
          el.closest('form')?.nextElementSibling?.scrollIntoView({ block: 'center' }),
        )
      await shot('card')
      await expect(buttons.first()).toContainText(language === 'ar' ? '٤' : '4')
      await buttons.first().locator('svg').first().click()
      await expect(region.getByRole('listitem')).toHaveCount(2)
      await expect(region).toContainText(language === 'ar' ? 'من ١ إلى ٣' : '1–3')
      await expect(region).toContainText(language === 'ar' ? '٥٩٠' : '590')
      await region.getByRole('list').evaluate((el) => el.scrollIntoView({ block: 'center' }))
      await shot('pages')
      await buttons.last().focus()
      await page.keyboard.press('Enter')
      await expect(region.getByRole('list')).toContainText('95')
      await region.getByRole('list').evaluate((el) => el.scrollIntoView({ block: 'center' }))
      await shot('awqaf')
      if (await offlineCheckpoint(page, 'signed-in')) {
        await page.reload()
        await expect(page.getByRole('main').getByRole('status')).toContainText(
          language === 'ar' ? 'لفتح هذه الصفحة' : 'to open this page',
        )
        await expect(region).toHaveCount(0)
        await reconnect(page)
        await expect(buttons).toHaveCount(2)
        await buttons.last().click()
        await expect(region.getByRole('list')).toContainText('95')
      }
      await buttons.last().click({ position: { x: 6, y: 6 } })
      await expect(region.getByRole('list')).toHaveCount(0)
      await page.route('**/api/student/achievements', (r) =>
        r.fulfill({ json: { pages: [], assessments: [] } }),
      )
      await page.reload()
      await expect(region.locator('strong')).toHaveCount(2)
      await expect(buttons).toHaveCount(0)
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
        true,
      )
    },
  )
}
