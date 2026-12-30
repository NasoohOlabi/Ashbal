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
  await page.route('**/api/admin', (route) =>
    route.fulfill({ json: { accounts: [], teachers: [], students: saved ? [saved] : [] } }),
  )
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
  const phoneSection = form.locator('fieldset.student-contact-phones')
  const row = (index: number) => phoneSection.locator('.student-contact-phone-row').nth(index)
  await testInfo.attach(`student-editor-top-${language}`, {
    body: await page.screenshot({ scale: 'css', animations: 'disabled' }),
    contentType: 'image/png',
  })
  await form.getByLabel(t('First name', 'الاسم الأول'), { exact: true }).fill('Synthetic')
  await form.getByLabel(t('Last name', 'اسم العائلة'), { exact: true }).fill('Learner')
  await row(0).getByRole('textbox').fill('0900000000')
  await expect(row(0).getByRole('radio')).toBeChecked()
  await phoneSection.getByRole('button', { name: t('Add number', 'إضافة رقم') }).click()
  await row(1).getByRole('combobox').selectOption('fatherPhone')
  await row(1).getByRole('textbox').fill('0900000002')
  await expect(row(0).getByRole('radio')).toBeChecked()
  await row(1).getByRole('radio').check()
  await phoneSection.getByRole('button', { name: t('Add number', 'إضافة رقم') }).click()
  await row(2).getByRole('combobox').selectOption('otherPhone')
  await row(2).getByRole('textbox').first().fill('0900000004')
  await row(2)
    .getByLabel(t('Custom label', 'تسمية الرقم المخصصة'))
    .fill(t('Older sister', 'الأخت الكبرى'))
  await phoneSection.scrollIntoViewIfNeeded()
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(
    true,
  )
  await testInfo.attach(`student-phones-${language}`, {
    body: await page.screenshot({ scale: 'css', animations: 'disabled' }),
    contentType: 'image/png',
  })
  await row(2).getByLabel(t('Custom label', 'تسمية الرقم المخصصة')).scrollIntoViewIfNeeded()
  await testInfo.attach(`student-editor-bottom-${language}`, {
    body: await page.screenshot({ scale: 'css', animations: 'disabled' }),
    contentType: 'image/png',
  })
  await form.getByRole('button', { name: t('Save student', 'حفظ الطالب') }).scrollIntoViewIfNeeded()
  await testInfo.attach(`student-editor-actions-${language}`, {
    body: await page.screenshot({ scale: 'css', animations: 'disabled' }),
    contentType: 'image/png',
  })
  await form.getByRole('button', { name: t('Save student', 'حفظ الطالب') }).click()
  await expect.poll(() => saved).not.toBeUndefined()
  expect(saved).toMatchObject({
    whatsapp: '0900000002',
    fatherPhone: '0900000002',
    unspecifiedPhone: '0900000000',
    otherPhone: '0900000004',
    otherPhoneLabel: t('Older sister', 'الأخت الكبرى'),
  })
  const edit = page
    .getByRole('row')
    .filter({ hasText: 'Learner' })
    .getByRole('button', { name: t('Edit', 'تعديل') })
  await edit.click()
  await expect(
    phoneSection.getByRole('radio', {
      name: t('Primary: Father’s phone', 'الرقم الأساسي: رقم هاتف الأب'),
    }),
  ).toBeChecked()
  await phoneSection
    .getByRole('radio', { name: t('Primary: Unspecified', 'الرقم الأساسي: غير محدد') })
    .check()
  await form.getByRole('button', { name: t('Save student', 'حفظ الطالب') }).click()
  await expect.poll(() => saved?.whatsapp).toBe('0900000000')
  expect(saved).toMatchObject({
    whatsapp: '0900000000',
    fatherPhone: '0900000002',
    unspecifiedPhone: null,
  })
  await edit.click()
  const fatherRow = phoneSection.locator('.student-contact-phone-row').filter({
    has: page.getByRole('textbox', {
      name: t('Phone number: Father’s phone', 'رقم الهاتف: رقم هاتف الأب'),
    }),
  })
  await fatherRow.getByRole('button', { name: t('Remove number', 'حذف الرقم') }).click()
  await form.getByRole('button', { name: t('Save student', 'حفظ الطالب') }).click()
  await expect.poll(() => saved?.fatherPhone).toBeNull()
  expect(saved?.whatsapp).toBe('0900000000')
}
