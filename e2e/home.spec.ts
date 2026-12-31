import { offlineCheckpoint, reconnect } from './offlineCheckpoint'
import { clickAccountAction } from './profileActions'
import { mockSyntheticNotebook } from './syntheticNotebook'
import { expect, test, type Page } from '@playwright/test'
import { mkdir, readFile } from 'node:fs/promises'

test.describe('Default appearance', () => {
  test.use({
    colorScheme: 'dark',
    locale: 'en-US',
    storageState: { cookies: [], origins: [] },
  })

  test(
    'opens in light Arabic and remembers explicit Dark and English choices',
    { tag: ['@offline', '@landscape'] },
    async ({ page }) => {
      await page.route('**/api/auth/**', (route) => route.fulfill({ json: null }))
      await page.route('**/api/device-accounts', (route) =>
        route.fulfill({ json: { accounts: [] } }),
      )
      await page.goto('/')
      const html = page.locator('html')
      const heading = page.getByRole('heading', { name: 'تلاوة بعناية، ونمو مع كل آية.' })
      await expect(heading).toBeVisible()
      await expect(html).toHaveAttribute('lang', 'ar')
      await expect(html).toHaveAttribute('dir', 'rtl')
      await expect(page.getByRole('combobox', { name: 'المظهر' })).toHaveValue('light')
      const home = page.locator('.ashbal-home')
      const lightBackground = await home.evaluate(
        (element) => getComputedStyle(element).backgroundColor,
      )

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
      // Interactive precedes the deferred app module. Capture the shell that
      // paints while that module is still being restored from the device.
      await page.addInitScript(() => {
        document.addEventListener('readystatechange', () => {
          if (document.readyState !== 'interactive') return
          const root = document.documentElement
          root.dataset.initialAppearance = [root.lang, root.dir, root.dataset.theme].join('/')
        })
      })
      await page.reload()
      await expect(html).toHaveAttribute('data-initial-appearance', 'en/ltr/dark')
      await expect(page.getByRole('heading', { name: 'Sign in', exact: true })).toBeVisible()
      await expect(html).toHaveAttribute('lang', 'en')
      await expect(html).toHaveAttribute('dir', 'ltr')
      await expect(html).toHaveAttribute('data-theme', 'dark')
      await expect(theme).toHaveValue('dark')
      if (await offlineCheckpoint(page, 'public')) {
        await page.reload()
        await expect(html).toHaveAttribute('data-initial-appearance', 'en/ltr/dark')
        await expect(html).toHaveAttribute('data-theme', 'dark')
        await reconnect(page)
      }
      await page.goto('/')
      await expect(html).toHaveAttribute('data-theme', 'dark')
      await expect(home).not.toHaveCSS('background-color', lightBackground)
    },
  )
})

async function mobileLayout(page: Page, screen?: 'sign-in') {
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(
    true,
  )
  const controls = page.locator(
    'button:visible, summary:visible, select:visible, a:visible:not(.skip-link)',
  )
  await expect
    .poll(() =>
      controls.evaluateAll((elements) =>
        elements.flatMap((element) => {
          const { width, height } = element.getBoundingClientRect()
          return width < 44 || height < 44
            ? [
                {
                  label: element.getAttribute('aria-label') || element.textContent?.trim(),
                  width,
                  height,
                },
              ]
            : []
        }),
      ),
    )
    .toEqual([])
  const fields = page.locator(
    'input:visible:not([type=checkbox]), select:visible, textarea:visible',
  )
  // A guest session recheck can replace the form between locating and measuring its fields.
  await expect
    .poll(() =>
      fields.evaluateAll((elements, signIn) => {
        if (signIn) {
          for (const id of ['sign-in-phone', 'current-password']) {
            if (!elements.some((element) => element.id === id)) return [{ missing: id }]
          }
        }
        return elements.flatMap((element) => {
          const fontSize = getComputedStyle(element).fontSize
          return parseFloat(fontSize) >= 16
            ? []
            : [{ field: element.id || element.getAttribute('aria-label'), fontSize }]
        })
      }, screen === 'sign-in'),
    )
    .toEqual([])
}

const dawnJourney = {
  dates: ['2026-11-06', '2026-11-07', '2026-11-08'],
  patterns: { '111': 3, '110': 1, '100': 2, '010': 1, '011': 2, '001': 1, '101': 1 },
}
const journeySelector = '[data-dawn-attendance-journey]'

