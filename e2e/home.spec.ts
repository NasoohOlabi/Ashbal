import { clickAccountAction } from './profileActions'
import { expect, test, type Page } from '@playwright/test'
import { mkdir } from 'node:fs/promises'

test.describe('Default appearance', () => {
  test.use({
    colorScheme: 'dark',
    locale: 'en-US',
    storageState: { cookies: [], origins: [] },
  })

  test('opens in light Arabic and remembers explicit Dark and English choices', async ({
    page,
  }) => {
    await page.route('**/api/auth/**', (route) => route.fulfill({ json: null }))
    await page.route('**/api/device-accounts', (route) => route.fulfill({ json: { accounts: [] } }))
    await page.goto('/')
    const html = page.locator('html')
    const heading = page.getByRole('heading', { name: 'تلاوة بعناية، ونمو مع كل آية.' })
    await expect(heading).toBeVisible()
    await expect(html).toHaveAttribute('lang', 'ar')
    await expect(html).toHaveAttribute('dir', 'rtl')
    await expect(page.getByRole('combobox', { name: 'المظهر' })).toHaveValue('light')
    await expect(page.locator('.ashbal-home')).toHaveCSS('background-color', 'rgb(250, 248, 239)')

    await page.evaluate(() => localStorage.setItem('halaqa-language', 'en'))
    await page.reload()
    await expect(heading).toBeVisible()
    await page.getByRole('button', { name: 'تسجيل الدخول', exact: true }).click()
    await expect(page.getByRole('heading', { name: 'تسجيل الدخول', exact: true })).toBeVisible()
    await expect(html).toHaveAttribute('data-theme', 'light')

    await page.getByRole('button', { name: 'English', exact: true }).click()
    const theme = page.getByRole('combobox', { name: 'Color theme' })
    await theme.selectOption('dark')
    await page.emulateMedia({ colorScheme: 'light' })
    await page.reload()
    await expect(page.getByRole('heading', { name: 'Sign in', exact: true })).toBeVisible()
    await expect(html).toHaveAttribute('lang', 'en')
    await expect(html).toHaveAttribute('dir', 'ltr')
    await expect(html).toHaveAttribute('data-theme', 'dark')
    await expect(theme).toHaveValue('dark')
  })
})

async function mobileLayout(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(
    true,
  )
  await expect
    .poll(() =>
      page
        .locator('button:visible, summary:visible, select:visible, a:visible:not(.skip-link)')
        .evaluateAll((elements) =>
          elements.flatMap((element) => {
            const { width, height } = element.getBoundingClientRect()
            return width < 44 || height < 44
              ? [{ text: element.textContent?.trim(), width, height }]
              : []
          }),
        ),
    )
    .toEqual([])
  expect(
    await page
      .locator('input:visible:not([type=checkbox]), select:visible, textarea:visible')
      .evaluateAll((elements) =>
        elements.every((element) => parseFloat(getComputedStyle(element).fontSize) >= 16),
      ),
  ).toBe(true)
}

