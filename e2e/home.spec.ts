import { clickAccountAction } from './profileActions'
import { mockSyntheticNotebook } from './syntheticNotebook'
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
    await page.reload()
    await expect(page.getByRole('heading', { name: 'Sign in', exact: true })).toBeVisible()
    await expect(html).toHaveAttribute('lang', 'en')
    await expect(html).toHaveAttribute('dir', 'ltr')
    await expect(html).toHaveAttribute('data-theme', 'dark')
    await expect(theme).toHaveValue('dark')
    await page.goto('/')
    await expect(html).toHaveAttribute('data-theme', 'dark')
    await expect(home).not.toHaveCSS('background-color', lightBackground)
  })
})

async function mobileLayout(page: Page) {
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
  expect(
    await page
      .locator('input:visible:not([type=checkbox]), select:visible, textarea:visible')
      .evaluateAll((elements) =>
        elements.every((element) => parseFloat(getComputedStyle(element).fontSize) >= 16),
      ),
  ).toBe(true)
}

test('public Ashbal homepage is bilingual, phone friendly and separate from the app', async ({
  page,
}, testInfo) => {
  const external: string[] = []
  const failures: string[] = []
  page.on('request', (request) => {
    if (new URL(request.url()).hostname !== '127.0.0.1') external.push(request.url())
  })
  page.on('pageerror', (error) => failures.push(error.message))
  const attendance = [12, 10, 10, 10, 8, 7, 6, 5, 4, 3].map((presentDays, index) => ({
    rank: [1, 2, 3, 3, 5, 6, 7, 8, 9, 10][index],
    presentDays,
  }))
  await page.route('**/api/public/dawn-attendance', (route) =>
    route.fulfill({ json: { attendance } }),
  )
  await page.emulateMedia({ reducedMotion: 'reduce' })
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
  const race = page.locator('.home-race')
  await expect(race).toBeVisible()
  await expect(race.locator('progress')).toHaveCount(10)
  await expect(race.locator('.home-race-rank')).toHaveText([
    '1',
    '2',
    '3',
    '3',
    '5',
    '6',
    '7',
    '8',
    '9',
    '10',
  ])
  await expect(race.locator('.home-race-total')).toHaveText(
    attendance.map(({ presentDays }) => String(presentDays)),
  )
  await expect(race.locator('progress').first()).toHaveAttribute('max', '12')
  const racers = race.locator('img.home-race-horse')
  await expect(racers).toHaveCount(attendance.length)
  await expect
    .poll(() =>
      racers.evaluateAll((images) =>
        images.every(
          (image) => image instanceof HTMLImageElement && image.complete && image.naturalWidth > 0,
        ),
      ),
    )
    .toBe(true)
  const horse = race.locator('.home-race-horse-position').first()
  const settled = await horse.evaluate((element) => getComputedStyle(element).transform)
  await page.waitForTimeout(300)
  await expect
    .poll(() => horse.evaluate((element) => getComputedStyle(element).transform))
    .toBe(settled)
  await expect(race.getByRole('button', { name: 'Replay race' })).toHaveCount(0)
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
    await expect(race.getByRole('heading')).toHaveText(
      language === 'العربية' ? 'أفضل ١٠ حسب الحضور' : 'Top 10 by attendance',
    )
    const arabic = language === 'العربية'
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
      const courseLinks = page.getByRole('navigation', {
        name: arabic ? 'معلومات الدورة' : 'Course information',
      })
      // Read all three regions together so viewport scrolling cannot shift the origin between reads.
      const [linksBox, studentBox, raceBox] = await courseLinks
        .or(studentAccess)
        .or(race)
        .evaluateAll((regions) =>
          regions.map((region) => {
            const { left, right, top, bottom } = region.getBoundingClientRect()
            return { left, right, top, bottom }
          }),
        )
      if (!linksBox || !studentBox || !raceBox) throw new Error('Missing homepage regions')
      const linkCenters = await courseLinks.getByRole('link').evaluateAll((links) =>
        links.map((link) => {
          const { top, height } = link.getBoundingClientRect()
          return top + height / 2
        }),
      )
      expect(linkCenters).toHaveLength(2)
      expect(linkCenters[0]).toBeCloseTo(linkCenters[1], 0)
      expect(studentBox.top).toBeGreaterThanOrEqual(linksBox.bottom)
      if (viewport.width < 800) {
        expect(raceBox.top).toBeGreaterThanOrEqual(studentBox.bottom)
        const curriculum = await page.locator('#how-it-works').boundingBox()
        const board = await race.boundingBox()
        if (!curriculum || !board) throw new Error('Missing course outline or race board')
        expect(curriculum.y).toBeGreaterThanOrEqual(board.y + board.height)
      } else {
        if (arabic) expect(raceBox.right).toBeLessThan(studentBox.left)
        else expect(raceBox.left).toBeGreaterThan(studentBox.right)
        expect(raceBox.top).toBeLessThan(linksBox.top)
      }
      await expect
        .poll(
          () =>
            racers.evaluateAll((images) => {
              const distances = images.map((image) => {
                const track = image.closest('.home-race-track')
                if (!track) throw new Error('Missing race track')
                const lane = track.getBoundingClientRect()
                const horse = image.getBoundingClientRect()
                const rightToLeft = getComputedStyle(track).direction === 'rtl'
                const mirrored = new DOMMatrix(getComputedStyle(image).transform).a < 0
                return {
                  distance: rightToLeft ? lane.right - horse.right : horse.left - lane.left,
                  clearance: rightToLeft ? horse.left - lane.left : lane.right - horse.right,
                  fits: horse.top >= lane.top && horse.bottom <= lane.bottom,
                  facesFinish: mirrored === rightToLeft,
                }
              })
              const [leader, second, third, fourth, ...rest] = distances
              return {
                fits: distances.every(
                  ({ distance, clearance, fits, facesFinish }) =>
                    distance >= 0 && clearance >= 7 && fits && facesFinish,
                ),
                leaderAtFinish: leader.clearance <= 9,
                ranked: leader.distance > second.distance && fourth.distance > rest[0].distance,
                tied:
                  Math.abs(second.distance - third.distance) < 0.1 &&
                  Math.abs(third.distance - fourth.distance) < 0.1,
              }
            }),
          { message: `Race geometry in ${language} at ${viewport.width}px` },
        )
        .toEqual({ fits: true, leaderAtFinish: true, ranked: true, tied: true })
      expect(
        await race.evaluate((element) => {
          const box = element.getBoundingClientRect()
          return box.left >= 0 && box.right <= innerWidth && box.height > 0
        }),
      ).toBe(true)
      if (viewport.width === 320 || viewport.width === 1440) {
        await page.evaluate(() => window.scrollTo(0, 0))
        await page.screenshot({
          path: `.artifacts/verification/home-race-${language === 'العربية' ? 'ar' : 'en'}-${viewport.width}.png`,
          fullPage: viewport.width === 320,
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
  await expect(race).toHaveCount(0)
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
        await mobileLayout(page)
        await page.screenshot({
          path: `.artifacts/verification/sign-in-${language}-${colorScheme}-${width}-${testInfo.project.name}.png`,
        })
      }
    }
  }
})

