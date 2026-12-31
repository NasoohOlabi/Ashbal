import { expect, test } from '@playwright/test'

test.use({ trace: 'off' })

test('account chooser preserves the current session on failed login and cancel', async ({
  isMobile,
  page,
}, testInfo) => {
  const admin = {
    userId: '10000000-0000-4000-8000-000000000001',
    name: 'Synthetic Admin',
    identifier: 'admin@example.test',
  }
  const teacher = {
    userId: '10000000-0000-4000-8000-000000000002',
    name: 'Synthetic Teacher',
    identifier: '+12025550121',
  }
  let current = admin
  let held = [admin]
  let signedIn = true
  await page.route('**/api/device-accounts**', async (route) => {
    if (route.request().method() === 'GET') return route.fulfill({ json: { accounts: held } })
    const { userId } = route.request().postDataJSON()
    const selected = held.find((account) => account.userId === userId)
    if (!selected) return route.fulfill({ status: 404 })
    current = selected
    signedIn = true
    return route.fulfill({ json: { ok: true } })
  })
  await page.route('**/api/auth/**', async (route) => {
    const path = new URL(route.request().url()).pathname
    if (path.endsWith('/sign-out')) {
      signedIn = false
      held = held.filter((account) => account.userId !== current.userId)
      return route.fulfill({ json: { success: true } })
    }
    if (path.endsWith('/sign-in/phone')) {
      const body = route.request().postDataJSON()
      expect(body.phone).toBe(teacher.identifier)
      if (body.password !== 'synthetic-password')
        return route.fulfill({ status: 401, json: { error: 'Invalid credentials' } })
      current = teacher
      held = [admin, teacher]
      signedIn = true
      return route.fulfill({ json: { user: { id: teacher.userId } } })
    }
    if (!signedIn) return route.fulfill({ json: null })
    const now = new Date().toISOString()
    return route.fulfill({
      json: {
        user: {
          id: current.userId,
          name: current.name,
          email: 'synthetic@example.test',
          emailVerified: true,
          image: null,
          createdAt: now,
          updatedAt: now,
        },
        session: {
          id: 'session',
          userId: current.userId,
          token: 'secret-session-token',
          expiresAt: new Date(Date.now() + 3600000).toISOString(),
          createdAt: now,
          updatedAt: now,
        },
      },
    })
  })
  await page.route('**/api/me', (route) =>
    route.fulfill({
      json: {
        account: {
          role: 'teacher',
          id: current.userId,
          name: current.name,
          canRead: true,
          canWrite: true,
          expiresAt: null,
        },
      },
    }),
  )
  await page.route('**/api/notebook**', (route) =>
    route.fulfill({
      json: {
        teacher: {
          role: 'teacher',
          id: current.userId,
          name: current.name,
          canRead: true,
          canWrite: true,
          expiresAt: null,
        },
        students: [],
        events: [],
        courses: [
          { id: '40000000-0000-4000-8000-000000000001', name: 'Teacher course', open: true },
        ],
        enrollments: [],
      },
    }),
  )
  const panel = page.locator('.profile-panel')
  const changeAccount = panel.getByRole('button', { name: 'Switch', exact: true })
  const back = panel.getByRole('button', { name: 'Back', exact: true })
  const capture = async (label: string) => {
    expect(await panel.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true)
    await testInfo.attach(label, {
      body: await panel.screenshot({ scale: 'css' }),
      contentType: 'image/png',
    })
  }
  if (isMobile) await page.setViewportSize({ width: 320, height: 640 })
  await page.goto('/?page=app&view=profile')
  await page.locator('.profile-trigger').click()
  await expect(panel.getByText(admin.identifier)).toBeVisible()
  await expect(panel.getByText(admin.name)).toHaveCount(1)
  await expect(panel.locator('.account-choices')).toHaveCount(0)
  const grantGeneration = () =>
    page.evaluate(() => JSON.parse(localStorage.getItem('ashbal-local-grant')!).generation)
  const originalGeneration = await grantGeneration()
  expect(originalGeneration).toBeTruthy()
  await capture('profile-panel-en')
  await changeAccount.press('Enter')
  await expect(back).toBeFocused()
  await expect(panel.getByRole('button', { name: /Current account/ })).toHaveCSS('opacity', '1')
  await back.press('Enter')
  await expect(changeAccount).toBeFocused()
  // WebKit can blur a focused button without a new focus target on mouse-down.
  await changeAccount.evaluate((button) => {
    button.addEventListener('mousedown', () => button.blur(), { once: true })
  })
  await changeAccount.click()
  await expect(page.locator('.account-choices')).not.toContainText('secret-session-token')
  await page.getByRole('button', { name: 'Sign in to another account' }).click()
  await page.getByRole('textbox', { name: 'Phone number', exact: true }).fill(teacher.identifier)
  await page.getByLabel('Password', { exact: true }).fill('wrong')
  await page.getByRole('button', { name: 'Sign in', exact: true }).click()
  await expect(page.getByRole('alert')).toBeVisible()
  await page.getByRole('button', { name: 'Cancel', exact: true }).click()
  await expect(page.locator('.profile-trigger')).toBeVisible()
  expect(current.userId).toBe(admin.userId)
  expect(await grantGeneration()).toBe(originalGeneration)
  await page.locator('.profile-trigger').click()
  await changeAccount.click()
  await page.getByRole('button', { name: 'Sign in to another account' }).click()
  await page.getByRole('textbox', { name: 'Phone number', exact: true }).fill(teacher.identifier)
  await page.getByLabel('Password', { exact: true }).fill('synthetic-password')
  await page.getByRole('button', { name: 'Sign in', exact: true }).click()
  await expect(page.locator('.profile-trigger')).toBeVisible()
  await page.locator('.profile-trigger').click()
  await changeAccount.click()
  await expect(
    page.getByRole('button', { name: /Synthetic Teacher.*Current account/ }),
  ).toBeDisabled()
  expect(await grantGeneration()).not.toBe(originalGeneration)
  await Promise.all([
    page.waitForEvent('framenavigated', (frame) => frame === page.mainFrame()),
    page.getByRole('button', { name: /Synthetic Admin/ }).click(),
  ])
  const activeAdmin = page.getByRole('button', { name: /Synthetic Admin.*Current account/ })
  await page.locator('.profile-trigger').click()
  await changeAccount.click()
  await expect(activeAdmin).toBeDisabled()
  await page.reload()
  await page.locator('.profile-trigger').click()
  await changeAccount.click()
  await expect(activeAdmin).toBeDisabled()
  await capture('profile-accounts-en')
  await back.click()
  await page.getByRole('button', { name: 'العربية', exact: true }).click()
  await capture('profile-panel-ar')
  await panel.getByRole('button', { name: 'تبديل', exact: true }).click()
  await expect(page.getByRole('button', { name: 'تسجيل الدخول إلى حساب آخر' })).toBeVisible()
  await expect(page.getByRole('button', { name: /Synthetic Admin.*الحساب الحالي/ })).toBeDisabled()
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)

  await capture('profile-accounts-ar')
  await panel.getByRole('button', { name: 'رجوع', exact: true }).click()
  await page.getByRole('button', { name: 'تسجيل الخروج', exact: true }).click()
  await expect(page).toHaveURL('/')
  if (isMobile) await page.setViewportSize({ width: 320, height: 640 })
  await page.goto('/?page=app')
  const savedAccount = page.getByRole('button', { name: /Synthetic Teacher.*تسجيل الدخول/ })
  await expect(savedAccount).toBeEnabled()
  await expect(savedAccount).toContainText(teacher.identifier)
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  await savedAccount.press('Enter')
  await expect(page.locator('.dashboard-actions')).toBeVisible()
  expect(current.userId).toBe(teacher.userId)
})
