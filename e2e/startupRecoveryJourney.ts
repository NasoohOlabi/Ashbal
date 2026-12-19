import { expect, type Page, type TestInfo } from '@playwright/test'
import { courseId, mockSyntheticNotebook } from './syntheticNotebook'

export const attendanceUrl = `/?page=app&tab=attendance&course=${courseId}`

export async function collectStartupErrors(page: Page) {
  const errors: string[] = []
  if (page.context().browser()?.browserType().name() !== 'webkit') {
    page.on('pageerror', (error) => errors.push(error.message))
    return errors
  }
  // WebKit also reports cancelled, fully handled fetches as page errors when
  // navigating away. Observe uncaught exceptions and rejections in each document.
  await page.exposeFunction('recordStartupError', (message: string) => {
    errors.push(message)
  })
  await page.addInitScript(() => {
    const report = (message: string) => Reflect.get(window, 'recordStartupError')(message)
    window.addEventListener('error', (event) => report(event.message))
    window.addEventListener('unhandledrejection', (event) => report(String(event.reason)))
  })
  return errors
}

export async function verifyEntryDownload(
  page: Page,
  info: TestInfo,
  language: 'en' | 'ar',
  entry: 'home' | 'station',
) {
  const ar = language === 'ar'
  const home = entry === 'home'
  const errors = await collectStartupErrors(page)
  await page.addInitScript(
    (lang) => localStorage.setItem('halaqa-language-preference', lang),
    language,
  )
  if (home) await mockSyntheticNotebook(page, { role: 'teacher' })
  else
    await page.route('**/attendance-station/status', (route) =>
      route.fulfill({
        json: {
          pairingId: 'A'.repeat(43),
          courseName: 'Synthetic station course',
          date: '2099-01-01',
          expiresAt: '2099-01-01T12:00:00Z',
          nextSequence: 1,
          enabled: true,
        },
      }),
    )
  const chunk = home ? '**/assets/HomePage-*.js' : '**/assets/QrScanner-*.js'
  const response = Promise.withResolvers<void>()
  await page.route(chunk, async (route) => {
    await response.promise
    await route.abort('failed')
  })
  const main = page.getByRole('main')
  try {
    await page.goto(home ? '/' : '/attendance-station', { waitUntil: 'domcontentloaded' })
    await expect(main.getByRole('status')).toContainText(ar ? 'فتح الصفحة' : 'Opening page')
  } finally {
    response.resolve()
  }
  const name = home ? (ar ? 'الذهاب إلى التطبيق' : 'Go to app') : ar ? 'حاول مجدداً' : 'Try again'
  const action = main.getByRole('button', { name, exact: true })
  await expect(action).toBeInViewport({ ratio: 0.99 })
  const box = await action.boundingBox()
  expect(box?.width).toBeGreaterThanOrEqual(44)
  expect(box?.height).toBeGreaterThanOrEqual(44)
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(
    true,
  )
  await info.attach(`interrupted-${entry}-${language}`, {
    body: await page.screenshot({ scale: 'css' }),
    contentType: 'image/png',
  })
  if (!home) await page.unroute(chunk)
  await action.click()
  if (home)
    await expect(
      page.getByRole('navigation', { name: ar ? 'التنقل الرئيسي' : 'Main navigation' }),
    ).toBeVisible()
  else await expect(page.getByText('Synthetic station course')).toBeVisible()
  expect(errors).toEqual([])
}