test('attendance race handles empty and malformed public responses', async ({ page }) => {
  let response: unknown = { attendance: [] }
  await page.route('**/api/public/dawn-attendance', (route) => route.fulfill({ json: response }))
  await page.goto('/')
  const race = page.locator('.home-race')
  await expect(race.getByRole('status')).toHaveText('No attendance recorded yet.')
  response = { attendance: [{ rank: 1, presentDays: 12, displayName: 'Private name' }] }
  await page.reload()
  await expect(race.getByRole('status')).toHaveText('Attendance is unavailable right now.')
  await expect(race).not.toContainText('Private name')
  await expect(race.locator('progress')).toHaveCount(0)
  response = {
    attendance: [
      { rank: 1, presentDays: 4 },
      { rank: 2, presentDays: 10 },
    ],
  }
  await page.reload()
  await expect(race.getByRole('status')).toHaveText('Attendance is unavailable right now.')
})

test('attendance racers gallop into view and replay without fetching again', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 180 })
  await page.addInitScript(() => localStorage.setItem('halaqa-theme', 'dark'))
  let requests = 0
  await page.route('**/api/public/dawn-attendance', (route) => {
    requests += 1
    return route.fulfill({
      json: {
        attendance: Array.from({ length: 10 }, (_, index) => ({
          rank: index + 1,
          presentDays: 12 - index,
        })),
      },
    })
  })
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  await page.goto('/')
  const race = page.locator('.home-race')
  const horse = race.locator('.home-race-horse-position').first()
  const sprite = horse.locator('.home-race-horse-sprite')
  const replay = race.getByRole('button', { name: 'Replay race' })
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
  await expect(replay).toBeVisible()
  await race.locator('.home-race-track').nth(4).scrollIntoViewIfNeeded()
  await expect(race).toHaveClass(/home-race-running/)
  await expect(sprite).toBeVisible()
  await sprite.evaluate((image: HTMLImageElement) => image.decode())
  const readPose = () =>
    sprite.evaluate((image) => {
      const artwork = image.parentElement
      if (!artwork) throw new Error('Missing horse artwork window')
      return Math.round(image.getBoundingClientRect().left - artwork.getBoundingClientRect().left)
    })
  const pose = await readPose()
  await expect.poll(readPose).not.toBe(pose)
  await expect(race).not.toHaveClass(/home-race-running/, { timeout: 5000 })
  await expect(sprite).toBeHidden()
  const settled = await horse.evaluate((element) => element.getBoundingClientRect().x)
  const fitsDuringResize = await race.evaluate((board) => {
    board.style.width = '220px'
    const fits = board.scrollWidth <= board.clientWidth + 1
    board.style.removeProperty('width')
    return fits
  })
  expect(fitsDuringResize).toBe(true)
  await replay.click()
  await expect(race).toHaveClass(/home-race-running/)
  const start = await horse.evaluate((element) => element.getBoundingClientRect().x)
  await expect
    .poll(() => horse.evaluate((element) => element.getBoundingClientRect().x))
    .toBeGreaterThan(start + 1)
  await expect(race).not.toHaveClass(/home-race-running/, { timeout: 5000 })
  expect(await horse.evaluate((element) => element.getBoundingClientRect().x)).toBeCloseTo(
    settled,
    0,
  )
  expect(requests).toBe(1)
})