test('public Ashbal homepage is bilingual, phone friendly and separate from the app', async ({
  page,
}, testInfo) => {
  const external: string[] = []
  const failures: string[] = []
  page.on('request', (request) => {
    if (new URL(request.url()).hostname !== '127.0.0.1') external.push(request.url())
  })
  page.on('pageerror', (error) => failures.push(error.message))
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.route('**/api/public/dawn-attendance-journey', (route) =>
    route.fulfill({ json: dawnJourney }),
  )
  await page.goto('/')
  await expect(page.getByText('v0.1.0 · In development')).toHaveCount(0)
  await expect(page.locator('.ashbal-home')).toBeVisible()
  await expect(page.getByRole('button', { name: 'Copy link', exact: true })).toHaveCount(0)
  const brandLabel =
    testInfo.project.name === 'mobile' ? 'دورة الناشئة' : 'دورة الناشئة في جامع البوطي'
  await expect(page.locator('.ashbal-logo span:visible')).toHaveText([brandLabel, brandLabel])
  await expect(page.locator('.ashbal-logo img')).toHaveCount(4)
  await expect(page.locator('.workspace')).toHaveCount(0)
  await expect(page).toHaveTitle('Al-Bouti Mosque Youth Course')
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
  const chartCard = page.locator(journeySelector)
  await expect(chartCard.getByRole('heading', { name: 'Attendance journey' })).toBeVisible()
  await expect(chartCard.locator('[data-journey-station]')).toHaveCount(3)
  await expect(page.locator('.home-race, img[src*="dawn-race-horse"]')).toHaveCount(0)
  const languageSwitch = page.getByRole('group', { name: 'Language / اللغة' })
  const header = page.getByRole('banner')
  await expect(header.getByRole('navigation')).toHaveCount(0)
  await expect(header.getByRole('button')).toHaveCount(0)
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
    const arabic = language === 'العربية'
    await expect(
      chartCard.getByRole('heading', {
        name: arabic ? 'مسار الحضور' : 'Attendance journey',
      }),
    ).toBeVisible()
    const studentAccess = page.getByRole('region', {
      name: arabic ? 'لطلابنا' : 'For our students',
    })
    const signIn = studentAccess.getByRole('button', {
      name: arabic ? 'تسجيل الدخول' : 'Sign in',
      exact: true,
    })
    await expect(signIn).toBeVisible()
    if (language === 'العربية') {
      await expect(page.getByText('v0.1.0 · قيد التطوير')).toHaveCount(0)
      await expect(page).toHaveTitle('دورة الناشئة في جامع البوطي')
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
      const [titleBox, logoBox] = await header
        .locator('.ashbal-logo span:visible, .ashbal-mark:visible')
        .evaluateAll((elements) =>
          elements.map((element) => {
            const { left, right } = element.getBoundingClientRect()
            return { left, right }
          }),
        )
      expect(logoBox.left).toBeGreaterThan(titleBox.right)
      const svg = chartCard.locator('svg[data-journey-orientation]')
      const vertical = viewport.width < 560
      await expect(svg).toHaveAttribute(
        'data-journey-orientation',
        vertical ? 'vertical' : 'horizontal',
      )
      await mobileLayout(page)
      const courseLinks = page.getByRole('navigation', {
        name: arabic ? 'معلومات الدورة' : 'Course information',
      })
      // Measure in one browser frame so page scrolling does not shift the results.
      const [linksBox, studentBox, curriculumBox, chartBox] = await courseLinks
        .or(studentAccess)
        .or(page.locator('#how-it-works'))
        .or(chartCard)
        .evaluateAll((regions) =>
          regions.map((region) => {
            const { left, right, top, bottom } = region.getBoundingClientRect()
            return { left, right, top, bottom }
          }),
        )
      if (!linksBox || !studentBox || !curriculumBox || !chartBox)
        throw new Error('Missing homepage regions')
      const linkCenters = await courseLinks.getByRole('link').evaluateAll((links) =>
        links.map((link) => {
          const { top, height } = link.getBoundingClientRect()
          return top + height / 2
        }),
      )
      expect(linkCenters).toHaveLength(2)
      expect(linkCenters[0]).toBeCloseTo(linkCenters[1], 0)
      expect(studentBox.top).toBeGreaterThanOrEqual(linksBox.bottom)
      expect(chartBox.top).toBeGreaterThanOrEqual(Math.max(studentBox.bottom, curriculumBox.bottom))
      expect(chartBox.right - chartBox.left).toBeGreaterThan(Math.min(viewport.width * 0.88, 1100))
      expect(chartBox.left).toBeCloseTo(viewport.width - chartBox.right, 0)
      const stationPositions = await svg.locator('[data-journey-station]').evaluateAll((stations) =>
        stations.map((station) => {
          const { x, y } = station.getBoundingClientRect()
          return { x, y }
        }),
      )
      const [first, second] = stationPositions
      if (!first || !second) throw new Error('Missing journey stations')
      expect(vertical ? first.y < second.y : arabic ? first.x > second.x : first.x < second.x).toBe(
        true,
      )
      expect(
        await chartCard.evaluate((element) => {
          const box = element.getBoundingClientRect()
          return box.left >= 0 && box.right <= innerWidth && box.height > 0
        }),
      ).toBe(true)
      if (viewport.width === 320 || viewport.width === 1440) {
        await chartCard.screenshot({
          path: `.artifacts/verification/home-attendance-${arabic ? 'ar' : 'en'}-${viewport.width}-${testInfo.project.name}.png`,
        })
      }
    }
  }
  await page.getByRole('link', { name: 'Course outline', exact: true }).click()
  await expect(page).toHaveURL(/#how-it-works$/)
  await page.reload()
  await expect(page).toHaveURL(/#how-it-works$/)
  await page.getByRole('link', { name: 'Enrollment', exact: true }).click()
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
  await expect(chartCard).toHaveCount(0)
  await expect(page.locator('main')).not.toContainText(/notebook/i)
  await expect(page.getByText('v0.1.0 · In development')).toHaveCount(0)
  await mobileLayout(page, 'sign-in')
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
  await expect(page).toHaveTitle('دورة الناشئة في جامع البوطي')
  await expect(page.getByRole('heading', { name: 'تسجيل الدخول', exact: true })).toBeVisible()
  await expect(page.locator('main')).not.toContainText('دفتر')
  await expect(page.getByText('v0.1.0 · قيد التطوير')).toHaveCount(0)
  await mobileLayout(page, 'sign-in')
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

test('course links share a row at 320px with larger fallback text', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 568 })
  await page.route('**/sw.js', (route) => route.abort())
  await page.route('**/brand/ashbal/*.woff2', (route) => route.abort())
  await page.goto('/')
  await page.evaluate(() => {
    document.documentElement.style.fontSize = '20px'
  })
  for (const name of ['Course information', 'معلومات الدورة']) {
    const links = page.getByRole('navigation', { name, exact: true }).getByRole('link')
    await expect(links).toHaveCount(2)
    const boxes = await links.evaluateAll((elements) =>
      elements.map((element) => {
        const { left, right, top, height } = element.getBoundingClientRect()
        return { center: top + height / 2, fits: left >= 0 && right <= innerWidth && height >= 48 }
      }),
    )
    expect(boxes.every(({ fits }) => fits)).toBe(true)
    expect(boxes[0].center).toBeCloseTo(boxes[1].center, 0)
    if (name === 'Course information') await clickAccountAction(page, 'العربية')
  }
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
        await mobileLayout(page, 'sign-in')
        await page.screenshot({
          path: `.artifacts/verification/sign-in-${language}-${colorScheme}-${width}-${testInfo.project.name}.png`,
        })
      }
    }
  }
})

