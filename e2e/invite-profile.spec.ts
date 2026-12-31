import { expect, test, type Locator, type Page } from '@playwright/test'
import { expectSeparateProfileForms, syntheticInvitation } from './inviteRecipient'
import { invitationCourses } from './inviteCourseJourney'
import { clickAccountAction } from './profileActions'

test.use({ trace: 'off' })

test('a closed invitation course leaves the teacher’s existing default alone', async ({ page }) => {
  const invite = syntheticInvitation()
  await invite.mock(page, { courses: invitationCourses })
  await page.goto(`${invite.href}&course=${invitationCourses[2].id}`)
  const course = page.locator('.workspace-course-name')
  await expect(course).toHaveAccessibleDescription(invitationCourses[0].name)
  await expect(page).toHaveURL(
    (url) => !url.hash && url.searchParams.get('course') === invitationCourses[0].id,
  )
  await course.click()
  await expect(page.getByRole('button', { name: 'Use global default' })).toBeVisible()
  expect(invite.submissions()).toBe(1)
})

test('one invitation click opens the notebook and the profile can create a password', async ({
  page,
  browser,
  baseURL,
  isMobile,
}, testInfo) => {
  if (isMobile) await page.setViewportSize({ width: 320, height: 680 })
  const invite = syntheticInvitation()
  await invite.mock(page)
  await page.goto('/?page=app')
  await expect(page.getByRole('heading', { name: 'Sign in', exact: true })).toBeVisible()
  await page.goto(invite.href)
  await expect(page.locator('.dashboard-actions')).toBeVisible()
  await expect(page).toHaveURL((url) => url.searchParams.get('page') === 'app' && !url.hash)
  await expect(page.getByLabel('New password')).toHaveCount(0)
  expect(invite.submissions()).toBe(1)
  await page.reload()
  await expect(page.locator('.dashboard-actions')).toBeVisible()
  expect(invite.submissions()).toBe(1)

  const otherDevice = await browser.newContext(baseURL ? { baseURL } : {})
  try {
    const otherPage = await otherDevice.newPage()
    await otherPage.addInitScript(() => localStorage.setItem('halaqa-language-preference', 'en'))
    await invite.mock(otherPage)
    await otherPage.goto(invite.href)
    await expect(otherPage.getByRole('alert')).toHaveText(
      'This invitation link is invalid or has expired.',
    )
    await expect(otherPage).toHaveURL(`${baseURL}/?page=app`)
    await otherPage.getByRole('button', { name: 'Continue', exact: true }).click()
    await expect(otherPage.getByRole('heading', { name: 'Sign in', exact: true })).toBeVisible()
    expect(invite.submissions()).toBe(2)
  } finally {
    await otherDevice.close()
  }

  await clickAccountAction(page, 'Profile settings')
  const details = await expectSeparateProfileForms(page, 'en')
  await testInfo.attach('profile-cards-en', {
    body: await page.screenshot({ fullPage: true, animations: 'disabled', scale: 'css' }),
    contentType: 'image/png',
  })
  const create = details.getByLabel('Create password')
  await expect(create).toHaveAttribute('autocomplete', 'new-password')
  await expect(page.getByLabel('Current password')).toHaveCount(0)
  await create.fill('new-synthetic-password')
  await details.getByRole('button', { name: 'Save details' }).click()
  await expect(details.getByRole('status')).toHaveText('Details saved.')
  await expect(details.getByLabel('Current password')).toBeVisible()
  await clickAccountAction(page, 'العربية')
  await expect(page.locator('html')).toHaveAttribute('dir', 'rtl')
  await expectSeparateProfileForms(page, 'ar')
  await testInfo.attach('profile-cards-ar', {
    body: await page.screenshot({ fullPage: true, animations: 'disabled', scale: 'css' }),
    contentType: 'image/png',
  })
})

