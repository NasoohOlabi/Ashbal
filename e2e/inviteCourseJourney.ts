import { expect, type Page, type TestInfo } from '@playwright/test'
import { syntheticInvitation } from './inviteRecipient'
import { courseId, mockSyntheticNotebook } from './syntheticNotebook'

export const invitationCourses = [
  { id: courseId, name: 'Morning group', open: true, globalDefault: true },
  { id: '40000000-0000-4000-8000-000000000002', name: 'Evening group', open: true },
  { id: '40000000-0000-4000-8000-000000000003', name: 'Last term', open: false },
]

export async function verifyCourseInvitation(page: Page, testInfo: TestInfo, language: string) {
  const ar = language === 'ar'
  const invite = syntheticInvitation()
  const selected = invitationCourses[1]
  const userId = '10000000-0000-4000-8000-000000000005'
  await page.addInitScript(
    (value) => localStorage.setItem('halaqa-language-preference', value),
    language,
  )
  const { teacher: administrator } = await mockSyntheticNotebook(page, {
    courses: invitationCourses,
  })
  await page.route('**/api/admin/accounts/invite', (route) =>
    route.fulfill({
      json: {
        invitations: [{ ...route.request().postDataJSON().people[0], code: invite.code }],
      },
    }),
  )
  await page.goto('/?page=app&view=settings&settingsSection=teachers')
  await page
    .getByRole('button', { name: ar ? 'إنشاء حسابات' : 'Create accounts', exact: true })
    .click()
  await page.getByLabel(ar ? 'الاسم الأول' : 'First name').fill('Ava')
  await page.getByLabel(ar ? 'اسم العائلة' : 'Last name').fill('Example')
  await page.getByRole('textbox', { name: ar ? 'رقم الهاتف' : 'Phone number' }).fill('+12025550101')
  await page
    .getByRole('button', {
      name: ar ? 'أكد رقم الهاتف بعد السؤال مباشرة' : 'Confirm phone number after asking directly',
    })
    .click()
  await page
    .getByRole('button', { name: ar ? 'إنشاء حساب' : 'Create account', exact: true })
    .click()
  const picker = page.getByRole('combobox', { name: ar ? 'الدورة الافتراضية' : 'Default course' })
  await expect(picker).toHaveValue('')
  await expect(picker.locator('option')).toHaveCount(3)
  await expect(picker.locator('option', { hasText: 'Last term' })).toHaveCount(0)
  await picker.selectOption({ label: selected.name })
  await picker.scrollIntoViewIfNeeded()
  expect((await picker.boundingBox())?.height).toBeGreaterThanOrEqual(44)
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  await testInfo.attach(`teacher-invite-${language}`, {
    body: await page.screenshot({ scale: 'css', animations: 'disabled' }),
    contentType: 'image/png',
  })
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write'])
  await page.getByRole('button', { name: ar ? 'نسخ الرسالة' : 'Copy message' }).click()
  const link = `${new URL(page.url()).origin}${invite.href}&course=${selected.id}`
  const clipboardLink = () =>
    page.evaluate(async () => (await navigator.clipboard.readText()).split('\n').at(-1))
  await expect.poll(clipboardLink).toBe(link)
  const copied = await clipboardLink()
  if (!copied) throw new Error('Missing teacher invitation')
  await invite.mock(page, { courses: invitationCourses, userId, seedDefaultCourse: false })
  await page.goto(copied)
  const course = page.locator('.workspace-course-name')
  await expect(course).toHaveAccessibleDescription(selected.name)
  await expect(page).toHaveURL((url) => !url.hash && url.searchParams.get('course') === selected.id)
  const preference = (id: string) =>
    page.evaluate((key) => localStorage.getItem('halaqa-course:' + key), id)
  expect(await preference(administrator.id)).toBe(JSON.stringify(courseId))
  await expect.poll(() => preference(userId)).toBe(JSON.stringify(selected.id))
  await page.goto('/?page=app')
  await expect(course).toHaveAccessibleDescription(selected.name)
  await course.click()
  await page
    .getByRole('button', { name: ar ? 'استخدام الدورة الافتراضية للجميع' : 'Use global default' })
    .click()
  await expect(course).toHaveAccessibleDescription(invitationCourses[0].name)
  await page.goto(copied)
  await expect(page.getByRole('alert')).toBeVisible()
  expect(await preference(userId)).not.toBe(JSON.stringify(selected.id))
  expect(invite.submissions()).toBe(2)
}