test('homepage attendance journey handles empty, malformed and unavailable results', async ({
  page,
}) => {
  let response: unknown = { dates: [], patterns: {} }
  let status = 200
  await page.route('**/api/public/dawn-attendance-journey', (route) =>
    route.fulfill({ status, json: response }),
  )
  await page.goto('/')
  const card = page.locator(journeySelector)
  await expect(card.getByRole('status')).toHaveText('No attendance has been recorded yet.')
  for (const payload of [
    { dates: ['2026-11-01'], patterns: { '1': 2 }, displayName: 'Private name' },
    { dates: ['not-a-date'], patterns: { '1': 2 } },
    { dates: ['2026-11-01'], patterns: { '1': 0 } },
    { dates: ['2026-11-02', '2026-11-01'], patterns: { '11': 1 } },
    { dates: ['2026-11-01', '2026-11-01'], patterns: { '11': 1 } },
    { dates: ['2026-11-01', '2026-11-02'], patterns: { '10': 2 } },
    { dates: ['2026-11-01', '2026-11-02'], patterns: { '00': 2, '1': 2 } },
  ]) {
    response = payload
    await page.reload()
    await expect(card.getByRole('status')).toHaveText('Attendance is temporarily unavailable.')
    await expect(card.locator('[data-journey-dot]')).toHaveCount(0)
    await expect(card).not.toContainText('Private name')
  }
  status = 503
  await page.reload()
  await expect(card.getByRole('status')).toHaveText('Attendance is temporarily unavailable.')
})