async function expectActionSpacing(save: Locator, signOut: Locator) {
  const saveBox = await save.boundingBox()
  const signOutBox = await signOut.boundingBox()
  if (!saveBox || !signOutBox) throw new Error('Setup actions are missing')
  const separation = Math.max(
    signOutBox.x - (saveBox.x + saveBox.width),
    saveBox.x - (signOutBox.x + signOutBox.width),
    signOutBox.y - (saveBox.y + saveBox.height),
  )
  expect(separation).toBeGreaterThanOrEqual(8)
}

async function checkInvitedProfile(page: Page, role: 'teacher' | 'student', isMobile: boolean) {
  if (isMobile) await page.setViewportSize({ width: 320, height: 680 })
  let signedIn = false
  let setup = true
  let submittedSetup: unknown
  let loginCount = 0
  const verifiedPhone = '+12025550110'
  let phone = ''
  const userId = '10000000-0000-4000-8000-000000000001'
  await page.route('**/api/auth/**', async (route) => {
    const path = new URL(route.request().url()).pathname
    if (path.endsWith('/sign-in/phone')) {
      const body = route.request().postDataJSON()
      expect(body.phone).toBe(verifiedPhone)
      expect(body.password).toBe('temporary-password')
      loginCount += 1
      signedIn = true
      return route.fulfill({ json: { status: true } })
    }
    if (path.endsWith('/sign-out')) {
      signedIn = false
      return route.fulfill({ json: { success: true } })
    }
    if (!signedIn) return route.fulfill({ json: null })
    const now = new Date().toISOString()
    return route.fulfill({
      json: {
        user: {
          id: userId,
          name: 'Synthetic Student',
          image: null,
          email: 'synthetic@example.test',
          emailVerified: true,
          createdAt: now,
          updatedAt: now,
        },
        session: {
          id: 'session',
          userId,
          token: 'synthetic',
          expiresAt: new Date(Date.now() + 3600000).toISOString(),
          createdAt: now,
          updatedAt: now,
        },
      },
    })
  })
  await page.route('**/api/me/invitation-profile', async (route) => {
    const body = route.request().postDataJSON()
    if (setup) {
      submittedSetup = body
      setup = false
    } else {
      expect(body).toEqual({
        phone: '987654321',
        currentPassword: 'personal-password',
        newPassword: 'updated-personal-password',
      })
      phone = body.phone
    }
    return route.fulfill({ json: { success: true } })
  })
  await page.route('**/api/me', (route) =>
    route.fulfill({
      json: {
        account: {
          role,
          id: userId,
          name: 'Synthetic Student',
          canRead: true,
          canWrite: role === 'teacher',
          expiresAt: null,
          invitationProfile: {
            verifiedPhone,
            phone: phone || null,
            requiresSetup: setup,
          },
        },
      },
    }),
  )
  const unrelatedReads: string[] = []
  page.on('request', (request) => {
    const path = new URL(request.url()).pathname
    if (
      path === '/api/notebook' ||
      (path === '/api/student/attendance' && (setup || role !== 'student'))
    )
      unrelatedReads.push(path)
  })
  if (role === 'student')
    await page.route('**/api/student/attendance', (route) =>
      route.fulfill({
        json: {
          student: { studentId: userId, name: 'Synthetic Student', group: '' },
          courses: [],
          attendance: [],
        },
      }),
    )
  await page.goto('/?page=app&view=profile&login=phone')
  const phoneInput = page.getByRole('textbox', { name: 'Phone number', exact: true })
  await phoneInput.fill(verifiedPhone)
  await page.getByLabel('Password', { exact: true }).fill('temporary-password')
  await page.getByRole('button', { name: 'Sign in', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Choose a new password' })).toBeVisible()
  await page.reload()
  await expect(page.getByRole('heading', { name: 'Choose a new password' })).toBeVisible()
  await expect(page.getByRole('heading', { name: 'Profile settings' })).toHaveCount(0)
  await expect(page.getByLabel('Username')).toHaveCount(0)
  await expect(page.getByLabel('Phone', { exact: true })).toHaveValue(verifiedPhone)
  await expect(page.getByLabel('Phone', { exact: true })).not.toBeEditable()
  await expect(page.locator('form input:not([readonly])')).toHaveCount(1)
  const save = page.getByRole('button', { name: 'Save details' })
  const signOut = page.getByRole('button', { name: 'Sign out' })
  await expectActionSpacing(save, signOut)
  await page.getByRole('button', { name: 'العربية', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'اختر كلمة مرور جديدة' })).toBeVisible()
  await expect(page.getByLabel('رقم الهاتف')).toHaveValue(verifiedPhone)
  await expect(page.locator('form input:not([readonly])')).toHaveCount(1)
  const arabicSave = page.getByRole('button', { name: 'حفظ البيانات' })
  const arabicSignOut = page.getByRole('button', { name: 'تسجيل الخروج' })
  await expectActionSpacing(arabicSave, arabicSignOut)
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  await page.getByRole('button', { name: 'English', exact: true }).click()
  const setupForm = page.getByRole('form', { name: 'Choose a new password' })
  const newPassword = setupForm.getByLabel('New password')
  await expect(setupForm).toHaveAttribute('method', 'post')
  await expect(setupForm.getByLabel('Phone', { exact: true })).toHaveAttribute('name', 'username')
  await expect(setupForm.getByLabel('Phone', { exact: true })).toHaveAttribute(
    'autocomplete',
    'username',
  )
  await expect(newPassword).toHaveAttribute('type', 'password')
  await expect(newPassword).toHaveAttribute('name', 'new-password')
  await expect(newPassword).toHaveAttribute('autocomplete', 'new-password')
  await newPassword.evaluate((field) => {
    if (field instanceof HTMLInputElement) field.value = 'personal-password'
  })
  await save.click()
  await expect.poll(() => submittedSetup).toEqual({ newPassword: 'personal-password' })
  await expect(page.getByRole('heading', { name: 'Personal details' })).toBeVisible()
  expect(loginCount).toBe(1)
  await expect(page.locator('input[type=date]')).toHaveCount(0)
  await page.getByLabel('Phone').fill('987654321')
  await page.getByLabel('Current password').fill('personal-password')
  await page.getByLabel('New password').fill('updated-personal-password')
  await page.getByRole('button', { name: 'Save details' }).click()
  await expect(page.getByRole('status').filter({ hasText: 'Details saved' })).toBeVisible()
  expect(phone).toBe('987654321')
  await page.reload()
  await expect(page.getByRole('heading', { name: 'Personal details' })).toBeVisible()
  expect(unrelatedReads).toEqual([])
  expect(loginCount).toBe(1)
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
}

test('invited teacher completes setup and edits contact details without a birthday', ({
  page,
  isMobile,
}) => checkInvitedProfile(page, 'teacher', isMobile))

test('invited student completes setup and edits contact details without a birthday', ({
  page,
  isMobile,
}) => checkInvitedProfile(page, 'student', isMobile))

test('phone sign-in is available in Arabic', async ({ page }) => {
  let submitted: unknown
  await page.route('**/api/auth/**', (route) => route.fulfill({ json: null }))
  await page.route('**/api/auth/sign-in/phone', (route) => {
    submitted = route.request().postDataJSON()
    return route.fulfill({ status: 401, json: { error: 'Invalid credentials' } })
  })
  await page.goto('/?page=app')
  await page.getByRole('button', { name: 'العربية', exact: true }).click()
  await page.getByRole('textbox', { name: 'رقم الهاتف', exact: true }).fill('0912345678')
  await page.getByLabel('كلمة المرور', { exact: true }).fill('synthetic-password')
  await page.getByRole('button', { name: 'تسجيل الدخول', exact: true }).click()
  await expect(page.getByRole('alert')).toBeVisible()
  expect(submitted).toEqual({ phone: '0912345678', password: 'synthetic-password' })
  await expect(page.locator('html')).toHaveAttribute('dir', 'rtl')
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
})
