import { offlineCheckpoint, reconnect } from './offlineCheckpoint'
import { openCourseSettings } from './courseSettings'
import { expect, test } from '@playwright/test'
import { compactHeader } from './headerLayout'
import { courseDefaultSchema } from '../shared/neon'

const account = '10000000-0000-4000-8000-000000000001'
const otherAccount = '10000000-0000-4000-8000-000000000002'
const first = '30000000-0000-4000-8000-000000000001'
const second = '30000000-0000-4000-8000-000000000002'
const third = '30000000-0000-4000-8000-000000000004'
const arabicCourse = '30000000-0000-4000-8000-000000000006'
const branded = 'أشبال ٥'
const brandedNumber = '\u0665'
const longName = 'A very long course name that should fit safely on a narrow phone screen'
const arabicName = 'دورة تلاوة القرآن الكريم وحفظه'

test.use({ trace: 'off' })
test(
  'remembers a validated course per account and keeps the header compact',
  { tag: '@offline' },
  async ({ page }) => {
    let userId = account
    let globalCourse: string | null = null
    const teacher = {
      role: 'administrator',
      id: account,
      name: 'Admin',
      canRead: true,
      canWrite: true,
      expiresAt: null,
    }
    await page.route('**/api/auth/**', async (route) => {
      const now = new Date().toISOString()
      await route.fulfill({
        json: {
          user: {
            id: userId,
            name: 'Admin',
            email: 'admin@example.test',
            emailVerified: true,
            createdAt: now,
            updatedAt: now,
          },
          session: {
            id: 'session',
            userId,
            token: 'synthetic',
            expiresAt: new Date(Date.now() + 3600000).toISOString(),
            createdAt: now,
            updatedAt: now,
          },
        },
      })
    })
    await page.route('**/api/**', async (route) => {
      const path = new URL(route.request().url()).pathname
      if (path.startsWith('/api/auth/')) return route.fallback()
      if (path === '/api/me') return route.fulfill({ json: { account: teacher } })
      if (path === '/api/homework/notifications')
        return route.fulfill({ json: { rows: [], next: null, unread: 0, outstanding: 0 } })
      if (path === '/api/admin')
        return route.fulfill({ json: { accounts: [], teachers: [], students: [] } })
      if (path === '/api/admin/courses/default') {
        expect(route.request().method()).toBe('POST')
        globalCourse = courseDefaultSchema.parse(route.request().postDataJSON()).courseId
        return route.fulfill({ json: { courseId: globalCourse } })
      }
      return route.fulfill({
        json: {
          teacher,
          students: [],
          courses: [
            { id: first, name: branded, open: true },
            { id: second, name: longName, open: true },
            { id: third, name: '\u0648\u0627\u0631\u062a\u0642 5', open: true },
            { id: '30000000-0000-4000-8000-000000000005', name: 'Tajweed', open: true },
            { id: arabicCourse, name: arabicName, open: true },
          ].map((course) => ({ ...course, globalDefault: course.id === globalCourse })),
          enrollments: [],
          events: [],
        },
      })
    })
    await page.goto('/?page=app')
    const switcher = page.getByLabel(/Change course/)
    const label = page.locator('.workspace-course-name')
    await openCourseSettings(page)
    const global = page.getByLabel('Global default', { exact: true })
    const personal = page.getByLabel('My default', { exact: true })
    await expect(global).toHaveValue('')
    await expect(personal).toHaveValue('')
    const savedGlobal = page.waitForResponse('**/api/admin/courses/default')
    await global.selectOption(second)
    expect(await (await savedGlobal).json()).toEqual({ courseId: second })
    await page.goto('/?page=app')
    await expect(label).toHaveText(longName)
    await switcher.click()
    await page.getByRole('button', { name: branded, exact: true }).click()
    await expect(label).toHaveText(brandedNumber)
    await expect(switcher).toHaveAccessibleDescription(branded)
    await expect(page).toHaveURL(new RegExp(`course=${first}`))
    await switcher.click()
    await page.getByRole('button', { name: `Make default: ${branded}`, exact: true }).click()
    await page.goto(`/?page=app&tab=attendance&course=${second}`)
    await expect(label).toHaveText(longName)
    await expect(switcher).toHaveAccessibleDescription(longName)
    await page.getByRole('button', { name: 'Students', exact: true }).click()
    await expect(page).toHaveURL(new RegExp(`course=${second}`))
    await page.getByRole('button', { name: 'Attendance', exact: true }).click()
    await expect(page).toHaveURL(new RegExp(`course=${second}`))
    await switcher.click()
    await expect(page.getByRole('button', { name: longName, exact: true })).toBeVisible()
    await page.getByRole('button', { name: 'Previous / no course', exact: true }).click()
    await expect(switcher).toBeFocused()
    await page.getByRole('button', { name: 'Dashboard', exact: true }).click()
    await expect(page).toHaveURL(/course=none/)
    await page.goto('/?page=app')
    await expect(label).toHaveText(brandedNumber)
    await page.goto(`/?page=app&tab=roster&course=all`)
    await switcher.click()
    await expect(page.getByRole('button', { name: 'All students', exact: true })).toBeVisible()
    await page.getByRole('button', { name: longName, exact: true }).click()
    await expect(page).toHaveURL(new RegExp(`course=${second}`))
    await page.reload()
    await expect(label).toHaveText(longName)
    await page.goBack()
    await expect(page.locator('.dashboard')).toBeVisible()
    await page.goForward()
    await expect(page).toHaveURL(/tab=roster/)
    await expect(label).toHaveText(longName)
    await switcher.click()
    await page.keyboard.press('Escape')
    await expect(switcher).toBeFocused()
    await expect(page.getByRole('button', { name: 'Make default' })).toHaveCount(0)
    await switcher.click()
    await page.locator('main').click({ position: { x: 2, y: 2 } })
    await expect(page.getByRole('button', { name: 'Make default' })).toHaveCount(0)
    await page.goto('/?page=app&tab=attendance&course=30000000-0000-4000-8000-000000000003')
    await expect(label).toHaveText('Choose course')
    await page.goto('/?page=app')
    await expect(label).toHaveText(brandedNumber)
    await openCourseSettings(page)
    await page.getByRole('button', { name: 'Attendance', exact: true }).click()
    await expect(label).toHaveText(brandedNumber)
    const offline = await offlineCheckpoint(page)
    for (const language of ['en', 'ar']) {
      await page.evaluate(
        (value) => localStorage.setItem('halaqa-language-preference', value),
        language,
      )
      for (const width of [320, 390, 701, 1440]) {
        await page.setViewportSize({ width, height: 900 })
        await page.goto(
          `/?page=app&tab=attendance&course=${language === 'ar' ? arabicCourse : second}`,
        )
        const courseTitle = label.locator('span')
        await expect(courseTitle).toHaveText(language === 'ar' ? arabicName : longName)
        if (width > 700) {
          expect(
            await courseTitle.evaluate(async (title) => {
              await document.fonts.ready
              return title.scrollWidth - title.clientWidth
            }),
            `${language} course title at ${width}px`,
          ).toBeLessThanOrEqual(1)
        }
        await compactHeader(page, '.workspace-brand')
        const nav = page.locator('.workspace-rail > nav')
        const initialNav = await nav.boundingBox()
        const trigger = page.locator('.workspace-course-switcher summary')
        const triggerBox = await trigger.boundingBox()
        expect(triggerBox?.width).toBeGreaterThanOrEqual(44)
        expect(triggerBox?.height).toBeGreaterThanOrEqual(44)
        if (width <= 700) {
          const logo = await page.locator('.workspace-brand .ashbal-logo').boundingBox()
          const rail = await page.locator('.workspace-rail').boundingBox()
          if (!logo || !triggerBox || !rail) throw new Error('Missing mobile header geometry')
          const gap =
            language === 'ar'
              ? logo.x - triggerBox.x - triggerBox.width
              : triggerBox.x - logo.x - logo.width
          expect(gap).toBeGreaterThanOrEqual(0)
          expect(gap).toBeLessThanOrEqual(8)
          expect(
            Math.abs(triggerBox.y + triggerBox.height / 2 - logo.y - logo.height / 2),
          ).toBeLessThanOrEqual(1)
          expect(rail.height).toBeLessThanOrEqual(72)
          await expect(courseTitle).toHaveCSS('text-overflow', 'ellipsis')
          await expect(trigger).toHaveAccessibleDescription(
            language === 'ar' ? arabicName : longName,
          )
        }
        await trigger.click()
        const menu = page.locator('.workspace-course-menu')
        await expect(
          menu.getByRole('button', {
            name: language === 'ar' ? arabicName : longName,
            exact: true,
          }),
        ).toBeVisible()
        const box = await menu.boundingBox()
        expect(box?.x).toBeGreaterThanOrEqual(0)
        expect(box ? box.x + box.width : Infinity).toBeLessThanOrEqual(width)
        for (const button of await menu.locator('button').all()) {
          expect((await button.boundingBox())?.height).toBeGreaterThanOrEqual(44)
        }
        for (const theme of ['light', 'dark']) {
          await page.evaluate((value) => (document.documentElement.dataset.theme = value), theme)
          const background = await menu.evaluate(
            (element) => getComputedStyle(element).backgroundColor,
          )
          expect(background).toBe(theme === 'dark' ? 'rgb(58, 56, 46)' : 'rgb(255, 255, 255)')
        }
        await page.keyboard.press('Escape')

        await page.goto(`/?page=app&tab=attendance&course=${language === 'ar' ? third : first}`)
        await expect(courseTitle).toHaveText(language === 'ar' ? '5' : brandedNumber)
        expect(await nav.boundingBox()).toEqual(initialNav)
        await expect(courseTitle).not.toHaveCSS('background-color', 'rgba(0, 0, 0, 0)')
        const logo = await page.locator('.workspace-brand .ashbal-logo').boundingBox()
        const badge = await courseTitle.boundingBox()
        if (!logo || !badge) throw new Error('Missing wordmark or course number badge')
        expect(Math.abs(badge.y + badge.height / 2 - logo.y - logo.height / 2)).toBeLessThanOrEqual(
          1,
        )
        const gap =
          language === 'ar' ? logo.x - badge.x - badge.width : badge.x - logo.x - logo.width
        expect(gap).toBeGreaterThanOrEqual(0)
        expect(gap).toBeLessThanOrEqual(12)
        await compactHeader(page, '.workspace-brand')
        const badgeTrigger = await trigger.boundingBox()
        const avatar = await page.locator('.workspace-brand .profile-trigger').boundingBox()
        if (!badgeTrigger || !avatar) throw new Error('Missing course selector or profile control')
        expect(badgeTrigger.width).toBeGreaterThanOrEqual(44)
        expect(badgeTrigger.height).toBeGreaterThanOrEqual(44)
        const controls = [badgeTrigger, avatar]
        if (!offline) {
          const bell = await page.locator('.homework-bell > summary').boundingBox()
          if (!bell) throw new Error('Missing activity bell')
          expect(Math.min(bell.width, bell.height)).toBeGreaterThanOrEqual(44)
          controls.splice(1, 0, bell)
        }
        if (language === 'ar') controls.reverse()
        for (const [index, control] of controls.slice(1).entries()) {
          expect(controls[index].x + controls[index].width).toBeLessThanOrEqual(control.x)
        }
      }
    }
    if (offline) await reconnect(page)
    for (const role of ['administrator', 'teacher']) {
      teacher.role = role
      await page.evaluate(() => localStorage.setItem('halaqa-language-preference', 'en'))
      await page.goto('/?page=app&tab=roster&course=none')
      if (role === 'teacher') {
        await expect(page).toHaveURL(/course=[a-f0-9-]{36}/)
        await page.getByLabel(/Change course/).click()
        await expect(page.getByRole('button', { name: 'All students', exact: true })).toHaveCount(0)
        continue
      }
      await expect(label).toHaveText('All students')
      // A warm reload may still show the previous role until the new grant arrives.
      const settings = page
        .getByRole('navigation', { name: 'Main navigation' })
        .getByRole('button', { name: 'Settings', exact: true })
      await expect(settings).toHaveCount(role === 'administrator' ? 1 : 0)
      await page.getByLabel(/Change course/).click()
      await expect(page.getByRole('button', { name: 'All students', exact: true })).toHaveAttribute(
        'aria-pressed',
        'true',
      )
      await expect(
        page.getByRole('button', { name: 'Previous / no course', exact: true }),
      ).toHaveCount(0)
      await page.getByRole('button', { name: 'All students', exact: true }).click()
      await expect(page).toHaveURL(/course=all/)
    }
    teacher.role = 'administrator'
    userId = otherAccount
    await page.goto('/?page=app')
    await expect(label).toHaveText(longName)
    await page.evaluate(
      (id) => localStorage.setItem(`halaqa-course:${id}`, '{invalid json'),
      otherAccount,
    )
    await page.goto('/?page=app')
    await expect(label).toHaveText(longName)
    await openCourseSettings(page)
    await expect(global).toHaveValue(second)
    const clearedGlobal = page.waitForResponse('**/api/admin/courses/default')
    await global.selectOption('')
    expect(await (await clearedGlobal).json()).toEqual({ courseId: null })
    await page.goto('/?page=app')
    await expect(label).toHaveText('Choose course')
    await page.evaluate(() => localStorage.setItem('halaqa-language-preference', 'en'))
    await page.addInitScript(() => {
      const getItem = Storage.prototype.getItem
      const setItem = Storage.prototype.setItem
      Storage.prototype.getItem = function (key) {
        if (key.startsWith('halaqa-course:'))
          throw new DOMException('Storage denied', 'SecurityError')
        return getItem.call(this, key)
      }
      Storage.prototype.setItem = function (key, value) {
        if (key.startsWith('halaqa-course:'))
          throw new DOMException('Storage denied', 'SecurityError')
        return setItem.call(this, key, value)
      }
    })
    await page.goto('/?page=app')
    await page.getByLabel(/Change course/).click()
    await page.getByRole('button', { name: branded, exact: true }).click()
    await page.getByLabel(/Change course/).click()
    await page.getByRole('button', { name: `Make default: ${branded}` }).click()
    await page.goto('/?page=app')
    await expect(label).toHaveText('Choose course')
  },
)