test('homepage attendance journey reveals each stop before advancing anonymous dots', async ({
  page,
}, testInfo) => {
  if (testInfo.project.name === 'mobile') await page.setViewportSize({ width: 320, height: 568 })
  await page.route('**/api/public/dawn-attendance-journey', (route) =>
    route.fulfill({ json: dawnJourney }),
  )
  await page.goto('/')
  const card = page.locator(journeySelector)
  const dots = card.locator('[data-journey-dot]')
  const firstStation = card.locator('[data-journey-station="0"]')
  const secondStation = card.locator('[data-journey-station="1"]')
  const lastStation = card.locator('[data-journey-station="2"]')
  await expect(lastStation).toHaveAttribute('data-open', 'false')
  const chartHeight = () =>
    card.locator('.dawn-journey-chart').evaluate((svg) => svg.getBoundingClientRect().height)
  const initialHeight = await chartHeight()
  if (testInfo.project.name === 'mobile') {
    await firstStation
      .locator('rect')
      .evaluate((platform) => platform.scrollIntoView({ block: 'end', behavior: 'instant' }))
    await expect(dots.and(card.locator('[data-status="first"][data-stop="0"]'))).toHaveCount(7)
    await expect(secondStation).toHaveAttribute('data-open', 'false')
    await secondStation
      .locator('rect')
      .evaluate((platform) => platform.scrollIntoView({ block: 'end', behavior: 'instant' }))
  } else {
    await firstStation.locator('rect').scrollIntoViewIfNeeded()
  }
  await expect(secondStation).toHaveAttribute('data-open', 'true')
  await expect(dots.and(card.locator('[data-stop="1"]'))).toHaveCount(0)
  if (testInfo.project.name === 'mobile') {
    const arriving = dots.and(card.locator('[data-stop="1"]'))
    await expect
      .poll(() =>
        arriving
          .first()
          .evaluate((dot) =>
            dot
              .getAnimations()
              .some(
                (animation) =>
                  animation instanceof CSSTransition &&
                  animation.transitionProperty === 'transform',
              ),
          ),
      )
      .toBe(true)
    await expect(arriving).toHaveCount(7)
    await expect(lastStation).toHaveAttribute('data-open', 'false')
    await lastStation.locator('rect').scrollIntoViewIfNeeded()
  }
  await expect(lastStation).toHaveAttribute('data-open', 'true', { timeout: 15_000 })
  await expect(dots.and(card.locator('[data-status="streak"]'))).toHaveCount(3)
  await expect(dots.and(card.locator('[data-status="held"][data-stop="0"]'))).toHaveCount(2)
  await expect(dots.and(card.locator('[data-status="held"][data-stop="1"]'))).toHaveCount(2)
  await expect(dots.and(card.locator('[data-status="returned"][data-stop="2"]'))).toHaveCount(1)
  const replay = card.getByRole('button', { name: 'Replay attendance journey' })
  await expect(replay).toBeVisible()
  expect(await chartHeight()).toBe(initialHeight)
  const totals = card.locator('.dawn-journey-count')
  const gains = card.locator('.dawn-journey-gain')
  const losses = card.locator('.dawn-journey-loss')
  await expect(totals).toHaveText(['7 present', '7 present', '7 present'])
  await expect(gains).toHaveText(['+3 joined', '+2 joined'])
  await expect(losses).toHaveText(['Lost 2', 'Lost 2'])
  await expect(card.locator('.dawn-journey-legend li')).toHaveCount(5)
  await expect(card.locator('.dawn-journey-stats')).toContainText('11')
  const [first, second, gap, secondDate] = await Promise.all([
    totals.nth(0).boundingBox(),
    totals.nth(1).boundingBox(),
    losses.nth(0).boundingBox(),
    secondStation.locator('.dawn-journey-date').boundingBox(),
  ])
  if (!first || !second || !gap || !secondDate) throw new Error('Missing attendance labels')
  if (testInfo.project.name === 'mobile') {
    expect(first.y + first.height).toBeLessThan(gap.y)
    expect(gap.y + gap.height).toBeLessThan(secondDate.y)
  } else {
    expect(first.x + first.width).toBeLessThan(gap.x)
    expect(gap.x + gap.width).toBeLessThan(second.x)
  }
  await card.screenshot({
    path: `.artifacts/verification/home-journey-final-${testInfo.project.name}.png`,
  })
  await firstStation.locator('.dawn-journey-station-trigger').click()
  await expect(firstStation).toHaveAttribute('data-current', 'true')
  await expect(dots.and(card.locator('[data-stop="0"]'))).toHaveCount(7)
  await lastStation.locator('.dawn-journey-station-trigger').click()
  await expect(lastStation).toHaveAttribute('data-current', 'true')
  await replay.click()
  await expect(lastStation).toHaveAttribute('data-open', 'false')
  expect(await chartHeight()).toBe(initialHeight)
  await card.getByRole('button', { name: 'Stop attendance journey' }).click()
  await expect(lastStation).toHaveAttribute('data-open', 'false')
})

test('phone attendance journey catches up when a scroll skips earlier dates', async ({
  page,
}, testInfo) => {
  test.skip(testInfo.project.name !== 'mobile', 'The phone timeline scrolls between dates.')
  await page.setViewportSize({ width: 320, height: 568 })
  await page.route('**/api/public/dawn-attendance-journey', (route) =>
    route.fulfill({ json: dawnJourney }),
  )
  await page.goto('/')
  await page.getByRole('button', { name: 'العربية', exact: true }).click()
  const card = page.locator(journeySelector)
  const first = card.locator('[data-journey-station="0"] rect')
  const last = card.locator('[data-journey-station="2"] rect')
  await last.evaluate((element) => element.scrollIntoView({ block: 'center', behavior: 'instant' }))
  await expect(first).not.toBeInViewport()
  await expect(last).toBeInViewport()
  await expect(card.locator('[data-journey-station="2"]')).toHaveAttribute('data-open', 'true')
  await expect(card.locator('[data-journey-dot][data-stop="1"]')).toHaveCount(0)
  await expect(card.locator('[data-journey-dot][data-stop="2"]')).toHaveCount(7)
  await expect(card.getByRole('button', { name: 'إعادة تشغيل مسار الحضور' })).toBeVisible()
  await first.scrollIntoViewIfNeeded()
  await expect(card.locator('[data-journey-dot][data-status="held"][data-stop="0"]')).toHaveCount(2)
  await card.screenshot({ path: testInfo.outputPath('dawn-scroll-arabic.png') })
})

test('reduced motion steps the attendance journey without automatic playback', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.route('**/api/public/dawn-attendance-journey', (route) =>
    route.fulfill({ json: { ...dawnJourney, patterns: { ...dawnJourney.patterns, '001': 2 } } }),
  )
  await page.goto('/')
  const card = page.locator(journeySelector)
  const next = card.getByRole('button', { name: 'Next attendance date' })
  const totals = card.locator('[data-journey-station][data-open="true"] .dawn-journey-count')
  const losses = card.locator('.dawn-journey-loss')
  await card.locator('[data-journey-station="0"] rect').scrollIntoViewIfNeeded()
  await expect(totals).toHaveText(['7 present'])
  await expect(losses).toHaveCount(0)
  await next.click()
  await expect(totals).toHaveText(['7 present', '7 present'])
  await expect(losses).toHaveText(['Lost 3'])
  await next.click()
  await expect(totals).toHaveText(['7 present', '7 present', '8 present'])
  await expect(losses).toHaveText(['Lost 2', 'Lost 2'])
})

