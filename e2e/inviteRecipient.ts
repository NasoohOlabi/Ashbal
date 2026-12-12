import { expect, type Page } from '@playwright/test'
import { mockSyntheticNotebook } from './syntheticNotebook'

const code = 'SyntheticInviteABCDEFGHIJKLMNOPQ'
const cookie = 'synthetic-invite-session=1'
const phone = '+12025550101'

export async function expectSeparateProfileForms(page: Page, language: 'en' | 'ar') {
  const ar = language === 'ar'
  const appearance = page.getByRole('form', { name: ar ? 'الاسم والصورة' : 'Name and photo' })
  const details = page.getByRole('form', { name: ar ? 'البيانات الشخصية' : 'Personal details' })
  await expect(
    appearance.getByRole('button', { name: ar ? 'حفظ التغييرات' : 'Save changes' }),
  ).toBeVisible()
  await expect(
    details.getByRole('button', { name: ar ? 'حفظ البيانات' : 'Save details' }),
  ).toBeVisible()
  const appearanceBox = await appearance.boundingBox()
  const detailsBox = await details.boundingBox()
  if (!appearanceBox || !detailsBox) throw new Error('Missing profile cards')
  expect(detailsBox.y - (appearanceBox.y + appearanceBox.height)).toBeGreaterThanOrEqual(12)
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  return details
}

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
