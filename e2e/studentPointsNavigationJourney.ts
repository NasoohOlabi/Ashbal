import { expect, type Locator, type Page, type TestInfo } from '@playwright/test'
import { chatFixture } from './assistantHistory'
import { openProfile } from './profileActions'
import { courseId, mockSyntheticNotebook } from './syntheticNotebook'

const enabledCourse = { id: courseId, open: true, globalDefault: true }
const disabledCourse = {
  id: '40000000-0000-4000-8000-000000000022',
  open: true,
  pointsEnabled: false,
}
const unenrolledCourse = { id: '40000000-0000-4000-8000-000000000023', open: true, enrolled: false }

async function mockStudentPoints(
  page: Page,
  language: 'en' | 'ar',
  beforeRead = Promise.resolve(),
) {
  const ar = language === 'ar'
  const t = (en: string, arabic: string) => (ar ? arabic : en)
  const enabled = { ...enabledCourse, name: t('Morning course', 'الدورة الصباحية') }
  const disabled = { ...disabledCourse, name: t('Evening course', 'الدورة المسائية') }
  const student = {
    role: 'student',
    id: '20000000-0000-4000-8000-000000000001',
    name: t('Synthetic Student', 'طالب تجريبي'),
    canRead: true,
    canWrite: false,
    expiresAt: null,
  }
  const login = crypto.randomUUID()
  await mockSyntheticNotebook(page, { seedDefaultCourse: false, userId: login })
  await page.addInitScript(
    (value) => localStorage.setItem('halaqa-language-preference', value),
    language,
  )
  await page.route('**/api/me', (route) => route.fulfill({ json: { account: student } }))
  await page.route('**/api/student/achievements', (route) =>
    route.fulfill({ json: { pages: [1, 2], assessments: [] } }),
  )
  const courses = [enabled, disabled, { ...unenrolledCourse, name: 'Unenrolled course' }]
  let attendanceReads = 0
  await page.route('**/api/student/attendance', async (route) => {
    attendanceReads += 1
    await beforeRead
    return route.fulfill({
      json: {
        courses,
        student: { studentId: student.id, name: student.name, group: '' },
        attendance: [],
      },
    })
  })
  const chats = chatFixture(ar)
  await page.route('**/api/assistant/chats', (route) => chats.history(route))
  await page.route('**/api/messages/direct/rooms*', (route) =>
    route.fulfill({ json: { rooms: [] } }),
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
  await page.route('**/api/homework/mine?*', async (route) => {
    const today = '2026-11-14'
    await route.fulfill({
      json: {
        today,
        from: today,
        through: today,
        student: student.id,
        assignments: [
          {
            id: crypto.randomUUID(),
            courseId: enabled.id,
            courseName: enabled.name,
            pointsEnabled: true,
            label: { en: 'Reading', ar: 'قراءة' },
            due: false,
          },
        ],
      },
    })
  })
  return { student, enabled, disabled, t, login, courses, attendanceReads: () => attendanceReads }
}

export async function verifyStudentPointsNavigation(
  page: Page,
  info: TestInfo,
  language: 'en' | 'ar',
) {
  const { student, enabled, disabled, t, attendanceReads } = await mockStudentPoints(page, language)
  const nav = page.locator('nav[data-student="true"]')
  const attendance = nav.getByRole('button', { name: t('My attendance', 'حضوري'), exact: true })
  const profileName = t('Profile settings', 'إعدادات الملف الشخصي')
  const profile = nav.getByRole('button', { name: profileName, exact: true })
  const messages = nav.getByRole('link', { name: t('Messages', 'الرسائل'), exact: true })
  const pointsName = t('My points', 'نقاطي')
  const points = nav.getByRole('button', { name: pointsName, exact: true })
  const homework = nav.getByRole('button', { name: t('My homework', 'واجباتي'), exact: true })
  const tabs = nav.locator(':scope > :is(button,a)')
  const tabPositions = () =>
    tabs.evaluateAll((items) =>
      items.map((item) => {
        const { x, y, width, height } = item.getBoundingClientRect()
        // A weight change can wrap the same label differently on another OS.
        return [x, y, width, height, Number(getComputedStyle(item).fontWeight)]
      }),
    )

  async function capture(name: string) {
    await page.evaluate(() => document.fonts.ready)
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      page.viewportSize()!.width + 1,
    )
    if (info.project.name === 'mobile') {
      const copy = page.locator('.copy-view-link > button:visible').first()
      if (await copy.isVisible()) {
        const bounds = (await copy.boundingBox())!
        expect(bounds.y + bounds.height).toBeLessThanOrEqual((await nav.boundingBox())!.y)
      }
    }
    await info.attach(`${name}-${language}`, {
      body: await page.screenshot({ scale: 'css', animations: 'disabled' }),
      contentType: 'image/png',
    })
  }
  async function expectActive(active: Locator) {
    await expect(active).toHaveAttribute('aria-current', 'page')
    await expect(nav.locator('[aria-current="page"]')).toHaveCount(1)
  }
  let disabledPositions: number[][] = []
  async function expectDisabled(active: Locator, image?: string) {
    await expectActive(active)
    if (image) await capture(image)
    await expect(points).toHaveCount(0)
    await expect(homework).toHaveCount(0)
    await expect(tabs).toHaveCount(3)
    if (disabledPositions.length) await expect.poll(tabPositions).toEqual(disabledPositions)
  }

  await page.goto(`/?page=app&course=${disabled.id}`)
  await expect(page.getByRole('main').getByText(student.name)).toBeVisible()
  await expectDisabled(attendance, 'disabled-attendance')
  disabledPositions = await tabPositions()
  await profile.click()
  await expectDisabled(profile, 'disabled-profile-from-attendance')
  await attendance.click()
  await expect(page).toHaveURL(new RegExp(`course=${disabled.id}`))
  await expectDisabled(attendance)
  await messages.click()
  await expectDisabled(messages, 'disabled-messages')
  await expect(page).not.toHaveURL(/course=/)
  await openProfile(page)
  await page
    .locator('.profile-panel')
    .getByRole('button', { name: profileName, exact: true })
    .click()
  await expectDisabled(profile, 'disabled-profile-from-messages')
  await expect(page).toHaveURL(new RegExp(`course=${disabled.id}`))
  await page.goBack()
  await expectDisabled(messages)
  await page.goForward()
  await expectDisabled(profile)
  await messages.click()
  await expectDisabled(messages)
  expect(attendanceReads()).toBe(1)

  await profile.click()
  await expect(page).toHaveURL(new RegExp(`course=${disabled.id}`))
  await page.reload()
  await expectDisabled(profile)
  await attendance.click()
  await expect(page).toHaveURL(new RegExp(`course=${disabled.id}`))
  const changeCourse = page.getByLabel(t('Change course', 'تغيير الدورة'))
  const menu = page.locator('.workspace-course-menu')
  const selectCourse = async (name: string) => {
    await changeCourse.click()
    await menu.getByRole('button', { name, exact: true }).click()
  }
  await selectCourse(enabled.name)
  await expect(homework).toBeEnabled()
  await capture('enabled-attendance')
  const enabledPositions = await tabPositions()
  async function expectEnabled(active: Locator) {
    await expectActive(active)
    await expect(homework).toBeEnabled()
    await expect(points).toBeEnabled()
    await expect(tabs).toHaveCount(5)
    await expect.poll(tabPositions).toEqual(enabledPositions)
  }
  await expectEnabled(attendance)
  await messages.click()
  await expectEnabled(messages)
  await capture('enabled-messages')
  await profile.click()
  await expectEnabled(profile)
  await capture('enabled-profile')
  await homework.click()
  await expectEnabled(homework)
  await expect(page).toHaveURL(new RegExp(`course=${enabled.id}`))
  await messages.click()
  await expectEnabled(messages)
  await points.click()
  await expectEnabled(points)
  await expect(page.getByRole('heading', { name: pointsName, exact: true })).toBeVisible()
  await attendance.click()
  await selectCourse(disabled.name)
  await profile.click()
  await expectDisabled(profile)
}