test('attendance journey ranks each date by days attended so far', async ({ page }, testInfo) => {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.route('**/api/public/dawn-attendance-journey', (route) =>
    route.fulfill({
      json: {
        dates: [...dawnJourney.dates, '2026-11-09', '2026-11-10'],
        patterns: { '11111': 4, '10101': 5, '00011': 2, '00001': 2, '10000': 1 },
      },
    }),
  )
  await page.goto('/')
  const card = page.locator(journeySelector)
  const present = card.locator('[data-journey-dot][data-stop="4"]')
  const languageSwitch = page.getByRole('group', { name: 'Language / اللغة' })
  for (const language of ['English', 'العربية']) {
    const ar = language === 'العربية'
    if (ar) await languageSwitch.getByRole('button', { name: language, exact: true }).click()
    for (const viewport of [
      { width: 1440, height: 1040 },
      { width: 320, height: 720 },
      { width: 800, height: 360 },
    ]) {
      await page.setViewportSize(viewport)
      await expect(card.locator('svg[data-journey-orientation]')).toHaveAttribute(
        'data-journey-orientation',
        viewport.width === 320 ? 'vertical' : 'horizontal',
      )
      const stations = card.locator('[data-journey-station]')
      await stations.first().getByRole('button').click()
      await expect(stations.first()).toHaveAttribute('data-current', 'true')
      const cardHeight = () => card.evaluate((element) => element.getBoundingClientRect().height)
      const initialHeight = await cardHeight()
      for (let day = 1; day < 5; day++) {
        await card
          .getByRole('button', { name: ar ? 'تاريخ الحضور التالي' : 'Next attendance date' })
          .click()
        await expect(stations.nth(day)).toHaveAttribute('data-current', 'true')
        expect(await cardHeight()).toBe(initialHeight)
      }
      await expect(stations.nth(0).locator('.dawn-journey-platform')).toHaveCount(1)
      await expect(stations.nth(1).locator('.dawn-journey-platform')).toHaveCount(0)
      await expect(stations.nth(1).locator('.dawn-journey-count')).toHaveText(
        ar ? '٤ حاضرًا' : '4 present',
      )
      await expect(stations.nth(2).locator('.dawn-journey-platform')).toHaveCount(0)
      await expect(stations.nth(3).locator('.dawn-journey-platform')).toHaveCount(0)
      await expect(stations.nth(4).locator('.dawn-journey-platform')).toHaveCount(1)
      if (viewport.width === 320) {
        const [first, second, third] = await stations
          .locator('.dawn-journey-date')
          .evaluateAll((dates) => dates.map((date) => date.getBoundingClientRect().y))
        expect(third - second).toBeLessThan((second - first) / 2)
      }
      const positions = await present.evaluateAll((dots) =>
        dots.map((dot) => {
          if (!(dot instanceof SVGGraphicsElement)) throw new Error('Expected an SVG dot')
          const { e: x, f: y } = dot.transform.baseVal.getItem(0).matrix
          return { x, y, status: dot.getAttribute('data-status') }
        }),
      )
      const ordered = positions.sort((a, b) => a.y - b.y || (ar ? b.x - a.x : a.x - b.x))
      expect(ordered.map(({ status }) => status)).toEqual([
        ...Array.from({ length: 4 }, () => 'streak'),
        ...Array.from({ length: 5 }, () => 'returned'),
        'repeat',
        'repeat',
        'first',
        'first',
      ])
      await card.screenshot({
        path: testInfo.outputPath(`journey-rank-${ar ? 'ar' : 'en'}-${viewport.width}.png`),
      })
    }
  }
})

test('signed-in homepage uses the same anonymous attendance journey', async ({ page, context }) => {
  await mockSyntheticNotebook(page, { role: 'teacher' })
  await context.addCookies([
    { name: 'synthetic-home-session', value: 'fixture', url: 'http://127.0.0.1' },
  ])
  const oldEndpoints: string[] = []
  page.on('request', (request) => {
    const path = new URL(request.url()).pathname
    if (
      path === '/api/public/dawn-attendance' ||
      path === '/api/dawn-attendance' ||
      path === '/api/public/dawn-attendance-trend' ||
      path === '/api/admin/dawn-attendance-journey'
    ) {
      oldEndpoints.push(path)
    }
  })
  await page.route('**/api/public/dawn-attendance-journey', async (route) => {
    expect(await route.request().headerValue('cookie')).toBeNull()
    expect(route.request().headers()['x-user-id']).toBeUndefined()
    return route.fulfill({ json: { dates: ['2026-11-01'], patterns: { '1': 3 } } })
  })
  await page.goto('/')
  const journey = page.locator(journeySelector)
  await expect(journey.getByRole('heading', { name: 'Attendance journey' })).toBeVisible()
  await expect(journey.locator('[data-journey-station]')).toHaveCount(1)
  await expect(journey.locator('[data-journey-dot]')).toHaveCount(3)
  await expect(journey.locator('[data-journey-dot][role="button"]')).toHaveCount(0)
  await expect(journey.getByRole('button', { name: 'Download attendance video' })).toHaveCount(0)
  await expect(journey.getByRole('button', { name: 'Missed report', exact: true })).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Go to app' })).toBeVisible()
  expect(oldEndpoints).toEqual([])
})

