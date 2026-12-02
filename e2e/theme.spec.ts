import { offlineCheckpoint, reconnect } from './offlineCheckpoint'
import { mockSyntheticNotebook } from './syntheticNotebook'
import { expect, test } from '@playwright/test'

import { clickAccountAction } from './profileActions'
import { compactHeader } from './headerLayout'

test(
  'Settings shows the larger logo for the active theme in English and Arabic',
  { tag: '@offline' },
  async ({ page }, testInfo) => {
    await mockSyntheticNotebook(page)
    await page.goto('/?page=app&view=settings')
    await expect(page.getByRole('heading', { name: 'Settings', exact: true })).toBeVisible()
    await offlineCheckpoint(page, 'signed-in')
    const header = page.locator('.workspace-brand')
    const logo = header.locator('.ashbal-logo')
    await expect(logo).toHaveText('')

    for (const language of ['en', 'ar']) {
      if (language === 'ar') await clickAccountAction(page, 'العربية')
      for (const [theme, label] of [
        ['light', language === 'ar' ? 'فاتح' : 'Light'],
        ['dark', language === 'ar' ? 'داكن' : 'Dark'],
      ]) {
        await clickAccountAction(page, label)
        await expect(page.locator('html')).toHaveAttribute('data-theme', theme)
        const mark = logo.getByRole('img', { name: 'دورة الناشئة في جامع البوطي' })
        await expect(mark).toHaveAttribute('src', new RegExp(`/mark-${theme}\\.png$`))
        await expect
          .poll(() => mark.evaluate((image: HTMLImageElement) => image.naturalWidth))
          .toBeGreaterThan(0)
        for (const width of [320, 390, 1440]) {
          await page.setViewportSize({ width, height: 850 })
          await expect(mark).toHaveCSS('width', width === 1440 ? '64px' : '56px')
          await compactHeader(page, '.workspace-brand')
          await header.screenshot({
            path: `.artifacts/verification/workspace-logo-${language}-${theme}-${width}-${testInfo.project.name}.png`,
          })
        }
      }
    }
  },
)

test(
  'theme follows the device, persists a choice, and works in the notebook on a phone',
  { tag: '@offline' },
  async ({ page }, testInfo) => {
    await page.emulateMedia({ colorScheme: 'dark' })
    await page.setViewportSize({ width: 320, height: 700 })
    await page.goto('/')
    const theme = page.getByRole('combobox', { name: 'Color theme' })
    await expect(page.locator('.home-header .language-switch')).toHaveCount(0)
    await expect(page.locator('.home-footer .language-switch')).toHaveCount(1)
    await expect(theme).toHaveValue('light')
    await expect(page.locator('.ashbal-home')).toHaveCSS('background-color', 'rgb(242, 246, 240)')
    await theme.selectOption('system')
    expect(await page.evaluate(() => localStorage.getItem('halaqa-theme'))).toBe('system')
    await expect(page.locator('.ashbal-home')).toHaveCSS('background-color', 'rgb(33, 31, 26)')
    await page.reload()
    await expect(theme).toHaveValue('system')
    await page.emulateMedia({ colorScheme: 'light' })
    await expect(page.locator('.ashbal-home')).toHaveCSS('background-color', 'rgb(242, 246, 240)')
    await page.emulateMedia({ colorScheme: 'dark' })
    await expect(page.locator('.ashbal-home')).toHaveCSS('background-color', 'rgb(33, 31, 26)')
    await expect(page.locator('meta[name="theme-color"]')).toHaveAttribute('content', '#211f1a')
    await page.setViewportSize({ width: 1280, height: 900 })
    await page.screenshot({ path: `.artifacts/theme-home-desktop-${testInfo.project.name}.png` })
    await page.setViewportSize({ width: 320, height: 700 })
    await theme.selectOption('light')
    await expect(page.locator('.ashbal-home')).toHaveCSS('background-color', 'rgb(242, 246, 240)')
    await expect(page.locator('meta[name="theme-color"]')).toHaveAttribute('content', '#393d28')
    await theme.selectOption('dark')
    await page.reload()
    await expect(theme).toHaveValue('dark')
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
    await page.getByRole('button', { name: 'العربية', exact: true }).click()
    await expect(page.getByRole('combobox', { name: 'المظهر' })).toHaveValue('dark')
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(
      true,
    )
    for (const width of [320, 400]) {
      await page.setViewportSize({ width, height: 700 })
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1),
      ).toBe(true)
      for (const control of await page
        .locator('.home-footer .language-switch :is(button, select)')
        .all()) {
        expect((await control.boundingBox())?.height).toBeGreaterThanOrEqual(44)
      }
    }
    await page.screenshot({
      path: `.artifacts/theme-home-arabic-phone-${testInfo.project.name}.png`,
    })
    await mockSyntheticNotebook(page, { role: 'teacher' })
    await page.goto('/?page=app')
    await offlineCheckpoint(page)
    await expect(page.locator('.workspace')).toHaveCSS('background-color', 'rgb(33, 31, 26)')
    await page.screenshot({
      path: `.artifacts/theme-notebook-arabic-phone-${testInfo.project.name}.png`,
    })
    await page.setViewportSize({ width: 1280, height: 900 })
    await page.screenshot({
      path: `.artifacts/theme-notebook-desktop-${testInfo.project.name}.png`,
    })
    await page.setViewportSize({ width: 320, height: 700 })
    await page.getByRole('button', { name: 'الملف الشخصي' }).click()
    await page.getByRole('button', { name: 'الجهاز', exact: true }).click()
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
    await page.emulateMedia({ colorScheme: 'light' })
    await expect(page.locator('.workspace')).toHaveCSS('background-color', 'rgb(250, 248, 239)')
    await expect(page.locator('meta[name="theme-color"]')).toHaveAttribute('content', '#393d28')
  },
)

