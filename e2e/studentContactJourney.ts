import { expect, type Page, type TestInfo } from '@playwright/test'
import { neonAdminStudentSchema } from '../shared/neon'
import { mockSyntheticNotebook } from './syntheticNotebook'

export async function verifyStudentContacts(page: Page, testInfo: TestInfo, language: 'en' | 'ar') {
  const t = (en: string, ar: string) => (language === 'ar' ? ar : en)
  await page.addInitScript(
    (value) => localStorage.setItem('halaqa-language-preference', value),
    language,
  )
  await mockSyntheticNotebook(page)
  let saved: Record<string, unknown> | undefined
  const board = () => ({ accounts: [], teachers: [], students: saved ? [saved] : [] })
  await page.route('**/api/admin', (route) => route.fulfill({ json: board() }))
  await page.route('**/api/admin/students', (route) => {
    const { updateOnly, ...input } = route.request().postDataJSON()
    expect(updateOnly).toBe(saved ? true : undefined)
    const body = neonAdminStudentSchema.parse(input)
    if (!('firstName' in body)) throw new Error('Expected separate name fields')
    saved = { ...saved, ...body, name: `${body.firstName} ${body.lastName}` }
    return route.fulfill({
      json: { workspaceSaved: true, studentId: body.studentId, name: saved.name },
    })
  })

  await page.goto('/?page=app&view=settings&settingsSection=students')
  await page.getByRole('button', { name: t('Add student', 'إضافة طالب'), exact: true }).click()
  const form = page.locator('form.role-editor')
  const field = (en: string, ar: string) => form.getByLabel(t(en, ar), { exact: true })
  const toggle = form.getByRole('button', {
    name: t('Additional phone numbers', 'أرقام هاتف إضافية'),
  })
  const save = form.getByRole('button', { name: t('Save student', 'حفظ الطالب') })
  const edit = page
    .getByRole('row')
    .filter({ hasText: 'Learner' })
    .getByRole('button', { name: t('Edit', 'تعديل') })
  const personal = field('Personal phone', 'رقم الهاتف الشخصي')
  const father = field('Father’s phone', 'رقم هاتف الأب')
  const mother = field('Mother’s phone', 'رقم هاتف الأم')
  const other = field('Other phone', 'رقم هاتف آخر')
  const label = field('Phone label', 'تسمية الرقم')
  const primary = field('WhatsApp number', 'رقم واتساب')
  const custom = t('Older sister', 'الأخت الكبرى')
  await expect(toggle).toHaveAttribute('aria-expanded', 'false')
  await expect(personal).toBeHidden()
  await field('First name', 'الاسم الأول').fill('Synthetic')
  await field('Last name', 'اسم العائلة').fill('Learner')
  await primary.fill('0900000000')
  await toggle.click()
  expect((await toggle.boundingBox())?.height).toBeGreaterThanOrEqual(44)
  for (const [index, input] of [personal, father, mother, other].entries()) {
    await expect(input).toHaveAttribute('dir', 'ltr')
    await input.fill(`090000000${index + 1}`)
  }
  await label.fill(custom)
  await toggle.evaluate((element) => element.scrollIntoView({ block: 'start' }))
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(
    true,
  )
  await testInfo.attach(`student-phones-${language}`, {
    body: await page.screenshot({ scale: 'css', animations: 'disabled' }),
    contentType: 'image/png',
  })
  await toggle.click()
  await save.click()
  await expect(edit).toBeVisible()
  expect(saved).toMatchObject({
    personalPhone: '0900000001',
    fatherPhone: '0900000002',
    motherPhone: '0900000003',
    otherPhone: '0900000004',
    otherPhoneLabel: custom,
    whatsapp: '0900000000',
  })
  await page.reload()
  await edit.click()
  await toggle.click()
  await expect(label).toHaveValue(custom)
  await expect(father).toHaveValue('0900000002')
  await expect(other).toHaveValue('0900000004')
  await other.clear()
  await father.fill('0900000005')
  await save.click()
  await edit.click()
  await toggle.click()
  await expect(other).toHaveValue('')
  await expect(label).toHaveValue('')
  await expect(father).toHaveValue('0900000005')
  await expect(mother).toHaveValue('0900000003')
  await expect(primary).toHaveValue('0900000000')
}
