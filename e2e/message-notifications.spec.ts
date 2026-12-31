import { expect, test, type Page } from '@playwright/test'
import { mockSiteMessages } from './siteMessagesFixture'

test.use({ trace: 'off' })

async function openInbox(
  page: Page,
  language: 'en' | 'ar',
  permission: NotificationPermission = 'default',
) {
  await mockSiteMessages(page, language)
  const endpoint = 'https://fcm.googleapis.com/fcm/send/browser-fixture'
  const publicKey = Buffer.alloc(65, 4).toString('base64url')
  await page.addInitScript(
    ({ endpoint, publicKey, permission }) => {
      Object.defineProperty(Notification, 'permission', { value: permission })
      let current: object | null = null
      const key = Uint8Array.from(atob(publicKey), (character) => character.charCodeAt(0))
      PushManager.prototype.getSubscription = () =>
        Promise.resolve(current as PushSubscription | null)
      PushManager.prototype.subscribe = function (options) {
        if (!navigator.userActivation.isActive || !options?.userVisibleOnly)
          throw new Error('Push requires a user gesture and visible notifications')
        current = {
          endpoint,
          options: { applicationServerKey: key.buffer },
          toJSON: () => ({ endpoint, keys: { p256dh: 'fixture', auth: 'fixture' } }),
        }
        return Promise.resolve(current as PushSubscription)
      }
    },
    { endpoint, publicKey, permission },
  )
  let enabled = false
  const actions: string[] = []
  await page.route('**/api/messages/direct/push', (route) => {
    if (route.request().method() === 'GET') return route.fulfill({ json: { publicKey } })
    const request = route.request().postDataJSON()
    actions.push(request.action)
    if (request.action === 'enable') {
      expect(request).toMatchObject({ language, subscription: { endpoint } })
      enabled = true
    } else {
      expect(request.endpoint).toBe(endpoint)
      if (request.action === 'disable') enabled = false
    }
    return route.fulfill({ json: { enabled } })
  })
  await page.goto('/?page=app&view=messages')
  return actions
}

for (const language of ['en', 'ar'] as const) {
  test(
    `manage private message notifications in ${language}`,
    { tag: ['@landscape', '@offline'] },
    async ({ page, context }) => {
      const ar = language === 'ar'
      const title = ar ? 'إشعارات الرسائل' : 'Message notifications'
      const bell = page.getByRole('button', { name: title })
      const actions = await openInbox(page, language)
      await expect(page.getByText(ar ? 'أحمد سالم' : 'Sample Learner').first()).toBeVisible()
      const card = page.getByRole('region', { name: ar ? 'تحب ننبّهك؟' : 'Want a little nudge?' })
      await expect(card).toBeVisible()
      await test.info().attach('Inbox', {
        body: await page.screenshot({ scale: 'css' }),
        contentType: 'image/png',
      })
      await card.scrollIntoViewIfNeeded()
      await expect(card).toBeInViewport({ ratio: 1 })
      await test.info().attach('Notification card', {
        body: await page.screenshot({ scale: 'css' }),
        contentType: 'image/png',
      })
      expect(actions).toEqual([])

      await bell.click()
      await expect(card).toHaveCount(0)
      const dialog = page.getByRole('dialog', { name: title })
      const enable = dialog.getByRole('button', {
        name: ar ? 'تفعيل الإشعارات' : 'Enable notifications',
      })
      const disable = dialog.getByRole('button', {
        name: ar ? 'إيقاف الإشعارات' : 'Disable notifications',
      })
      await expect(dialog).toHaveAttribute('dir', ar ? 'rtl' : 'ltr')
      await expect(enable).toBeInViewport()
      await enable.click()
      await expect(disable).toBeVisible()
      await dialog.getByRole('button', { name: ar ? 'إغلاق' : 'Close', exact: true }).click()
      await bell.click()
      await expect(disable).toBeVisible()
      await context.setOffline(true)
      await expect(dialog).toHaveCount(0)
      await expect(bell).toHaveCount(0)
      expect(actions).toEqual(['enable', 'status'])

      await context.setOffline(false)
      await bell.click()
      await disable.click()
      await expect(enable).toBeVisible()
      expect(actions).toEqual(['enable', 'status', 'status', 'disable'])
    },
  )

  test(`enable directly from the ${language} inbox`, { tag: '@landscape' }, async ({ page }) => {
    const actions = await openInbox(page, language)
    const button = page.getByRole('button', {
      name: language === 'ar' ? 'تفعيل الإشعارات' : 'Enable notifications',
    })
    await button.click()
    await expect(button).toHaveCount(0)
    await expect(page.getByRole('dialog')).toHaveCount(0)
    expect(actions).toEqual(['enable'])
  })
}

test(
  'disconnecting hides the notification invitation without replaying it',
  { tag: '@offline' },
  async ({ page, context }) => {
    const actions = await openInbox(page, 'en')
    const card = page.getByRole('region', { name: 'Want a little nudge?' })
    await expect(card).toBeVisible()
    await context.setOffline(true)
    await expect(card).toHaveCount(0)
    await context.setOffline(false)
    await expect(page.getByText('Sample Learner')).toBeVisible()
    await expect(card).toHaveCount(0)
    expect(actions).toEqual([])
  },
)

test('closing browser permission quietly dismisses the card', async ({ page }) => {
  const actions = await openInbox(page, 'en')
  const enable = page.getByRole('button', { name: 'Enable notifications' })
  await expect(enable).toBeVisible()
  await page.evaluate(() => {
    PushManager.prototype.subscribe = () =>
      Promise.reject(new DOMException('Dismissed', 'NotAllowedError'))
  })
  await enable.click()
  await expect(enable).toHaveCount(0)
  await expect(page.getByText('Could not update notifications.', { exact: false })).toHaveCount(0)
  expect(actions).toEqual([])
})

test('snooze for a week, then opt out while keeping manual settings', async ({ page }) => {
  const now = Date.now()
  await page.clock.setFixedTime(now)
  const reads: string[] = []
  page.on('request', (request) => {
    if (request.url().endsWith('/api/messages/direct/push')) reads.push(request.method())
  })
  const actions = await openInbox(page, 'en')
  const later = page.getByRole('button', { name: 'Not now' })
  await later.click()
  await expect(later).toHaveCount(0)
  async function revisit(days: number) {
    await page.clock.setFixedTime(now + days * 86_400_000)
    await page.reload()
    await expect(page.getByText('Sample Learner')).toBeVisible()
  }
  await revisit(6)
  await expect(later).toHaveCount(0)
  expect(reads).toEqual(['GET'])
  await revisit(8)
  await page.getByRole('button', { name: 'Never ask again' }).click()
  await expect(later).toHaveCount(0)
  await revisit(365)
  await expect(later).toHaveCount(0)
  expect(reads).toEqual(['GET', 'GET'])
  expect(actions).toEqual([])
  await page.getByRole('button', { name: 'Message notifications' }).click()
  await expect(
    page.getByRole('dialog').getByRole('button', { name: 'Enable notifications' }),
  ).toBeVisible()
})

for (const permission of ['denied', 'granted'] as const) {
  test(`skip the invitation for ${permission} permission`, async ({ page }) => {
    const requests: string[] = []
    page.on('request', (request) => {
      if (request.url().endsWith('/api/messages/direct/push')) requests.push(request.method())
    })
    await openInbox(page, 'en', permission)
    await expect(page.getByText('Sample Learner')).toBeVisible()
    await expect(page.getByRole('button', { name: 'Not now' })).toHaveCount(0)
    expect(requests).toEqual([])
  })
}