test(
  'dark attendance uses charcoal surfaces, a gold primary action and red absence tiles',
  { tag: '@offline' },
  async ({ page }, testInfo) => {
    await page.emulateMedia({ colorScheme: 'dark' })
    await page.addInitScript(() => localStorage.setItem('halaqa-theme', 'dark'))
    await mockSyntheticNotebook(page, { role: 'teacher' })
    await page.goto('/?page=app')
    await offlineCheckpoint(page)
    await page.getByRole('button', { name: /Continue attendance/ }).click()
    await page.getByRole('button', { name: 'Filter options' }).click()
    await page.getByRole('button', { name: 'All', exact: true }).click()
    await page
      .getByRole('dialog', { name: 'Filter options' })
      .getByRole('button', { name: 'Close' })
      .click()
    const group = page.getByRole('group', { name: 'Attendance for Omar' })
    const absent = group.getByRole('button', { name: 'absent', exact: true })
    await expect(group).toHaveCSS('background-color', 'rgb(58, 56, 46)')
    await absent.press('Space')
    await expect(absent).toHaveAttribute('aria-pressed', 'true')
    await expect(absent).toHaveCSS('color', 'rgb(239, 119, 119)')
    await expect(absent).toHaveCSS('outline-color', 'rgb(224, 200, 121)')
    await page.getByRole('button', { name: 'Dashboard', exact: true }).click()

    const navigation = page.locator('.workspace-rail')
    const followup = page.locator('.dashboard-insight')
    const absenceTile = followup.locator('.dashboard-mark-absent')
    for (const language of ['en', 'ar']) {
      if (language === 'ar') await clickAccountAction(page, 'العربية')
      await expect(page.locator('html')).toHaveAttribute('dir', language === 'ar' ? 'rtl' : 'ltr')
      for (const width of [320, 1440]) {
        await page.setViewportSize({ width, height: 850 })
        await page.mouse.move(0, 0)
        await expect(width === 320 ? navigation.locator('nav') : navigation).toHaveCSS(
          'background-color',
          'rgb(41, 39, 31)',
        )
        await expect(navigation.locator('button.active')).toHaveCSS(
          'background-color',
          'rgb(72, 70, 56)',
        )
        await expect(page.locator('.dashboard-actions')).toHaveCSS(
          'background-color',
          'rgb(58, 56, 46)',
        )
        await expect(page.locator('.dashboard-primary')).toHaveCSS(
          'background-color',
          'rgb(98, 93, 48)',
        )
        await expect(followup).toHaveCSS('background-color', 'rgb(48, 46, 38)')
        await expect(followup).toHaveCSS('border-top-color', 'rgb(85, 82, 67)')
        await expect(absenceTile).toHaveCSS('background-color', 'rgb(48, 46, 38)')
        await expect(absenceTile).toHaveCSS('border-block-start-color', 'rgb(239, 119, 119)')
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
          true,
        )
        await page.screenshot({
          path: `.artifacts/verification/dark-attendance-${language}-${width}-${testInfo.project.name}.png`,
          fullPage: true,
        })
      }
    }
  },
)

test(
  'theme controls stay synchronized across tabs and tolerate unavailable storage',
  { tag: '@offline' },
  async ({ page, context }) => {
    await page.goto('/')
    const second = await context.newPage()
    await second.goto('/')
    const offline = await offlineCheckpoint(page, 'public')
    await page.getByRole('combobox', { name: 'Color theme' }).selectOption('dark')
    await expect(second.locator('html')).toHaveAttribute('data-theme', 'dark')
    await expect(second.getByRole('combobox', { name: 'Color theme' })).toHaveValue('dark')
    await second.close()
    await page.addInitScript(() => {
      Object.defineProperty(window, 'localStorage', {
        get() {
          throw new Error('Synthetic unavailable storage')
        },
      })
    })
    await page.reload()
    await expect(page.locator('html')).toHaveAttribute('lang', 'ar')
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light')
    await page.getByRole('button', { name: 'English', exact: true }).click()
    await page.getByRole('combobox', { name: 'Color theme' }).selectOption('light')
    await page.emulateMedia({ colorScheme: 'dark' })
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light')
    if (offline) await reconnect(page)
    await mockSyntheticNotebook(page, { role: 'teacher' })
    await page.getByRole('button', { name: 'Sign in', exact: true }).click()
    await page.getByRole('button', { name: 'Profile', exact: true }).click()
    await expect(page.getByRole('button', { name: 'Light', exact: true })).toHaveAttribute(
      'aria-pressed',
      'true',
    )
    await page.getByRole('button', { name: 'Device', exact: true }).click()
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
  },
)

test('saved dark colors apply before the application module runs', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('halaqa-theme', 'dark'))
  await page.route(/\/assets\/index-[^/]+\.js$/, (route) =>
    route.fulfill({ contentType: 'text/javascript', body: '' }),
  )
  await page.goto('/')
  await expect(page.locator('#root')).toBeEmpty()
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
  await expect(page.locator('body')).toHaveCSS('background-color', 'rgb(33, 31, 26)')
  await expect(page.locator('meta[name="theme-color"]')).toHaveAttribute('content', '#211f1a')
})