export async function verifyWorkspaceDownload(page: Page, info: TestInfo, language: 'en' | 'ar') {
  const ar = language === 'ar'
  await mockSyntheticNotebook(page, { role: 'teacher' })
  await page.addInitScript(
    (lang) => localStorage.setItem('halaqa-language-preference', lang),
    language,
  )
  const chunk = '**/assets/Workspace-*.js'
  await page.route(chunk, (route) => route.abort('failed'))
  await page.goto(attendanceUrl)
  const main = page.getByRole('main')
  await expect(main.getByRole('status')).toContainText(ar ? 'تنزيل' : 'download')
  await expect(main.getByText('Omar')).toHaveCount(0)
  const retry = main.getByRole('button', { name: ar ? 'حاول مجدداً' : 'Try again', exact: true })
  await expect(retry).toBeInViewport({ ratio: 0.99 })
  const box = await retry.boundingBox()
  expect(box?.width).toBeGreaterThanOrEqual(44)
  expect(box?.height).toBeGreaterThanOrEqual(44)
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(
    true,
  )
  await info.attach(`interrupted-download-${language}`, {
    body: await page.screenshot({ scale: 'css' }),
    contentType: 'image/png',
  })
  await page.unroute(chunk)
  if (ar) await retry.click()
  else await page.evaluate(() => window.dispatchEvent(new Event('online')))
  await expect(main.getByRole('button', { name: 'Omar', exact: true })).toBeVisible()
  await expect(page).toHaveURL(new RegExp(`course=${courseId}`))
}

export async function verifyNotebookRecovery(page: Page, info: TestInfo, language: 'en' | 'ar') {
  const ar = language === 'ar'
  await page.addInitScript((lang) => {
    localStorage.setItem('halaqa-language-preference', lang)
    Object.defineProperty(navigator, 'standalone', { value: true })
  }, language)
  await mockSyntheticNotebook(page, { role: 'teacher' })
  let unavailable = true
  const resume = Promise.withResolvers<void>()
  await page.route('**/api/notebook*', async (route) => {
    if (unavailable) return route.fulfill({ status: 503, json: {} })
    await resume.promise
    return route.fallback()
  })
  const failed = page.waitForResponse('**/api/notebook*')
  await page.goto(attendanceUrl)
  await (await failed).finished()
  const main = page.getByRole('main')
  const navigation = page.getByRole('navigation', {
    name: ar ? 'التنقل الرئيسي' : 'Main navigation',
  })
  const retry = main.getByRole('button', { name: ar ? 'حاول مجدداً' : 'Try again', exact: true })
  await expect(retry).toBeVisible()
  await expect(main).not.toContainText(ar ? 'تعذّر إكمال الطلب' : 'The request failed')
  await expect(navigation).toBeVisible()
  await expect(
    main.getByRole('heading', { name: ar ? 'الحضور' : 'Attendance', exact: true }),
  ).toBeVisible()
  await expect(main.getByRole('status')).toContainText(ar ? 'هذا الجهاز' : 'this device')
  await expect(main.locator('table, .workspace-metrics, .dashboard')).toHaveCount(0)
  await expect(retry).toBeInViewport({ ratio: 0.99 })
  const box = await retry.boundingBox()
  expect(box?.width).toBeGreaterThanOrEqual(44)
  expect(box?.height).toBeGreaterThanOrEqual(44)
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(
    true,
  )
  await info.attach(`recovery-${language}`, {
    body: await page.screenshot({ scale: 'css' }),
    contentType: 'image/png',
  })
  await navigation.getByRole('button', { name: ar ? 'الطلاب' : 'Students' }).click()
  await expect(
    main.getByRole('heading', { name: ar ? 'الطلاب' : 'Students', exact: true }),
  ).toBeVisible()
  await expect(main.getByText('Omar')).toHaveCount(0)
  await navigation.getByRole('button', { name: ar ? 'الحضور' : 'Attendance' }).click()
  await expect(page).toHaveURL(new RegExp(`course=${courseId}`))
  await expect(retry).toBeVisible()
  unavailable = false
  try {
    if (ar) await retry.click()
    else await page.evaluate(() => window.dispatchEvent(new Event('online')))
  } finally {
    resume.resolve()
  }
  await expect(main.getByRole('button', { name: 'Omar', exact: true })).toBeVisible()
  await expect(retry).toHaveCount(0)
}
