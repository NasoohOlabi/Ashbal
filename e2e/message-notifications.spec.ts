import { expect, test } from '@playwright/test'
import { mockSiteMessages } from './siteMessagesFixture'

test.use({ trace: 'off' })

for (const language of ['en', 'ar'] as const) {
  test(
    `manage private message notifications in ${language}`,
    { tag: ['@landscape', '@offline'] },
    async ({ page, context }) => {
      const ar = language === 'ar'
      await mockSiteMessages(page, language)
      const endpoint = 'https://fcm.googleapis.com/fcm/send/browser-fixture'
      const publicKey = Buffer.alloc(65, 4).toString('base64url')
      await page.addInitScript(
        ({ endpoint, publicKey }) => {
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
        { endpoint, publicKey },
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
      const title = ar ? 'إشعارات الرسائل' : 'Message notifications'
      const bell = page.getByRole('button', { name: title })
      await bell.click()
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
}
