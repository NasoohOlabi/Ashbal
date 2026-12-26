import { loadSite } from '../scripts/site'
import { readFileSync } from 'node:fs'
import { expect, type Page, type TestInfo } from '@playwright/test'

const template = readFileSync(new URL('../rust-sync/src/mcp_consent.html', import.meta.url), 'utf8')

export function consentPage(path: string) {
  const { profile } = loadSite()
  return {
    contentType: 'text/html; charset=utf-8',
    headers: {
      'content-security-policy':
        "default-src 'none'; script-src 'nonce-synthetic'; style-src 'nonce-synthetic'; connect-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
    },
    body: template
      .replaceAll('__SITE_NAME_AR__', profile.nameAr)
      .replaceAll('__SITE_NAME_EN__', profile.nameEn)
      .replaceAll('__SITE_PALETTE__', profile.palette)
      .replaceAll('__ASHBAL_CSP_NONCE__', 'synthetic')
      .replaceAll('__ASHBAL_IS_CONSENT__', String(path === '/mcp/consent')),
  }
}

export async function verifyAttendanceConsent(page: Page, info: TestInfo, language: 'en' | 'ar') {
  const ar = language === 'ar'
  const name = 'Sami Hassan'
  await page.route('**/mcp/consent?*', (route) => route.fulfill(consentPage('/mcp/consent')))
  await page.route('**/api/auth/get-session', (route) =>
    route.fulfill({ json: { user: { id: 'synthetic-user', name } } }),
  )
  await page.route('**/api/device-accounts', (route) => route.fulfill({ json: { accounts: [] } }))
  await page.route('**/api/me', (route) =>
    route.fulfill({ json: { account: { invitationProfile: { requiresSetup: false } } } }),
  )
  const params = new URLSearchParams({
    client_id: 'ashbal-attendance-app',
    scope: 'identity attendance:courses attendance:checkins attendance:profiles',
    signed: 'synthetic-signature',
  })
  await page.goto(`/mcp/consent?${params}`)
  const account = page.locator('#current')
  await expect(account).toContainText(name)
  if (ar) await page.getByRole('button', { name: 'العربية' }).click()
  await expect(page.locator('html')).toHaveAttribute('dir', ar ? 'rtl' : 'ltr')
  await expect(account).toContainText(ar ? 'تم تسجيل الدخول باسم' : 'Signed in as')
  await expect(account).toContainText(name)
  const permissions = page.locator('#permissions').getByRole('listitem')
  await expect(permissions).toHaveText([
    ar ? /معرّف حساب.*الاسم الظاهر/ : /account ID and display name/,
    ar ? /إجماليات حضورها/ : /attendance totals for each course/,
    ar ? /تسجيل حضور الطلاب.*التراجع/ : /Check in students.*undo check-ins/,
    ar ? /قراءة بيانات الاتصال/ : /Read contact details and basic profiles/,
  ])
  const persistence = page.locator('#persistence')
  await expect(persistence).toBeVisible()
  await expect(persistence).toContainText(
    ar ? 'بعد تسجيل الخروج من المتصفح' : 'after you sign out of the browser',
  )
  await expect(persistence).toContainText(ar ? 'لإنهاء الاتصال' : 'Sign out in Masjid Attendance')
  const width = await page.evaluate(() => innerWidth)
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width)
  await info.attach(`attendance-consent-${width}-${language}`, {
    body: await page.screenshot({ scale: 'css', fullPage: true }),
    contentType: 'image/png',
  })
  const accept = page.getByRole('button', { name: ar ? 'السماح بتسجيل الدخول' : 'Allow sign-in' })
  const decline = page.getByRole('button', { name: ar ? 'رفض' : 'Decline' })
  if (width === 320) await accept.scrollIntoViewIfNeeded()
  for (const action of [accept, decline]) {
    await expect(action).toBeInViewport({ ratio: 0.99 })
    expect((await action.boundingBox())?.height).toBeGreaterThanOrEqual(44)
    const lines = await action.evaluate((button) => {
      const label = document.createRange()
      label.selectNodeContents(button)
      return new Set(Array.from(label.getClientRects(), (rect) => rect.top)).size
    })
    expect(lines).toBe(1)
  }

  params.set('scope', 'identity attendance:courses')
  await page.goto(`/mcp/consent?${params}`)
  await expect(accept).toBeVisible()
  await expect(persistence).toBeHidden()
  await expect(permissions).toHaveCount(2)
  await expect(permissions.last()).toContainText(
    ar ? 'ما دامت جلستك نشطة' : 'while your session remains active',
  )
}
