import { clickAccountAction } from './profileActions'
import { invitationCourses, verifyCourseInvitation } from './inviteCourseJourney'
import { expectMobileBack } from './headerLayout'
import { expect, test, type Page } from '@playwright/test'
test.use({ trace: 'off' })
const adminId = '10000000-0000-4000-8000-000000000001'
const code = 'SyntheticInviteABCDEFGHIJKLMNOPQ'
async function mockAuth(page: Page, id: string) {
  await page.route('**/api/auth/**', async (route) => {
    const now = new Date().toISOString()
    return route.fulfill({
      json: {
        user: {
          id,
          name: 'Synthetic User',
          image: null,
          email: 'synthetic@example.test',
          emailVerified: true,
          createdAt: now,
          updatedAt: now,
        },
        session: {
          id: 'synthetic-session',
          userId: id,
          token: 'opaque-session',
          expiresAt: new Date(Date.now() + 3600000).toISOString(),
          createdAt: now,
          updatedAt: now,
        },
      },
    })
  })
}

test('administrator confirms a new invitation link for an existing invited account', async ({
  page,
  baseURL,
}) => {
  const authUserId = '10000000-0000-4000-8000-000000000002'
  const teacherId = '20000000-0000-4000-8000-000000000002'
  const phone = '+12025550101'
  let reissues = 0
  await mockAuth(page, adminId)
  await page.route('**/api/notebook*', (route) =>
    route.fulfill({
      json: {
        teacher: {
          role: 'administrator',
          id: adminId,
          name: 'Synthetic Admin',
          canRead: true,
          canWrite: true,
          expiresAt: null,
        },
        students: [],
        events: [],
        courses: invitationCourses,
        enrollments: [],
      },
    }),
  )
  await page.route('**/api/notebook?focusView=catalog', (route) => route.abort(), { times: 1 })
  await page.route('**/api/me', (route) =>
    route.fulfill({
      json: {
        account: {
          role: 'administrator',
          id: adminId,
          name: 'Synthetic Admin',
          canRead: true,
          canWrite: true,
          expiresAt: null,
        },
      },
    }),
  )
  await page.route('**/api/admin', (route) =>
    route.fulfill({
      json: {
        accounts: [
          {
            authUserId,
            teacherId,
            studentId: null,
            name: 'Ava',
            verifiedPhone: phone,
            role: 'teacher',
            active: true,
            invited: true,
            expiresAt: null,
          },
        ],
        teachers: [],
        students: [],
      },
    }),
  )
  await page.route('**/api/admin/accounts/reissue-invitation', (route) => {
    reissues++
    expect(route.request().postDataJSON()).toEqual({ authUserId })
    return route.fulfill({
      json: { invitations: [{ firstName: 'Ava', lastName: '', role: 'teacher', phone, code }] },
    })
  })
  await page.goto(`/?page=app&view=settings&account=${authUserId}`)
  const label = 'Create a new invitation link'
  const reissue = page.getByRole('button', { name: label })
  await reissue.click()
  const dialog = page.getByRole('alertdialog', { name: label })
  await expect(dialog).toContainText('removes their password')
  await dialog.getByRole('button', { name: 'Cancel' }).click()
  await expect(dialog).toBeHidden()
  expect(reissues).toBe(0)
  await reissue.click()
  await dialog.getByRole('button', { name: 'Create link' }).click()
  const message = page.getByRole('textbox', { name: 'Ava', exact: true })
  await expect(message).toHaveValue(
    `Use this link to sign in to your Al-Bouti Mosque Youth Course account.\n${baseURL}/?page=app#invite=${code}`,
  )
  const picker = page.getByRole('combobox', { name: 'Default course' })
  await expect(picker).toBeDisabled()
  await page.getByRole('button', { name: 'Reload courses' }).click()
  await picker.selectOption(invitationCourses[1].id)
  expect(await message.inputValue()).toContain(`#invite=${code}&course=${invitationCourses[1].id}`)
  await picker.selectOption('')
  expect(await message.inputValue()).not.toContain('&course=')
  await page.getByRole('button', { name: 'Close', exact: true }).click()
  await expect(message).toHaveCount(0)
  expect(reissues).toBe(1)
})