test('race fits scoped staff names and keeps tied totals aligned', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 320, height: 800 })
  await page.addInitScript(() => localStorage.setItem('halaqa-language-preference', 'ar'))
  await page.emulateMedia({ reducedMotion: 'reduce' })
  const userId = '10000000-0000-4000-8000-000000000001'
  const names = [
    'طالب الاختبار ذو الاسم الطويل للتحقق من التفاف النص',
    'أحمد الاختبار',
    'نور الاختبار',
    'مروان الاختبار',
    'عمر الاختبار',
    'خالد الاختبار',
    'يحيى الاختبار',
    'أنس الاختبار',
    'يوسف الاختبار',
  ]
  const attendance = Array.from({ length: 10 }, (_, index) => ({ rank: index + 1, presentDays: 1 }))
  let allowed = true
  let privateRequests = 0
  await mockSyntheticNotebook(page, { role: 'teacher' })
  await page.route('**/api/public/dawn-attendance', (route) =>
    route.fulfill({ json: { attendance } }),
  )
  await page.route('**/api/dawn-attendance', (route) => {
    privateRequests += 1
    expect(route.request().headers()['x-user-id']).toBe(userId)
    return allowed
      ? route.fulfill({
          json: {
            attendance: attendance.map((entry, index) => ({ ...entry, displayName: names[index] })),
          },
        })
      : route.fulfill({ status: 403, json: { error: 'Forbidden' } })
  })
  await page.goto('/')
  const race = page.locator('.home-race')
  await expect(race.locator('.home-race-name')).toHaveText(names)
  await expect(race.getByRole('progressbar')).toHaveCount(10)
  await expect(race.locator('.home-race-horse-sprite:visible')).toHaveCount(0)

  for (const width of [320, 1440]) {
    await page.setViewportSize({ width, height: 900 })
    await mobileLayout(page)
    await expect
      .poll(() =>
        race.locator('.home-race-horse').evaluateAll((horses) => {
          const lanes = horses.map((horse) => {
            const lane = horse.closest('.home-race-track')?.getBoundingClientRect()
            if (!lane) throw new Error('Missing race track')
            return {
              start: lane.right,
              left: lane.left,
              finish: horse.getBoundingClientRect().left,
            }
          })
          return lanes.every(
            ({ start, left, finish }) =>
              Math.abs(start - lanes[0].start) < 0.1 &&
              finish - left >= 7 &&
              Math.abs(finish - lanes[0].finish) < 0.1,
          )
        }),
      )
      .toBe(true)
    if (width === 1440) {
      const board = await race.boundingBox()
      expect(board?.height).toBeLessThan(640)
      const secondRow = race.locator('.home-race-lanes li').nth(1)
      const [name, track] = await Promise.all([
        secondRow.locator('.home-race-name').boundingBox(),
        secondRow.locator('.home-race-track').boundingBox(),
      ])
      if (!name || !track) throw new Error('Missing named race row')
      expect(name.x).toBeGreaterThanOrEqual(track.x + track.width)
      expect(name.y + name.height / 2).toBeCloseTo(track.y + track.height / 2, 0)
    }
    await page.screenshot({
      path: `.artifacts/verification/home-race-named-ar-${width}-${testInfo.project.name}.png`,
      fullPage: true,
    })
  }

  allowed = false
  await page.reload()
  await expect.poll(() => privateRequests).toBeGreaterThanOrEqual(2)
  await expect(race.getByRole('progressbar')).toHaveCount(10)
  await expect(race.locator('.home-race-name')).toHaveCount(0)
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