test('administrator can open one Dawn student and session changes clear private details', async ({
  page,
}, testInfo) => {
  const arabic = testInfo.project.name === 'mobile'
  if (arabic) await page.setViewportSize({ width: 320, height: 568 })
  await page.addInitScript(
    (language) => localStorage.setItem('halaqa-language-preference', language),
    arabic ? 'ar' : 'en',
  )
  await page.emulateMedia({ reducedMotion: 'reduce' })
  const { teacher } = await mockSyntheticNotebook(page)
  await page.route('**/api/me', (route) =>
    route.fulfill({
      json: {
        account: {
          ...teacher,
          invitationProfile: { verifiedPhone: null, phone: null, requiresSetup: false },
        },
      },
    }),
  )
  const dates = dawnJourney.dates
  const heldId = 'c0000000-0000-4000-8000-000000000001'
  const continuingId = 'c0000000-0000-4000-8000-000000000002'
  const name = arabic ? 'طالب الفجر التجريبي' : 'Synthetic Dawn student'
  const group = arabic ? 'حلقة تجريبية' : 'Synthetic Dawn group'
  const detailsRequested: string[] = []
  await page.route('**/api/public/dawn-attendance-journey', (route) =>
    route.fulfill({ json: { dates, patterns: { '100': 1, '111': 1 } } }),
  )
  await page.route('**/api/admin/dawn-attendance-journey**', async (route) => {
    expect(await route.request().headerValue('x-user-id')).toBe(teacher.id)
    const id = new URL(route.request().url()).searchParams.get('studentId')
    if (id === null) {
      return route.fulfill({
        json: {
          dates,
          students: [
            { id: heldId, pattern: '100' },
            { id: continuingId, pattern: '111' },
          ],
        },
      })
    }
    detailsRequested.push(id)
    expect(id).toBe(heldId)
    return route.fulfill({ json: { student: { name, group } } })
  })
  await page.goto('/')
  const chart = page.locator(journeySelector)
  const interactive = chart.locator('[data-journey-dot][role="button"]')
  await expect(interactive).toHaveCount(2)
  await expect(page.getByText(name, { exact: true })).toHaveCount(0)
  expect(detailsRequested).toEqual([])
  await chart
    .getByRole('button', { name: arabic ? 'تاريخ الحضور التالي' : 'Next attendance date' })
    .click()
  const held = interactive.and(chart.locator('[data-status="held"]'))
  await expect(held).toHaveCount(1)
  if (arabic) {
    await expect(chart.locator('[data-journey-station="0"] .dawn-journey-count')).toHaveText(
      '٢ حاضرًا',
    )
    await expect(chart.locator('.dawn-journey-loss')).toHaveText('فقدنا ١')
    await held.click()
  } else {
    await held.focus()
    await page.keyboard.press('Enter')
  }
  const details = page.getByRole('dialog', { name: arabic ? 'حضور الطالب' : 'Student attendance' })
  await expect(details.getByText(name, { exact: true })).toBeVisible()
  await expect(details.getByText(group, { exact: true })).toBeVisible()
  await expect(details.getByText(arabic ? 'حاضر' : 'Present', { exact: true })).toHaveCount(1)
  await expect(
    details.getByText(arabic ? 'لم يُسجَّل حضور' : 'No presence recorded', { exact: true }),
  ).toHaveCount(2)
  expect(detailsRequested).toEqual([heldId])
  if (arabic) await mobileLayout(page)
  await details.getByRole('button', { name: arabic ? 'إغلاق' : 'Close', exact: true }).click()
  await expect(page.getByText(name, { exact: true })).toHaveCount(0)
  await expect(held).toBeFocused()
  await held.click()
  await expect(details.getByText(name, { exact: true })).toBeVisible()
  await page.evaluate(async () => {
    await fetch('/api/auth/sign-out', { method: 'POST' })
    window.dispatchEvent(new StorageEvent('storage', { key: 'halaqa-session-change' }))
  })
  await expect(page.getByText(name, { exact: true })).toHaveCount(0)
  await expect(interactive).toHaveCount(0)
  await expect(chart.locator('[data-journey-dot]')).toHaveCount(2)
})

