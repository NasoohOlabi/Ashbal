import { expect, type Page, type TestInfo } from '@playwright/test'
import { courseId, mockSyntheticNotebook } from './syntheticNotebook'

export async function verifyRosterAccounts(page: Page, testInfo: TestInfo, language: 'en' | 'ar') {
  const ar = language === 'ar'
  const t = (en: string, arabic: string) => (ar ? arabic : en)
  await page.addInitScript(
    (value) => localStorage.setItem('halaqa-language-preference', value),
    language,
  )
  await mockSyntheticNotebook(page)
  const teacherId = crypto.randomUUID()
  const studentId = crypto.randomUUID()
  const teacherName = 'Synthetic Instructor'
  const studentName = 'Synthetic Learner'
  const provisioned = { active: true, expiresAt: null, rosterProvisioned: true }
  const teacher = {
    ...provisioned,
    authUserId: crypto.randomUUID(),
    teacherId,
    studentId: null,
    role: 'teacher',
    name: teacherName,
  }
  const student = {
    ...provisioned,
    authUserId: crypto.randomUUID(),
    teacherId: null,
    studentId,
    role: 'student',
    name: studentName,
  }
  const board = () => ({
    accounts: [teacher, student],
    teachers: [{ teacherId, name: teacherName, active: teacher.active }],
    teacherDirectory: [{ ...teacher, groups: [], approvedAccess: teacher.active }],
    students: [
      {
        ...student,
        teacherId,
        firstName: 'Synthetic',
        lastName: 'Learner',
        group: '',
      },
    ],
  })
  await page.route('**/api/admin', (route) => route.fulfill({ json: board() }))
  await page.route('**/api/admin/accounts/grant', async (route) => {
    const body = route.request().postDataJSON()
    if (body.authUserId === student.authUserId) {
      expect(body).toEqual({ authUserId: student.authUserId, role: 'administrator' })
      student.role = body.role
    } else {
      expect(body).toEqual({ authUserId: teacher.authUserId, role: 'teacher', active: true })
      teacher.active = true
    }
    return route.fulfill({ json: board() })
  })
  await page.route('**/api/admin/accounts/disable', async (route) => {
    expect(route.request().postDataJSON()).toEqual({ authUserId: teacher.authUserId })
    teacher.active = false
    return route.fulfill({ json: board() })
  })
  const code = 'SyntheticInviteABCDEFGHIJKLMNOPQ'
  await page.route('**/api/admin/accounts/reissue-invitation', (route) => {
    const recipient =
      route.request().postDataJSON().authUserId === student.authUserId ? student : teacher
    expect(route.request().postDataJSON()).toEqual({ authUserId: recipient.authUserId })
    return route.fulfill({
      json: {
        invitations: [
          { firstName: recipient.name, lastName: '', role: recipient.role, phone: '', code },
        ],
      },
    })
  })

  const settings = page.getByRole('navigation', { name: t('Settings sections', 'أقسام الإعدادات') })
  await page.goto('/?page=app&view=settings&settingsSection=accounts')
  await expect(
    settings.getByRole('link', { name: t('Accounts', 'الحسابات'), exact: true }),
  ).toHaveCount(0)
  await expect(
    settings.getByRole('link', { name: t('Students', 'الطلاب'), exact: true }),
  ).toHaveAttribute('aria-current', 'page')
  await page
    .getByRole('row')
    .filter({ hasText: 'Learner' })
    .getByRole('button', { name: t('Edit', 'تعديل') })
    .click()
  const access = page.getByRole('region', { name: t('Account access', 'الوصول إلى الحساب') })
  const role = access.getByRole('combobox', { name: t('Role', 'الدور') })
  await expect(role).toHaveValue('student')
  expect(
    await role
      .locator('option')
      .evaluateAll((options) => options.map((option) => (option as HTMLOptionElement).value)),
  ).toEqual(['administrator', 'teacher', 'student'])
  await expect(access.getByLabel(t('Sign-in phone number', 'رقم هاتف الدخول'))).toHaveValue('')
  const invitation = t('Create a new invitation link', 'إنشاء رابط دعوة جديد')
  const defaultCourse = access.getByRole('combobox', {
    name: t('Default course', 'الدورة الافتراضية'),
  })
  async function createLink() {
    await access.getByRole('button', { name: invitation }).click()
    await page
      .getByRole('alertdialog', { name: invitation })
      .getByRole('button', { name: t('Create link', 'إنشاء الرابط') })
      .click()
  }
  await createLink()
  await expect(access.getByRole('textbox', { name: studentName })).toHaveValue(
    new RegExp(`#invite=${code}$`),
  )
  await expect(defaultCourse).toHaveCount(0)
  await access.getByRole('button', { name: t('Close', 'إغلاق'), exact: true }).click()
  await role.selectOption('administrator')
  const save = access.getByRole('button', { name: t('Save role', 'حفظ الدور') })
  await save.scrollIntoViewIfNeeded()
  const bounds = await save.boundingBox()
  expect(bounds?.width).toBeGreaterThanOrEqual(44)
  expect(bounds?.height).toBeGreaterThanOrEqual(44)
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(
    true,
  )
  await testInfo.attach(`student-account-${language}`, {
    body: await page.screenshot({ scale: 'css' }),
    contentType: 'image/png',
  })
  await save.click()
  await expect(page.locator('[data-workspace-toast][data-kind="success"]:visible')).toBeVisible()
  await expect(role).toHaveValue('administrator')

  await page.goto('/?page=app&view=settings&settingsSection=teachers')
  await page.getByRole('button', { name: teacherName, exact: true }).click()
  await expect(role).toHaveValue('teacher')
  await access.getByRole('button', { name: t('Disable access', 'تعطيل الوصول') }).click()
  const enable = access.getByRole('button', { name: t('Enable access', 'تفعيل الوصول') })
  await expect(enable).toBeVisible()
  await enable.click()
  await expect(
    access.getByRole('button', { name: t('Disable access', 'تعطيل الوصول') }),
  ).toBeVisible()
  await access.scrollIntoViewIfNeeded()
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(
    true,
  )
  await testInfo.attach(`teacher-account-${language}`, {
    body: await page.screenshot({ scale: 'css' }),
    contentType: 'image/png',
  })
  await createLink()
  await defaultCourse.selectOption(courseId)
  await expect(access.getByRole('textbox', { name: teacherName })).toHaveValue(
    new RegExp(`#invite=${code}&course=${courseId}$`),
  )
}
