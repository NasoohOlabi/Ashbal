import { expect, type Page } from '@playwright/test'
import { mockSyntheticNotebook } from './syntheticNotebook'

const code = 'SyntheticInviteABCDEFGHIJKLMNOPQ'
const cookie = 'synthetic-invite-session=1'
const phone = '+12025550101'

export function syntheticInvitation() {
  let submissions = 0
  let password: string | null = null
  return {
    code,
    href: `/?page=app#invite=${code}`,
    submissions: () => submissions,
    async mock(page: Page, options?: Parameters<typeof mockSyntheticNotebook>[1]) {
      const { teacher } = await mockSyntheticNotebook(page, { role: 'teacher', ...options })
      const userId = teacher.id
      const now = new Date().toISOString()
      const session = {
        user: {
          id: userId,
          name: teacher.name,
          image: null,
          email: 'synthetic@example.test',
          emailVerified: true,
          createdAt: now,
          updatedAt: now,
        },
        session: {
          id: 'synthetic-session',
          userId,
          token: 'opaque-session',
          expiresAt: new Date(Date.now() + 3600000).toISOString(),
          createdAt: now,
          updatedAt: now,
        },
      }
      await page.route('**/api/auth/sign-in/invitation', (route) => {
        expect(route.request().method()).toBe('POST')
        expect(route.request().postDataJSON()).toEqual({ code })
        submissions++
        return submissions === 1
          ? route.fulfill({
              json: session,
              headers: { 'set-cookie': `${cookie}; Path=/; HttpOnly` },
            })
          : route.fulfill({ status: 401, json: { error: 'Invalid invitation' } })
      })
      await page.route('**/api/auth/get-session', async (route) => {
        const signedIn = (await route.request().headerValue('cookie'))?.includes(cookie)
        return route.fulfill({ json: signedIn ? session : null })
      })
      await page.route('**/api/me', (route) =>
        route.fulfill({
          json: {
            account: {
              ...teacher,
              invitationProfile: {
                verifiedPhone: phone,
                phone: null,
                requiresSetup: false,
                hasPassword: password !== null,
              },
            },
          },
        }),
      )
      await page.route('**/api/me/invitation-profile', (route) => {
        const body = route.request().postDataJSON()
        expect(body).toEqual({ phone, newPassword: 'new-synthetic-password' })
        password = body.newPassword
        return route.fulfill({ json: { saved: true } })
      })
    },
  }
}