test('public Midad homepage is bilingual, phone friendly and separate from the app', async ({
  page,
}, testInfo) => {
  const external: string[] = []
  const failures: string[] = []
  page.on('request', (request) => {
    if (new URL(request.url()).hostname !== '127.0.0.1') external.push(request.url())
  })
  page.on('pageerror', (error) => failures.push(error.message))
  await page.goto('/')
  await expect(page.getByText('v0.1.0 · In development')).toHaveCount(0)
  await expect(page.locator('.ashbal-home')).toBeVisible()
  await expect(page.getByRole('button', { name: 'Copy link', exact: true })).toHaveCount(0)
  await expect(page.locator('.ashbal-logo')).toHaveText(['أشبال', 'أشبال'])
  await expect(page.locator('.ashbal-logo img')).toHaveCount(4)
  await expect(page.locator('.workspace')).toHaveCount(0)
  await expect(page).toHaveTitle('Ashbal · Quran recitation course')
  await expect(
    page.getByRole('heading', { name: 'Recite with care. Grow with every verse.' }),
  ).toBeVisible()
  await expect(page.getByText(/Course preview:.*placeholders awaiting confirmation/)).toBeVisible()
  await expect(
    page.getByText(
      'Enrollment is not open yet. Registration details will be shared when confirmed.',
    ),
  ).toBeVisible()
  await expect(page.getByRole('group', { name: 'Language / اللغة' })).toHaveCount(1)
  const heroPhoto = page.locator('.home-hero img')
  await expect(heroPhoto).toHaveAttribute('src', /\/quran-class\.jpg$/)
  await expect(heroPhoto).toBeVisible()
  await expect
    .poll(() =>
      heroPhoto.evaluate((image) => image instanceof HTMLImageElement && image.naturalWidth > 0),
    )
    .toBe(true)
  const languageSwitch = page.getByRole('group', { name: 'Language / اللغة' })
  await expect(languageSwitch.getByRole('button')).toHaveCount(1)
  await expect(languageSwitch.getByRole('button').locator('svg[aria-hidden="true"]')).toHaveCount(1)
  await expect(languageSwitch.locator('.theme-select-icon svg')).toBeVisible()
  await expect(languageSwitch.getByRole('button')).toHaveText('')
  await expect(languageSwitch.getByRole('button').locator('svg')).toHaveClass(/lucide/)
  for (const language of ['العربية', 'English']) {
    const button = languageSwitch.getByRole('button', { name: language, exact: true })
    await button.focus()
    await expect(button).toBeFocused()
    await page.keyboard.press('Enter')
    await expect(heroPhoto).toHaveAttribute(
      'alt',
      language === 'العربية'
        ? 'معلم يتحدث إلى طلاب في مسجد'
        : 'A teacher speaking to students in a mosque',
    )
    if (language === 'العربية') {
      await expect(page.getByText('v0.1.0 · قيد التطوير')).toHaveCount(0)
      await expect(page).toHaveTitle('أشبال · دورة تلاوة القرآن')
      await expect(
        page.getByRole('heading', { name: 'تلاوة بعناية، ونمو مع كل آية.' }),
      ).toBeVisible()
      await expect(page.getByText(/معلومات أولية بانتظار التأكيد/)).toBeVisible()
    }
    for (const viewport of [
      { width: 320, height: 568 },
      { width: 390, height: 844 },
      { width: 844, height: 390 },
      { width: 1440, height: 1040 },
    ]) {
      await page.setViewportSize(viewport)
      await mobileLayout(page)
      expect(
        await heroPhoto.evaluate((image) => {
          const photo = image.getBoundingClientRect()
          return photo.left >= 0 && photo.right <= innerWidth && photo.height > 0
        }),
      ).toBe(true)
    }
  }
  await page.getByRole('link', { name: 'Course outline', exact: true }).click()
  await expect(page).toHaveURL(/#how-it-works$/)
  await page.reload()
  await expect(page).toHaveURL(/#how-it-works$/)
  await page.getByRole('link', { name: 'Course details', exact: true }).click()
  await expect(page).toHaveURL(/#enrollment$/)
  await page.reload()
  await expect(page).toHaveURL(/#enrollment$/)
  const question = page.locator('summary').first()
  await question.click()
  await expect(question).toHaveCSS('outline-style', 'none')
  await expect(page.locator('details').first()).toHaveAttribute('open', '')
  await page.keyboard.press('Tab')
  await page.keyboard.press('Shift+Tab')
  await expect(question).toBeFocused()
  await expect(question).toHaveCSS('text-decoration-line', 'underline')
  await expect(page.getByRole('button', { name: /sample/i })).toHaveCount(0)
  await page.route('**/api/auth/**', (route) => route.fulfill({ json: null }))
  await page.route('**/api/device-accounts', (route) => route.fulfill({ json: { accounts: [] } }))
  await page.getByRole('button', { name: 'Sign in', exact: true }).click()
  await expect(page.locator('.workspace')).toHaveCount(0)
  await expect(page.getByRole('heading', { name: 'Sign in', exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Copy link', exact: true })).toHaveCount(0)
  await expect(heroPhoto).toHaveCount(0)
  await expect(page.locator('main')).not.toContainText(/notebook/i)
  await expect(page.getByText('v0.1.0 · In development')).toHaveCount(0)
  await mobileLayout(page)
  await page.goBack()
  await expect(page.locator('.ashbal-home')).toBeVisible()
  await expect(page).not.toHaveURL(/page=app/)
  await clickAccountAction(page, 'العربية')
  await mkdir('.artifacts/ashbal-final', { recursive: true })
  await page.setViewportSize({ width: 1440, height: 1040 })
  await page.screenshot({
    path: `.artifacts/ashbal-final/home-desktop-${testInfo.project.name}.png`,
    fullPage: true,
  })
  await page.setViewportSize({ width: 390, height: 844 })
  await page.screenshot({
    path: `.artifacts/ashbal-final/home-phone-${testInfo.project.name}.png`,
    fullPage: true,
  })
  await page.getByRole('button', { name: 'تسجيل الدخول', exact: true }).click()
  await expect(page).toHaveTitle('أشبال')
  await expect(page.getByRole('heading', { name: 'تسجيل الدخول', exact: true })).toBeVisible()
  await expect(page.locator('main')).not.toContainText('دفتر')
  await expect(page.getByText('v0.1.0 · قيد التطوير')).toHaveCount(0)
  await mobileLayout(page)
  await page.screenshot({
    path: `.artifacts/ashbal-final/app-phone-${testInfo.project.name}.png`,
    fullPage: true,
  })
  await page.setViewportSize({ width: 1440, height: 1040 })
  await page.screenshot({
    path: `.artifacts/ashbal-final/app-desktop-${testInfo.project.name}.png`,
    fullPage: true,
  })
  expect(external).toEqual([])
  expect(failures).toEqual([])
})

test('phone sign-in fits both languages and themes', async ({ page }, testInfo) => {
  await page.route('**/api/auth/**', (route) => route.fulfill({ json: null }))
  await page.route('**/api/device-accounts', (route) => route.fulfill({ json: { accounts: [] } }))
  await page.goto('/?page=app')
  const form = page.locator('form[aria-busy]')
  for (const language of ['en', 'ar']) {
    if (language === 'ar') await clickAccountAction(page, 'العربية')
    const signIn = form.getByRole('button', {
      name: language === 'ar' ? 'تسجيل الدخول' : 'Sign in',
      exact: true,
    })
    const phone = form.getByLabel(language === 'ar' ? 'رقم الهاتف' : 'Phone number', {
      exact: true,
    })
    const password = form.getByLabel(language === 'ar' ? 'كلمة المرور' : 'Password', {
      exact: true,
    })
    await expect(form.locator('input')).toHaveCount(2)
    await expect(form.getByRole('button')).toHaveCount(1)
    await expect(phone).toHaveAttribute('type', 'tel')
    await expect(phone).toHaveAccessibleDescription(/09.*\+9639/)
    await expect(password).toHaveAttribute('type', 'password')
    await expect(signIn).toBeEnabled()
    for (const width of [320, 1440]) {
      await page.setViewportSize({ width, height: 880 })
      for (const colorScheme of ['light', 'dark'] as const) {
        await page
          .getByRole('combobox', { name: language === 'ar' ? 'المظهر' : 'Color theme' })
          .selectOption(colorScheme)
        await expect(page.locator('html')).toHaveAttribute('data-theme', colorScheme)
        const primary = await signIn.boundingBox()
        const field = await phone.boundingBox()
        if (!primary || !field) throw new Error('Missing sign-in controls')
        expect(primary.width).toBeCloseTo(field.width, 0)
        expect(primary.height).toBeGreaterThanOrEqual(44)
        await mobileLayout(page)
        await page.screenshot({
          path: `.artifacts/verification/sign-in-${language}-${colorScheme}-${width}-${testInfo.project.name}.png`,
        })
      }
    }
  }
})