test('administrator can download the Dawn missed report by date', async ({ page }, testInfo) => {
  const arabic = testInfo.project.name === 'mobile'
  if (arabic) await page.setViewportSize({ width: 320, height: 568 })
  await page.addInitScript(
    (language) => localStorage.setItem('halaqa-language-preference', language),
    arabic ? 'ar' : 'en',
  )
  await page.emulateMedia({ reducedMotion: 'reduce' })
  const { teacher } = await mockSyntheticNotebook(page)
  const dates = ['2026-11-04', '2026-11-05', ...dawnJourney.dates]
  const [first, , gap, unavailable, latest] = dates
  const lingering = {
    name: arabic ? 'طالب غائب تجريبي' : 'Synthetic student still away',
    group: arabic ? 'الحلقة التجريبية الأولى' : 'Synthetic first group',
  }
  const returning = {
    name: arabic ? 'طالب عائد تجريبي' : 'Synthetic returning student',
    group: null,
  }
  const missedRequests: string[] = []
  await page.route('**/api/public/dawn-attendance-journey', (route) =>
    route.fulfill({ json: { dates, patterns: { '10000': 1, '11001': 1, '11111': 1 } } }),
  )
  await page.route('**/api/admin/dawn-attendance-journey**', async (route) => {
    const request = route.request()
    expect(request.method()).toBe('GET')
    expect(await request.headerValue('x-user-id')).toBe(teacher.id)
    const date = new URL(request.url()).searchParams.get('missedDate')
    if (date === null) {
      return route.fulfill({
        json: {
          dates,
          students: [
            { id: 'c0000000-0000-4000-8000-000000000001', pattern: '10000' },
            { id: 'c0000000-0000-4000-8000-000000000002', pattern: '11001' },
            { id: 'c0000000-0000-4000-8000-000000000003', pattern: '11111' },
          ],
        },
      })
    }
    missedRequests.push(date)
    const reportByDate = {
      [latest]: [lingering],
      [gap]: [lingering, returning],
      [first]: [],
    }
    return route.fulfill({ json: { students: reportByDate[date] ?? null } })
  })

  await page.goto('/')
  const title = arabic ? 'تقرير الغياب' : 'Missed report'
  const trigger = page.locator(journeySelector).getByRole('button', { name: title, exact: true })
  await expect(trigger).toBeVisible()
  expect(missedRequests).toEqual([])
  await trigger.click()
  const report = page.getByRole('dialog', { name: title })
  const date = report.getByRole('combobox', { name: arabic ? 'تاريخ الحضور' : 'Attendance date' })
  await expect(date).toHaveValue(latest)
  expect(
    await date
      .locator('option')
      .evaluateAll((options) =>
        options
          .flatMap((option) => (option instanceof HTMLOptionElement ? [option.value] : []))
          .sort(),
      ),
  ).toEqual(dates)
  await expect(report.getByText(lingering.name, { exact: true })).toBeVisible()
  await expect(report.getByText(lingering.group, { exact: true })).toBeVisible()
  await expect(report.getByText(returning.name, { exact: true })).toHaveCount(0)

  await date.selectOption(gap)
  await expect(report.getByText(returning.name, { exact: true })).toBeVisible()
  if (arabic) await mobileLayout(page)
  await testInfo.attach('dawn-missed-report', {
    body: await page.screenshot(),
    contentType: 'image/png',
  })
  const save = report.getByRole('button', {
    name: arabic ? 'تنزيل تقرير الغياب' : 'Download missed report',
    exact: true,
  })
  const [download] = await Promise.all([page.waitForEvent('download'), save.click()])
  expect(download.suggestedFilename()).toBe(`missed-report-${gap}.png`)
  const path = await download.path()
  const png = await readFile(path)
  expect(png.subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a')
  expect(png.readUInt32BE(16)).toBeGreaterThanOrEqual(800)
  expect(png.readUInt32BE(20)).toBeGreaterThan(200)
  await testInfo.attach('synthetic-missed-report', { path, contentType: 'image/png' })

  await date.selectOption(unavailable)
  await expect(report.getByRole('status')).toContainText(
    arabic
      ? 'لم يعد هذا التاريخ ضمن مسار الحضور.'
      : 'This date is no longer in the attendance journey.',
  )
  await expect(save).toBeDisabled()
  await date.selectOption(first)
  await expect(
    report.getByText(arabic ? 'لم نفتقد أي طالب في هذا التاريخ.' : 'No students missed this date.'),
  ).toBeVisible()
  await expect(save).toBeDisabled()
  await expect(report.getByText(lingering.name, { exact: true })).toHaveCount(0)
  await expect(report.getByText(returning.name, { exact: true })).toHaveCount(0)
  await date.selectOption(latest)
  await expect(report.getByText(lingering.name, { exact: true })).toBeVisible()
  expect(missedRequests).toEqual([latest, gap, unavailable, first, latest])

  await mockSyntheticNotebook(page, {
    role: 'teacher',
    userId: '10000000-0000-4000-8000-000000000002',
  })
  const accountLoaded = page.waitForResponse(
    (response) => new URL(response.url()).pathname === '/api/me',
  )
  await page.evaluate(() => {
    window.dispatchEvent(new StorageEvent('storage', { key: 'halaqa-session-change' }))
  })
  await accountLoaded
  await expect(trigger).toHaveCount(0)
  await expect(report).toHaveCount(0)
  await expect(page.getByText(lingering.name, { exact: true })).toHaveCount(0)
  await expect(page.locator(`${journeySelector} [data-journey-dot]`)).toHaveCount(3)
  expect(missedRequests).toEqual([latest, gap, unavailable, first, latest])
})

test('administrator can export more dates than the homepage shows', async ({ page }, testInfo) => {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  const arabic = testInfo.project.name === 'mobile'
  if (arabic) await page.setViewportSize({ width: 320, height: 568 })
  await page.addInitScript(
    (language) => localStorage.setItem('halaqa-language-preference', language),
    arabic ? 'ar' : 'en',
  )
  const { teacher } = await mockSyntheticNotebook(page)
  const dates = ['2026-11-03', '2026-11-04', '2026-11-05', ...dawnJourney.dates]
  await page.route('**/api/public/dawn-attendance-journey', (route) =>
    route.fulfill({ json: { dates: dates.slice(-5), patterns: { '11111': 1 } } }),
  )
  const exportRequests: string[] = []
  await page.route('**/api/admin/dawn-attendance-journey**', async (route) => {
    expect(await route.request().headerValue('x-user-id')).toBe(teacher.id)
    const days = new URL(route.request().url()).searchParams.get('exportDays')
    if (days === null) {
      return route.fulfill({
        json: {
          dates: dates.slice(-5),
          students: [{ id: 'c0000000-0000-4000-8000-000000000001', pattern: '11111' }],
        },
      })
    }
    exportRequests.push(days)
    return route.fulfill({
      json: {
        dates,
        patterns: { '111111': 1, '100100': 1, '001110': 2, '000010': 1, '000001': 4, '000100': 1 },
      },
    })
  })
  await page.goto('/')
  const chart = page.locator(journeySelector)
  const downloadButton = chart.getByRole('button', {
    name: arabic ? 'تنزيل فيديو الحضور' : 'Download attendance video',
  })
  await expect(downloadButton).toBeVisible()
  expect(exportRequests).toEqual([])
  await expect(chart.locator('[data-journey-station]')).toHaveCount(5)
  const next = chart.getByRole('button', {
    name: arabic ? 'تاريخ الحضور التالي' : 'Next attendance date',
  })
  for (let i = 0; i < 4; i++) await next.click()
  await expect(chart.locator('[data-journey-station][data-open="true"]')).toHaveCount(5)
  await expect(chart.locator('[data-journey-station="4"][data-current="true"]')).toHaveCount(1)
  await expect(chart.locator('[data-journey-dot][data-stop="4"]')).toHaveCount(1)
  await mobileLayout(page)
  await downloadButton.click()
  await page.getByLabel(arabic ? 'عدد تواريخ الحضور' : 'Number of attendance dates').fill('6')
  await page.getByRole('button', { name: arabic ? 'إنشاء الفيديو' : 'Create video' }).click()
  const save = page.getByRole('link', { name: arabic ? 'تنزيل الفيديو' : 'Download video' })
  await expect(save).toBeVisible({ timeout: 22_000 })
  expect(exportRequests).toEqual(['6'])
  const [download] = await Promise.all([page.waitForEvent('download'), save.click()])
  const name = download.suggestedFilename()
  expect(name).toMatch(/\.(mp4|webm)$/)
  const video = await readFile(await download.path())
  expect(video.length).toBeGreaterThan(1000)
  if (name.endsWith('.mp4')) expect(video.toString('ascii', 4, 8)).toBe('ftyp')
  else expect(video.subarray(0, 4).toString('hex')).toBe('1a45dfa3')
  await mkdir('.artifacts/verification', { recursive: true })
  await download.saveAs(
    `.artifacts/verification/dawn-journey-video-${testInfo.project.name}.${name.split('.').at(-1)}`,
  )
})

for (const { language, width, home, app, studentAccess } of [
  {
    language: 'en',
    width: 1280,
    home: 'Homepage',
    app: 'Go to app',
    studentAccess: 'For our students',
  },
  {
    language: 'ar',
    width: 320,
    home: 'الصفحة الرئيسية',
    app: 'الذهاب إلى التطبيق',
    studentAccess: 'لطلابنا',
  },
]) {
  test(`signed-in profile returns through homepage (${language})`, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 })
    await page.addInitScript(
      (value) => localStorage.setItem('halaqa-language-preference', value),
      language,
    )
    await mockSyntheticNotebook(page)
    await page.goto('/?page=app')
    await expect(page.locator('.profile-trigger')).toBeVisible()
    await clickAccountAction(page, home)
    await expect(page).toHaveURL('/')
    await expect(page.locator('.ashbal-home')).toBeVisible()
    const openApp = page.getByRole('region', { name: studentAccess }).getByRole('button', {
      name: app,
      exact: true,
    })
    await expect(openApp).toBeVisible()
    await page.reload()
    await expect(openApp).toBeVisible()
    if (width === 320) await mobileLayout(page)
    await openApp.click()
    await expect(page.locator('.profile-trigger')).toBeVisible()
    await expect(page.locator('.workspace-auth')).toHaveCount(0)
  })
}

