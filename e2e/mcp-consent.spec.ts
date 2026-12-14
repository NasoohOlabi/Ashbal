import { readFileSync } from 'node:fs'
import { expect, test } from '@playwright/test'

const template = readFileSync(new URL('../rust-sync/src/mcp_consent.html', import.meta.url), 'utf8')

function consentPage(path: string) {
  return {
    contentType: 'text/html; charset=utf-8',
    headers: {
      'content-security-policy':
        "default-src 'none'; script-src 'nonce-synthetic'; style-src 'nonce-synthetic'; connect-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
    },
    body: template
      .replaceAll('__ASHBAL_CSP_NONCE__', 'synthetic')
      .replaceAll('__ASHBAL_IS_CONSENT__', String(path === '/mcp/consent')),
  }
}

for (const { viewport, hasTouch, size } of [
  { viewport: { width: 320, height: 800 }, hasTouch: true, size: '320px' },
  { viewport: { width: 800, height: 360 }, hasTouch: true, size: '800×360' },
  { viewport: { width: 1440, height: 800 }, hasTouch: false, size: '1440px' },
]) {
  for (const language of ['en', 'ar']) {
    for (const path of ['/mcp/login', '/mcp/consent']) {
      test(`MCP setup handoff at ${path} ${size} ${language}`, async ({
        browser,
        baseURL,
      }, testInfo) => {
        const context = await browser.newContext({
          viewport,
          hasTouch,
          storageState: { cookies: [], origins: [] },
        })
        let pending = true
        let consentQuery = ''
        let signInBody: unknown
        await context.route('**/*', async (route) => {
          const request = route.request()
          const url = new URL(request.url())
          if (url.pathname === '/mcp/consent' || url.pathname === '/mcp/login') {
            await route.fulfill(consentPage(url.pathname))
          } else if (url.pathname === '/api/auth/get-session') {
            await route.fulfill({ json: { user: { id: 'synthetic-user', name: 'Synthetic' } } })
          } else if (url.pathname === '/api/auth/sign-in/phone') {
            signInBody = request.postDataJSON()
            await route.fulfill({ status: 401, json: { error: 'Invalid credentials' } })
          } else if (url.pathname === '/api/device-accounts') {
            await route.fulfill({ json: { accounts: [] } })
          } else if (url.pathname === '/api/me') {
            expect(request.headers()['x-user-id']).toBe('synthetic-user')
            await route.fulfill({
              json: { account: { invitationProfile: { requiresSetup: pending } } },
            })
          } else if (url.pathname === '/' && url.search === '?page=app') {
            await route.fulfill({
              contentType: 'text/html',
              body: '<button>Complete setup</button><script>document.querySelector("button").onclick=()=>fetch("/synthetic-complete",{method:"POST"})</script>',
            })
          } else if (url.pathname === '/synthetic-complete') {
            pending = false
            await route.fulfill({ json: { saved: true } })
          } else if (
            url.pathname === '/api/auth/oauth2/consent' ||
            url.pathname === '/api/auth/oauth2/continue'
          ) {
            consentQuery = JSON.parse(request.postData() || '{}').oauth_query
            await route.fulfill({ json: { url: '/synthetic-finished' } })
          } else {
            await route.fulfill({ contentType: 'text/html', body: 'Finished' })
          }
        })
        const page = await context.newPage()
        const query = 'client_id=synthetic&scope=mcp%3Aread&signed=synthetic-signature'
        await page.goto(`${baseURL}${path}?${query}`)
        await expect(page.locator('html')).toHaveAttribute('lang', 'ar')
        await expect(page.locator('html')).toHaveAttribute('dir', 'rtl')
        if (language === 'en') await page.getByRole('button', { name: 'English' }).click()
        const signIn = page.locator('#login summary')
        await signIn.click()
        const form = page.getByRole('form', {
          name: language === 'ar' ? 'تسجيل الدخول إلى حساب آخر' : 'Sign in to another account',
        })
        await expect(form).toHaveAttribute('method', 'post')
        await expect(form.locator('input[name="username"]')).toHaveAttribute(
          'autocomplete',
          'username',
        )
        const password = form.getByLabel(language === 'ar' ? 'كلمة المرور' : 'Password', {
          exact: true,
        })
        await expect(password).toHaveAttribute('autocomplete', 'current-password')
        await expect(password).toHaveAttribute('type', 'password')
        if (path === '/mcp/login') {
          const showLabel = language === 'ar' ? 'إظهار كلمة المرور' : 'Show password'
          const hideLabel = language === 'ar' ? 'إخفاء كلمة المرور' : 'Hide password'
          const show = form.getByRole('button', { name: showLabel, exact: true })
          const hide = form.getByRole('button', { name: hideLabel, exact: true })
          const submit = form.getByRole('button', {
            name: language === 'ar' ? 'تسجيل الدخول' : 'Sign in',
            exact: true,
          })
          await expect(show).toHaveAttribute('title', showLabel)
          await expect(show).toHaveCSS('width', '44px')
          await expect(show).toHaveCSS('height', '44px')
          expect(
            await show.evaluate((button, rtl) => {
              const field = button.parentElement?.getBoundingClientRect()
              const bounds = button.getBoundingClientRect()
              return field && (rtl ? bounds.left - field.left : field.right - bounds.right)
            }, language === 'ar'),
          ).toBe(1)
          if (viewport.height === 360) {
            await submit.scrollIntoViewIfNeeded()
            await testInfo.attach(`password-toggle-${language}`, {
              body: await page.screenshot({ scale: 'css' }),
              contentType: 'image/png',
            })
          }
          await form.locator('input[name="username"]').fill('0912345678')
          await password.fill('synthetic-password')
          if (hasTouch) {
            await show.tap()
          } else {
            await page.keyboard.press('Tab')
            await expect(show).toBeFocused()
            await page.keyboard.press('Space')
          }
          await expect(password).toHaveAttribute('type', 'text')
          await expect(password).toHaveValue('synthetic-password')
          await expect(hide).toHaveAttribute('title', hideLabel)
          if (hasTouch) await hide.tap()
          else await page.keyboard.press('Enter')
          await expect(password).toHaveAttribute('type', 'password')
          await expect(password).toHaveValue('synthetic-password')
          await show.click()
          await expect(password).toHaveAttribute('type', 'text')
          expect(signInBody).toBeUndefined()
          await submit.click()
          await expect(password).toHaveAttribute('type', 'password')
          await expect(page.getByRole('alert')).toHaveText(
            language === 'ar'
              ? 'تعذر إكمال الطلب. تحقق من البيانات وحاول مرة أخرى.'
              : 'Could not complete the request. Check your details and try again.',
          )
          expect(signInBody).toEqual({
            phone: '0912345678',
            password: 'synthetic-password',
            oauth_query: query,
          })
        }
        await signIn.click()
        const link = page.locator('#setup a')
        await expect(link).toBeVisible()
        expect(await link.getAttribute('target')).toBe('_blank')
        expect(await link.getAttribute('rel')).toContain('noreferrer')
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
          true,
        )
        const [popup] = await Promise.all([context.waitForEvent('page'), link.click()])
        await popup.waitForLoadState()
        expect(popup.url()).toBe(`${baseURL}/?page=app`)
        await popup.getByText('Complete setup').click()
        await expect.poll(() => pending).toBe(false)
        expect(new URL(page.url()).search.slice(1)).toBe(query)
        await page.reload()
        await expect(link).toBeHidden()
        await expect(page.locator('html')).toHaveAttribute('lang', language)
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
          true,
        )
        await page.locator(path === '/mcp/consent' ? '#accept' : '#resume').click()
        await expect.poll(() => consentQuery).toBe(query)
        await expect(page).toHaveURL(`${baseURL}/synthetic-finished`)
        if (path === '/mcp/consent') {
          const desktop = new URLSearchParams({
            client_id: 'ashbal-attendance-app',
            scope: 'identity attendance:courses attendance:checkins attendance:profiles',
            signed: 'synthetic-signature',
          })
          await page.goto(`${baseURL}${path}?${desktop}`)
          await expect(page.locator('#permissions')).toContainText(
            language === 'ar' ? 'إجماليات حضورها' : 'aggregate course attendance totals',
          )
          await expect(page.locator('#permissions')).toContainText(
            language === 'ar' ? 'حفظ تسجيلات الحضور الجديدة' : 'Save new check-ins',
          )
          await expect(page.locator('#permissions')).toContainText(
            language === 'ar' ? 'قراءة بيانات الاتصال' : 'Read student contact details',
          )
          await expect(page.locator('#permissions')).toContainText(
            language === 'ar' ? 'بعد تسجيل الخروج من المتصفح' : 'after you sign out of the browser',
          )
          expect(
            await page.evaluate(() => document.documentElement.scrollWidth),
          ).toBeLessThanOrEqual(viewport.width)
          if (viewport.height === 360) {
            await testInfo.attach(`desktop-checkin-consent-${language}`, {
              body: await page.screenshot({ scale: 'css' }),
              contentType: 'image/png',
            })
          }
        }
        await context.close()
      })
    }
  }
}