test('administrator creates one invitation and can safely retry it', async ({
  page,
  baseURL,
}, testInfo) => {
  if (testInfo.project.name === 'mobile') await page.setViewportSize({ width: 360, height: 800 })
  await mockAuth(page, adminId)
  let posts = 0
  let requestId = ''
  const person = {
    firstName: 'Ava',
    lastName: 'Example',
    role: 'teacher',
    phone: '+12025550101',
  }
  await page.route('**/api/**', async (route) => {
    if (new URL(route.request().url()).pathname.startsWith('/api/auth/')) return route.fallback()
    const req = route.request()
    const path = new URL(req.url()).pathname
    const account = {
      role: 'administrator',
      id: adminId,
      name: 'Synthetic Admin',
      canRead: true,
      canWrite: true,
      expiresAt: null,
    }
    if (path === '/api/me') return route.fulfill({ json: { account } })
    if (path === '/api/notebook')
      return route.fulfill({
        json: {
          teacher: account,
          students: [],
          events: [],
          courses: invitationCourses.slice(1),
          enrollments: [],
        },
      })
    if (path === '/api/admin/accounts/invite') {
      posts++
      const body = req.postDataJSON()
      expect(body.people).toEqual([{ ...person, phoneConfirmed: true }])
      if (posts === 1) {
        requestId = body.requestId
        return route.abort()
      }
      expect(body.requestId).toBe(requestId)
      return route.fulfill({
        json: {
          invitations: [
            {
              ...person,
              code,
            },
          ],
        },
      })
    }
    return route.fulfill({ json: { accounts: [], teachers: [], students: [] } })
  })
  await page.goto('/?page=app')
  await expect(page.getByRole('button', { name: 'Take attendance' })).toBeVisible()
  await clickAccountAction(page, 'Settings')
  await page.getByRole('link', { name: 'Teachers', exact: true }).click()
  for (const { language, label } of [
    { language: 'العربية', label: 'إنشاء حسابات' },
    { language: 'English', label: 'Create accounts' },
  ]) {
    await clickAccountAction(page, language)
    const add = page.getByRole('button', { name: label, exact: true })
    await expect(add).toHaveAttribute('title', label)
    await expect(add.locator('svg.lucide-plus')).toBeVisible()
    const target = await add.evaluate((button) => {
      const { width, height } = button.getBoundingClientRect()
      return { width, height }
    })
    expect(target.width).toBeGreaterThanOrEqual(44)
    expect(target.height).toBeGreaterThanOrEqual(44)
  }
  await page.getByRole('button', { name: 'Create accounts', exact: true }).click()
  if (testInfo.project.name === 'mobile') {
    await expectMobileBack(page, 'Back to teachers')
    await clickAccountAction(page, 'العربية')
    await expectMobileBack(page, 'العودة إلى المعلمين')
    await clickAccountAction(page, 'English')
  }
  const main = page.getByRole('main')
  const firstName = page.getByLabel('First name')
  const lastName = page.getByLabel('Last name')
  const role = page.getByRole('combobox', { name: 'Role', exact: true })
  const phone = page.getByLabel('Phone number')
  const verify = page.getByRole('button', { name: 'Confirm phone number after asking directly' })
  const create = page.getByRole('button', { name: 'Create account', exact: true })
  await page.locator('.skip-link').press('Enter')
  await expect(main).toBeFocused()
  await expect(main).toHaveCSS('outline-style', 'none')
  await firstName.click()
  await page.getByRole('heading', { name: 'Create accounts' }).click()
  await expect(main).toHaveCSS('outline-style', 'none')
  await expect(main.locator('textarea')).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Preview rows' })).toHaveCount(0)
  await clickAccountAction(page, 'العربية')
  await page.getByRole('heading', { name: 'إنشاء حسابات' }).click()
  await expect(main).toHaveCSS('outline-style', 'none')
  await expect(main.locator('textarea')).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'معاينة الصفوف' })).toHaveCount(0)
  await clickAccountAction(page, 'English')
  await expect(create).toBeDisabled()
  await expect(role).toHaveValue('teacher')
  await firstName.fill(person.firstName)
  await page.keyboard.press('Tab')
  await expect(lastName).toBeFocused()
  await expect(lastName).toHaveCSS('outline-style', 'solid')
  await lastName.fill(person.lastName)
  await role.selectOption(person.role)
  await phone.fill(person.phone)
  await expect(create).toBeDisabled()
  await verify.click()
  await expect(create).toBeEnabled()
  await phone.fill('+12025550102')
  await phone.fill(person.phone)
  await expect(create).toBeDisabled()
  await verify.click()
  await create.click()
  await expect(page.getByRole('alert')).toContainText('could not be confirmed')
  await page.getByRole('button', { name: 'Retry safely' }).click()
  const invitation = page.getByRole('textbox', { name: 'Ava Example' })
  const copy = page.getByRole('button', { name: 'Copy message' })
  const feedback = page.getByRole('status').filter({ hasText: 'Message copied' })
  await page.evaluate(() => {
    Object.defineProperty(navigator.clipboard, 'writeText', {
      configurable: true,
      value: () => Promise.reject(new DOMException('Clipboard denied', 'NotAllowedError')),
    })
  })
  await clickAccountAction(page, 'العربية')
  const arabicCopy = page.getByRole('button', { name: 'نسخ الرسالة' })
  expect(await invitation.inputValue()).toContain('استخدم هذا الرابط للدخول إلى حسابك')
  await arabicCopy.click()
  await expect(page.getByRole('status').filter({ hasText: 'انسخها يدوياً' })).toBeVisible()
  await expect(invitation).toBeFocused()
  await expect(invitation).toHaveCSS('direction', 'rtl')
  expect(
    await invitation.evaluate(
      (element) =>
        element.scrollWidth <= element.clientWidth && element.scrollHeight <= element.clientHeight,
    ),
  ).toBe(true)
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  const selection = await invitation.evaluate((element) =>
    element instanceof HTMLTextAreaElement
      ? element.value.slice(element.selectionStart, element.selectionEnd)
      : '',
  )
  expect(selection).toBe(await invitation.inputValue())
  await page.evaluate(() => Reflect.deleteProperty(navigator.clipboard, 'writeText'))
  await clickAccountAction(page, 'English')
  const message = await invitation.inputValue()
  expect(message.split('\n')).toEqual([
    'Use this link to sign in to your Al-Bouti Mosque Youth Course account.',
    `${baseURL}/?page=app#invite=${code}`,
  ])
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write'])
  const readClipboard = () =>
    page.evaluate(async () => (await navigator.clipboard.readText()).replaceAll('\r\n', '\n'))
  for (const context of ['first copy', 'repeat copy']) {
    await test.step(context, async () => {
      await page.evaluate(() => navigator.clipboard.writeText('Previous clipboard contents'))
      await copy.click()
      await expect(feedback).toBeInViewport()
      await expect.poll(readClipboard).toBe(message)
      await expect(copy).toBeEnabled()
    })
  }
  await clickAccountAction(page, 'العربية')
  await arabicCopy.click()
  await expect(page.getByRole('status').filter({ hasText: 'تم نسخ الرسالة' })).toBeInViewport()
  await expect.poll(readClipboard).toBe(await invitation.inputValue())
  expect(posts).toBe(2)
  await page.getByRole('button', { name: 'العودة إلى المعلمين' }).click()
  await expect(invitation).toHaveCount(0)
})

