import { expect, test, type Page } from '@playwright/test'
import { clickAccountAction } from './profileActions'

test.use({ trace: 'off' })

const initData = 'auth_date=1&hash=synthetic-launch'
const attempt = 'synthetic-telegram-attempt'
const launch = `#tgWebAppData=${encodeURIComponent(initData)}&tgWebAppVersion=6.9&tgWebAppPlatform=android`
const telegramEndpoint = '**/api/auth/sign-in/telegram'

async function nativeBridge(page: Page) {
  await page.addInitScript(() => {
    Object.assign(window, {
      TelegramWebviewProxy: {
        postEvent(event: string, data: string) {
          if (data === '""') document.documentElement.dataset.telegramEvent = event
        },
      },
    })
  })
}

test('Telegram signs in from the public landing page and refreshes the session', async ({
  page,
}, testInfo) => {
  await nativeBridge(page)
  if (testInfo.project.name === 'mobile') await page.setViewportSize({ width: 320, height: 568 })
  const requests: unknown[] = []
  let releaseBegin = () => {}
  const holdBegin = new Promise<void>((resolve) => {
    releaseBegin = resolve
  })
  let finished = false
  let finishRequests = 0
  const userId = '10000000-0000-4000-8000-000000000001'
  await page.route('**/api/auth/get-session**', (route) => {
    const now = new Date().toISOString()
    return route.fulfill({
      json: finished
        ? {
            user: {
              id: userId,
              name: 'Synthetic Student',
              email: 'student@example.test',
              emailVerified: true,
              createdAt: now,
              updatedAt: now,
            },
            session: {
              id: 'synthetic-session',
              userId,
              token: 'synthetic-session-token',
              expiresAt: new Date(Date.now() + 3600000).toISOString(),
              createdAt: now,
              updatedAt: now,
            },
          }
        : null,
    })
  })
  await page.route('**/api/me', (route) => {
    expect(route.request().headers()['x-user-id']).toBe(userId)
    return route.fulfill({ status: 403, json: {} })
  })
  await page.route(telegramEndpoint, async (route) => {
    requests.push(route.request().postDataJSON())
    if (requests.length === 1) {
      await holdBegin
      return route.fulfill({ json: { attempt } })
    }
    if (finishRequests++ === 0) return route.fulfill({ status: 202, json: {} })
    finished = true
    return route.fulfill({ json: {} })
  })
  await page.goto(`/${launch}`)
  await expect(page).toHaveURL(/\/$/)
  await page.getByRole('button', { name: 'Sign in', exact: true }).click()
  await expect(page).toHaveURL(/\?page=app$/)
  const telegram = page.getByRole('button', { name: 'Sign in with Telegram', exact: true })
  await expect(telegram).toHaveAccessibleDescription(/verified sign-in phone/)
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  await clickAccountAction(page, 'العربية')
  await expect(
    page.getByRole('button', { name: 'تسجيل الدخول باستخدام تيليجرام', exact: true }),
  ).toHaveAccessibleDescription(/حسابك المفعّل/)
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  await clickAccountAction(page, 'English')
  await expect(page.getByLabel('Phone number', { exact: true })).toBeEmpty()
  await expect(page.getByLabel('Password', { exact: true })).toBeEmpty()
  await telegram.click()
  await expect.poll(() => requests).toEqual([{ action: 'begin', initData }])
  await expect(page.locator('html')).toHaveAttribute('data-telegram-event', 'web_app_ready')
  releaseBegin()
  await expect(page.locator('html')).toHaveAttribute('data-telegram-event', 'web_app_request_phone')
  await page.evaluate(() => {
    const { receiveEvent } = Reflect.get(window, 'TelegramGameProxy')
    receiveEvent('phone_requested', { status: 'sent' })
  })
  await expect(page.getByRole('alert')).toContainText('awaiting approval')
  expect(requests).toEqual([
    { action: 'begin', initData },
    { action: 'finish', attempt },
    { action: 'finish', attempt },
  ])
  const stored = await page.evaluate(() => JSON.stringify([localStorage, sessionStorage]))
  expect(stored).not.toContain(initData)
  expect(stored).not.toContain(attempt)
})

test('Telegram decline cancels the attempt and keeps password sign-in available', async ({
  page,
}) => {
  await nativeBridge(page)
  const requests: unknown[] = []
  await page.route('**/api/auth/get-session**', (route) => route.fulfill({ json: null }))
  await page.route(telegramEndpoint, (route) => {
    requests.push(route.request().postDataJSON())
    return route.fulfill({ json: requests.length === 1 ? { attempt } : {} })
  })
  await page.goto(`/?page=app${launch}`)
  await page.getByRole('button', { name: 'Sign in with Telegram' }).click()
  await expect(page.locator('html')).toHaveAttribute('data-telegram-event', 'web_app_request_phone')
  await page.evaluate(() => {
    const { WebView } = Reflect.get(window, 'Telegram')
    WebView.receiveEvent('phone_requested', { status: 'cancelled' })
  })
  await expect(page.getByRole('alert')).toContainText('Phone sharing was cancelled.')
  await expect(page.getByRole('button', { name: 'Sign in', exact: true })).toBeEnabled()
  await expect
    .poll(() => requests)
    .toEqual([
      { action: 'begin', initData },
      { action: 'cancel', attempt },
    ])
})

test('A missing Telegram bridge offers password fallback only for Mini App launches', async ({
  page,
}) => {
  await page.route('**/api/auth/get-session**', (route) => route.fulfill({ json: null }))
  await page.goto('/?page=app')
  await expect(page.getByRole('button', { name: 'Sign in', exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Sign in with Telegram' })).toHaveCount(0)
  await expect(page.getByText('Reopen Ashbal', { exact: false })).toHaveCount(0)
  await page.goto('/')
  await page.goto(`/?page=app${launch}`)
  await expect(page.getByText('Reopen Ashbal', { exact: false })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Sign in', exact: true })).toBeEnabled()
})