test(
  'shows exactly three public Dawn honor roll cards when milestone data is unavailable',
  { tag: '@offline' },
  async ({ page }) => {
    await page.route('**/api/public/dawn-milestones?periods=1', (route) => {
      return route.fulfill({ json: { all: { dates: [], students: [] }, periods: [] } })
    })
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await page.goto('/')
    const section = page.getByRole('region', { name: 'Dawn milestone posters' })
    const titles = ['The tower of steady practice', 'The lantern arch', 'The open gate']
    await expect(section.getByRole('heading', { level: 3 })).toHaveText(titles)
    const cards = section.getByRole('article')
    await expect(cards).toHaveCount(3)
    await expect(section.getByRole('listitem')).toHaveCount(0)
    await offlineCheckpoint(page, 'public')

    await expect(section.locator('svg [data-dawn-lamp]')).toHaveCount(30)
    await expect(section.getByRole('button', { name: 'Pause lantern animation' })).toBeHidden()

    await page.setViewportSize({ width: 320, height: 740 })
    await page.getByRole('button', { name: 'العربية', exact: true }).click()
    const arabic = page.getByRole('region', { name: 'لوحات إنجاز رجال الفجر' })
    await expect(arabic.getByRole('heading', { level: 3 })).toHaveText([
      'برج المواظبة',
      'قوس الفوانيس',
      'البوابة المفتوحة',
    ])
    await expect(arabic.getByText('مستويات الحضور والالتزام')).toBeVisible()
    await mobileLayout(page)
  },
)