export async function verifyUnresolvedStudentPoints(page: Page) {
  const release = Promise.withResolvers<void>()
  const { login, disabled, courses } = await mockStudentPoints(page, 'en', release.promise)
  const nav = page.locator('nav[data-student="true"]')
  const points = nav.getByRole('button', { name: 'My points', exact: true })
  const profile = nav.getByRole('button', { name: 'Profile settings', exact: true })
  try {
    await page.goto('/?page=app&view=profile')
    await expect(profile).toHaveAttribute('aria-current', 'page')
    await expect(points).toHaveCount(0)
    await expect(nav.getByRole('button', { name: 'My homework' })).toHaveCount(0)
    release.resolve()
    // The global default is enrolled and uses the legacy missing flag.
    await expect(points).toBeVisible()
    const original = courses[0]
    courses[0] = { ...courses[0], pointsEnabled: false }
    await page.evaluate(() => window.dispatchEvent(new Event('focus')))
    await expect(points).toHaveCount(0)
    await expect(profile).toHaveAttribute('aria-current', 'page')
    courses[0] = original
  } finally {
    release.resolve()
  }

  for (const id of [unenrolledCourse.id, crypto.randomUUID()]) {
    await page.goto(`/?page=app&view=profile&course=${id}`)
    await expect(profile).toHaveAttribute('aria-current', 'page')
    await expect(points).toHaveCount(0)
    await expect(page).toHaveURL(new RegExp(`course=${id}`))
  }

  const key = `halaqa-course:${login}`
  await page.evaluate(({ key, id }) => localStorage.setItem(key, JSON.stringify(id)), {
    key,
    id: disabled.id,
  })
  await page.goto('/?page=app&view=profile')
  await expect(profile).toHaveAttribute('aria-current', 'page')
  await expect(points).toHaveCount(0)
  await nav.getByRole('button', { name: 'My attendance', exact: true }).click()
  await expect(page).toHaveURL(new RegExp(`course=${disabled.id}`))
  expect(await page.evaluate((key) => localStorage.getItem(key), key)).toBe(
    JSON.stringify(disabled.id),
  )

  courses.splice(0, courses.length)
  await page.evaluate(() => window.dispatchEvent(new Event('focus')))
  await expect(page.getByRole('status')).toContainText('You are not enrolled')
  await expect(points).toHaveCount(0)
}