test('MCP declines the original request after switching to a saved account', async ({ page }) => {
  const first = { userId: 'original-user', name: 'Original Account', identifier: '+12025550123' }
  const second = { userId: 'saved-user', name: 'Saved Account', identifier: '+12025550124' }
  let active = first
  const query =
    'client_id=synthetic&scope=mcp%3Aread%20mcp%3Awrite&state=state%2B1&signed=synthetic'
  const consent = `/mcp/consent?${query}`
  const denied = '/client-result?error=access_denied&state=state%2B1'
  await page.route('**/*', async (route) => {
    const request = route.request()
    const { pathname } = new URL(request.url())
    switch (pathname) {
      case '/mcp/consent':
        return route.fulfill(consentPage(pathname))
      case '/api/auth/get-session':
        return route.fulfill({ json: { user: { id: active.userId, name: active.name } } })
      case '/api/device-accounts':
        return route.fulfill({ json: { accounts: [first, second] } })
      case '/api/me':
        expect(request.headers()['x-user-id']).toBe(active.userId)
        return route.fulfill({ json: { account: { invitationProfile: { requiresSetup: false } } } })
      case '/api/device-accounts/switch':
        expect(request.method()).toBe('POST')
        expect(request.postDataJSON()).toEqual({ userId: second.userId })
        active = second
        return route.fulfill({ json: { ok: true } })
      case '/api/auth/oauth2/consent':
        expect(request.method()).toBe('POST')
        expect(request.headers()['x-user-id']).toBe(second.userId)
        expect(request.postDataJSON()).toEqual({ oauth_query: query, accept: false })
        return route.fulfill({ json: { url: denied } })
      case '/client-result':
        return route.fulfill({ contentType: 'text/html', body: '<h1>Access declined</h1>' })
      default:
        return route.fulfill({ status: 404 })
    }
  })

  await page.goto(consent)
  await expect(page.getByText(`Signed in as: ${first.name}`, { exact: true })).toBeVisible()
  await expect(page.getByText(/sensitive student details.*Changes may be permanent/)).toBeVisible()
  const switchAccount = page.getByRole('combobox', { name: 'Switch account' })
  await expect(switchAccount.getByRole('option')).toHaveText(
    `${second.name} · ${second.identifier}`,
  )
  await switchAccount.selectOption(second.userId)
  await page.getByRole('button', { name: 'Use selected account' }).click()
  await expect(page.getByText(`Signed in as: ${second.name}`, { exact: true })).toBeVisible()
  await expect(switchAccount.getByRole('option')).toHaveText(`${first.name} · ${first.identifier}`)
  await expect(page).toHaveURL(consent)
  await page.getByRole('button', { name: 'Decline', exact: true }).click()
  await expect(page).toHaveURL(denied)
  await expect(page.getByRole('heading', { name: 'Access declined' })).toBeVisible()
})
