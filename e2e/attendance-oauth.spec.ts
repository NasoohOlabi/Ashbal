import { createHash, randomBytes, randomInt } from 'node:crypto'
import { createServer } from 'node:http'
import { expect, test } from '@playwright/test'
import { Pool } from 'pg'
import { z } from 'zod'
import { createIdentity } from '../tests/integration-identity'
import { startRustBrowserProxy } from '../tests/rust-browser-proxy'

const databaseUrl = process.env.TEST_RAILWAY_DATABASE_URL
const rustBinary = process.env.TEST_RUST_BROWSER_BINARY
const callbackPath = '/oauth/ashbal/callback'
const tokenResponse = z.object({
  access_token: z.string().min(1),
  token_type: z.literal('Bearer'),
  expires_in: z.literal(300),
  scope: z.literal('identity'),
})

test.use({ trace: 'off' })
test('the desktop app can sign in through browser consent and fetch only Ashbal identity', async ({
  browser,
}, testInfo) => {
  test.skip(
    !databaseUrl || !rustBinary || testInfo.project.name !== 'chromium',
    'Requires the production Rust binary and a disposable migrated database',
  )
  if (!databaseUrl || !rustBinary) throw new Error('Missing Rust integration fixture')
  test.setTimeout(45_000)

  const app = await startRustBrowserProxy(rustBinary, databaseUrl, randomBytes(32).toString('hex'))
  const db = new Pool({ connectionString: databaseUrl })
  const loopback = createServer((request, response) => {
    const path = request.url?.split('?')[0]
    response.writeHead(path === callbackPath ? 200 : 404, { 'Cache-Control': 'no-store' })
    response.end(path === callbackPath ? 'Return to Masjid Attendance' : '')
  })
  const teacher = crypto.randomUUID()
  let user: string | undefined
  try {
    await new Promise<void>((resolve, reject) => {
      loopback.once('error', reject)
      loopback.listen(0, '127.0.0.1', resolve)
    })
    const address = loopback.address()
    if (!address || typeof address === 'string') throw new Error('Loopback callback did not bind')
    const redirectUri = `http://127.0.0.1:${address.port}${callbackPath}`
    const issuer = app.origin + '/api/auth'
    const clientId = 'ashbal-attendance-app'
    const resource = issuer + '/oauth2/userinfo'
    const phone = '+1202' + randomInt(10_000_000).toString().padStart(7, '0')
    const password = randomBytes(24).toString('base64url')
    const name = 'Synthetic Attendance Teacher'
    user = await createIdentity(db, name, password)
    await db.query(
      "INSERT INTO teachers (id, auth_user_id, name, access_mode) VALUES ($1,$2,$3,'read_write')",
      [teacher, user, name],
    )
    await db.query(
      "INSERT INTO app_accounts (auth_user_id, role, verified_phone, teacher_id) VALUES ($1,'teacher',$2,$3)",
      [user, phone, teacher],
    )

    function begin() {
      const verifier = randomBytes(32).toString('base64url')
      const state = randomBytes(32).toString('base64url')
      const url = new URL(issuer + '/oauth2/authorize')
      url.search = new URLSearchParams({
        client_id: clientId,
        response_type: 'code',
        redirect_uri: redirectUri,
        resource,
        scope: 'identity',
        code_challenge_method: 'S256',
        code_challenge: createHash('sha256').update(verifier).digest('base64url'),
        state,
      }).toString()
      return { url, verifier, state }
    }

    const first = begin()
    const wrongRedirect = new URL(first.url)
    wrongRedirect.searchParams.set('redirect_uri', redirectUri.replace('127.0.0.1', '127.1'))
    const rejected = await fetch(wrongRedirect, { headers: { accept: 'application/json' } })
    const rejectedUrl = new URL(z.object({ url: z.string() }).parse(await rejected.json()).url)
    expect(rejectedUrl.pathname).toBe('/api/auth/error')
    expect(rejectedUrl.searchParams.get('error')).toBe('invalid_redirect')

    const context = await browser.newContext({ viewport: { width: 320, height: 800 } })
    try {
      const page = await context.newPage()
      await page.goto(first.url.href)
      await expect(page).toHaveURL(/\/mcp\/login\?/)
      await expect(page.locator('html')).toHaveAttribute('dir', 'rtl')
      await expect(page.locator('input[name="username"]')).toBeVisible()
      await page.locator('input[name="username"]').fill(phone)
      await page.locator('input[name="password"]').fill(password)
      await page.locator('#sign-in-form button[type="submit"]').click()
      await expect(page).toHaveURL(/\/mcp\/consent\?/)
      await expect(page.locator('#current')).toContainText(name)
      await expect(page.locator('#permissions')).toBeVisible()
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
        320,
      )
      await page.getByRole('button', { name: 'English' }).click()
      await expect(page.getByRole('heading', { name: 'Approve sign-in' })).toBeVisible()
      await expect(page.locator('#client')).toContainText('Masjid Attendance')
      await expect(page.locator('#permissions')).toContainText(/account ID|identifier/i)
      await expect(page.locator('#permissions')).toContainText(/display name/i)
      await page.locator('#accept').click()
      await expect(page.getByText('Return to Masjid Attendance')).toBeVisible()
      const callback = new URL(page.url())
      expect(callback.searchParams.getAll('state')).toEqual([first.state])
      expect(callback.searchParams.getAll('iss')).toEqual([issuer])
      const code = callback.searchParams.get('code')
      if (!code) throw new Error('Approval did not return a code')

      const exchange = (fields?: Record<string, string>) =>
        fetch(issuer + '/oauth2/token', {
          method: 'POST',
          body: new URLSearchParams({
            grant_type: 'authorization_code',
            client_id: clientId,
            code,
            redirect_uri: redirectUri,
            code_verifier: first.verifier,
            resource,
            ...fields,
          }),
        })
      expect(
        (await exchange({ code_verifier: randomBytes(32).toString('base64url') })).status,
      ).toBe(400)
      expect((await exchange({ resource: app.origin + '/mcp' })).status).toBe(400)
      const issued = await exchange()
      expect(issued.status).toBe(200)
      const rawToken = await issued.json()
      expect(rawToken).not.toHaveProperty('refresh_token')
      const grant = tokenResponse.parse(rawToken)

      const headers = { authorization: `Bearer ${grant.access_token}` }
      const identity = await fetch(resource, { headers })
      expect(identity.status).toBe(200)
      expect(identity.headers.get('cache-control')).toBe('no-store')
      expect(await identity.json()).toEqual({ sub: user, name })
      const anonymous = await fetch(resource)
      expect(anonymous.status).toBe(401)
      expect(anonymous.headers.get('www-authenticate')).toMatch(/^Bearer/i)
      expect((await fetch(app.origin + '/mcp', { headers })).status).toBe(401)

      await db.query('UPDATE app_accounts SET active=false WHERE auth_user_id=$1', [user])
      expect((await fetch(resource, { headers })).status).toBe(401)
      await db.query('UPDATE app_accounts SET active=true WHERE auth_user_id=$1', [user])
      expect((await fetch(resource, { headers })).status).toBe(200)
      expect((await exchange()).status).toBe(400)
      expect((await fetch(resource, { headers })).status).toBe(401)

      const second = begin()
      await page.setViewportSize({ width: 1440, height: 900 })
      await page.goto(second.url.href)
      await expect(page).toHaveURL(/\/mcp\/consent\?/)
      const staleConsent = new URL(page.url()).search.slice(1)
      const newSession = await context.request.post(issuer + '/sign-in/phone', {
        headers: { origin: app.origin },
        data: { phone, password },
      })
      expect(newSession.status()).toBe(200)
      const staleApproval = await context.request.post(issuer + '/oauth2/consent', {
        headers: { origin: app.origin, 'x-user-id': user },
        data: { accept: true, oauth_query: staleConsent },
      })
      expect(staleApproval.status()).toBe(401)

      await page.goto(second.url.href)
      await expect(page).toHaveURL(/\/mcp\/consent\?/)
      await expect(page.locator('html')).toHaveAttribute('dir', 'ltr')
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
        1440,
      )
      await page.locator('#decline').click()
      await expect(page.getByText('Return to Masjid Attendance')).toBeVisible()
      const denied = new URL(page.url()).searchParams
      expect(denied.get('state')).toBe(second.state)
      expect(denied.get('iss')).toBe(issuer)
      expect(denied.get('error')).toBe('access_denied')
      expect(denied.has('code')).toBe(false)
    } finally {
      await context.close()
    }
  } finally {
    await Promise.all([
      app.close(),
      new Promise<void>((resolve) => loopback.close(() => resolve())),
    ])
    try {
      if (user) {
        await db.query('DELETE FROM neon_auth."oauthAccessToken" WHERE "userId"=$1', [user])
        await db.query('DELETE FROM neon_auth."oauthConsent" WHERE "userId"=$1', [user])
        await db.query('DELETE FROM neon_auth.verification WHERE position($1 in value)>0', [user])
        await db.query('DELETE FROM app_accounts WHERE auth_user_id=$1', [user])
        await db.query('DELETE FROM teachers WHERE id=$1', [teacher])
        await db.query('DELETE FROM neon_auth."user" WHERE id=$1', [user])
      }
    } finally {
      await db.end()
    }
  }
})