test('student invitations request the missing name details before creating an account', async ({
  page,
}) => {
  await mockAuth(page, adminId)
  const account = {
    role: 'administrator',
    id: adminId,
    name: 'Synthetic Admin',
    canRead: true,
    canWrite: true,
    expiresAt: null,
  }
  const person = {
    firstName: 'Ava',
    lastName: 'Example',
    role: 'student',
    phone: '+12025550101',
  }
  const duplicateCandidates = [
    {
      studentId: crypto.randomUUID(),
      name: `${person.firstName} ${person.lastName}`,
      active: true,
      group: 'Synthetic group',
      teacher: null,
      fatherName: 'Parent',
      birthYear: 2005,
      enrollments: [],
      recentAttendance: [],
    },
  ]
  let posts = 0
  await page.route('**/api/**', async (route) => {
    switch (new URL(route.request().url()).pathname) {
      case '/api/me':
        return route.fulfill({ json: { account } })
      case '/api/notebook':
        return route.fulfill({
          json: { teacher: account, students: [], events: [], courses: [], enrollments: [] },
        })
      case '/api/student/name-suggestions':
        return route.fulfill({ json: { suggestions: [] } })
      case '/api/admin/accounts/invite': {
        const { people } = route.request().postDataJSON()
        posts++
        if (posts === 1) {
          expect(people).toEqual([{ ...person, phoneConfirmed: true }])
          return route.fulfill({
            status: 409,
            json: { error: 'student_father_name_required', duplicateCandidates },
          })
        }
        if (posts === 2) {
          expect(people).toEqual([{ ...person, phoneConfirmed: true, fatherName: 'Parent' }])
          return route.fulfill({
            status: 409,
            json: { error: 'student_birth_year_required', duplicateCandidates },
          })
        }
        expect(people).toEqual([
          { ...person, phoneConfirmed: true, fatherName: 'Different parent' },
        ])
        return route.fulfill({
          json: { invitations: [{ ...person, code }] },
        })
      }
      case '/api/admin':
        return route.fulfill({ json: { accounts: [], teachers: [], students: [] } })
      default:
        return route.fallback()
    }
  })
  await page.goto('/?page=app&view=settings&settingsSection=teachers')
  await page.getByRole('button', { name: 'Create accounts', exact: true }).click()
  const father = page.getByLabel('Father’s name')
  const year = page.getByLabel('Birth year')
  const create = page.getByRole('button', { name: 'Create account', exact: true })
  await expect(father).toHaveCount(0)
  await expect(year).toHaveCount(0)
  await page.getByLabel('First name').fill(person.firstName)
  await page.getByLabel('Last name').fill(person.lastName)
  await page.getByRole('combobox', { name: 'Role', exact: true }).selectOption(person.role)
  await expect(father).toBeVisible()
  await expect(father).not.toHaveAttribute('required', '')
  await page.getByLabel('Phone number').fill(person.phone)
  await page.getByRole('button', { name: 'Confirm phone number after asking directly' }).click()
  await create.click()
  await expect(father).toBeFocused()
  await father.fill('Parent')
  await expect(year).toHaveCount(0)
  await create.click()
  await expect(year).toBeFocused()
  const warning = page.getByRole('region', { name: 'Students already registered with this name' })
  await expect(warning).toBeVisible()
  await father.fill('Different parent')
  await expect(year).toHaveCount(0)
  await expect(warning).toHaveCount(0)
  await expect(create).toBeEnabled()
  await create.click()
  await expect(page.getByRole('heading', { name: 'Account created' })).toBeVisible()
  await expect(page.getByRole('combobox', { name: 'Default course' })).toHaveCount(0)
  expect(posts).toBe(3)
})

for (const language of ['en', 'ar']) {
  test(`teacher invitation opens and saves the chosen course in ${language}`, async ({
    page,
    isMobile,
  }, testInfo) => {
    if (isMobile) await page.setViewportSize({ width: 320, height: 720 })
    await verifyCourseInvitation(page, testInfo, language)
  })

  test(`MCP invitation opens and reveals privately in ${language}`, async ({
    page,
    baseURL,
  }, testInfo) => {
    if (testInfo.project.name === 'mobile') await page.setViewportSize({ width: 320, height: 800 })
    await page.addInitScript(
      (value) => localStorage.setItem('halaqa-language-preference', value),
      language,
    )
    await mockAuth(page, adminId)
    const requestId = crypto.randomUUID()
    const otherCode = 'SyntheticInviteQRSTUVWXYZabcdefg'
    let reveals = 0
    const unrelatedReads: string[] = []
    page.on('request', (request) => {
      const path = new URL(request.url()).pathname
      if (path === '/api/admin' || path === '/api/notebook') unrelatedReads.push(path)
    })
    const account = {
      role: 'administrator',
      id: adminId,
      name: 'Synthetic Admin',
      canRead: true,
      canWrite: true,
      expiresAt: null,
    }
    await page.route('**/api/me', (route) => route.fulfill({ json: { account } }))
    await page.route('**/api/admin', (route) =>
      route.fulfill({ json: { accounts: [], teachers: [], students: [] } }),
    )
    await page.route('**/api/admin/accounts/invite-message', async (route) => {
      const request = route.request()
      expect(request.method()).toBe('POST')
      expect(request.headers()['x-user-id']).toBe(adminId)
      expect(request.postDataJSON()).toEqual({ requestId })
      reveals++
      if (reveals > 1) return route.fulfill({ status: 404, json: { error: 'Not found' } })
      return route.fulfill({
        json: {
          invitations: [
            {
              firstName: 'Ava',
              lastName: 'Example',
              role: 'teacher',
              phone: '+12025550103',
              code,
            },
            {
              firstName: 'Sam',
              lastName: 'Example',
              role: 'student',
              phone: '+12025550104',
              code: otherCode,
            },
          ],
        },
      })
    })

    await page.goto(
      `/?page=app&view=invitation-message&inviteMessage=${requestId}&settingsSection=students&account=${adminId}`,
    )
    const reveal = page.getByRole('button', {
      name: language === 'ar' ? 'إظهار الدعوة' : 'Reveal invitation',
    })
    await expect(reveal).toBeVisible()
    expect(reveals).toBe(0)
    expect(await page.locator('textarea').count()).toBe(0)
    await reveal.click()
    const message = page.getByRole('textbox', { name: 'Ava Example' })
    await expect(message).toBeVisible()
    const value = await message.inputValue()
    expect(value).not.toContain(otherCode)
    expect(value).not.toContain('+12025550103')
    expect(value).not.toContain('Ava Example')
    expect(value.split('\n')).toContain(`${baseURL}/?page=app#invite=${code}`)
    const otherMessage = await page.getByRole('textbox', { name: 'Sam Example' }).inputValue()
    expect(otherMessage).not.toContain('+12025550104')
    expect(otherMessage.split('\n')).toContain(`${baseURL}/?page=app#invite=${otherCode}`)
    await expect(message).toHaveCSS('direction', language === 'ar' ? 'rtl' : 'ltr')
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
    await page.context().grantPermissions(['clipboard-read', 'clipboard-write'])
    await page
      .locator('.invite-result')
      .filter({ has: message })
      .getByRole('button', { name: language === 'ar' ? 'نسخ الرسالة' : 'Copy message' })
      .click()
    await expect
      .poll(() =>
        page.evaluate(async () => (await navigator.clipboard.readText()).replaceAll('\r\n', '\n')),
      )
      .toBe(value)
    expect(
      await page.evaluate(
        (secret) =>
          [JSON.stringify(localStorage), JSON.stringify(sessionStorage), location.href].some(
            (text) => text.includes(secret),
          ),
        code,
      ),
    ).toBe(false)
    expect(reveals).toBe(1)
    await page.evaluate(() =>
      window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: true })),
    )
    await expect(message).toHaveCount(0)

    await page.reload()
    await expect(reveal).toBeVisible()
    await expect(message).toHaveCount(0)
    await reveal.click()
    await expect(page.getByRole('alert')).toBeVisible()
    expect(unrelatedReads).toEqual([])
    expect(reveals).toBe(2)
    await expect(message).toHaveCount(0)
    await page
      .getByRole('button', { name: language === 'ar' ? 'العودة إلى الطلاب' : 'Back to students' })
      .click()
    await expect(page).toHaveURL(`${baseURL}/?page=app&view=settings&settingsSection=students`)
    await expect(
      page.getByRole('heading', { name: language === 'ar' ? 'الطلاب' : 'Students', exact: true }),
    ).toBeVisible()
  })
}
