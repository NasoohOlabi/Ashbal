import { test, expect } from '@playwright/test'
import { courseId, mockSyntheticNotebook } from './syntheticNotebook'
for (const language of ['ar', 'en'] as const)
  test('quick edit ' + language, async ({ page }, info) => {
    if (info.project.name === 'mobile') await page.setViewportSize({ width: 320, height: 760 })
    await page.addInitScript(
      (lang) => localStorage.setItem('halaqa-language-preference', lang),
      language,
    )
    const { students } = await mockSyntheticNotebook(page, {
      role: 'teacher',
      phone: '0990000000',
      names: ['Samir Hasan'],
      studentDetails: [{ firstName: 'Samir', lastName: 'Hasan', birthYear: 2012 }],
    })
    await page.goto(
      '/?page=app&view=student&course=' + courseId + '&student=' + students[0].studentId,
    )
    await page
      .getByRole('button', {
        name: language === 'ar' ? 'تعديل الطالب' : 'Edit student',
        exact: true,
      })
      .click()
    const form = page.locator('.teacher-student-form')
    await expect(form).toBeVisible()

    const ar = language === 'ar'
    await expect(page.locator('#student-details-title')).toContainText('Samir Hasan')
    const fields = form.locator('.role-fields input')
    await expect(fields).toHaveCount(4)
    const tops = await fields.evaluateAll((inputs) =>
      inputs.map((input) => input.getBoundingClientRect().top),
    )
    expect(tops[0]).toBe(tops[1])
    expect(tops[2]).toBe(tops[3])
    expect(tops[2]).toBeGreaterThan(tops[0])
    const phones = form.locator('fieldset')
    const primary = phones.getByText(ar ? 'أساسي' : 'Primary', { exact: true })
    await expect(primary).toBeVisible()
    await phones.getByRole('button', { name: ar ? 'إضافة رقم' : 'Add number' }).click()
    const second = phones.locator('.student-contact-phone-row').last()
    await second.locator('input[type=tel]').fill('0990000001')
    await second.getByRole('radio').check()
    await expect(second.getByRole('radio')).toBeChecked()
    await second.getByRole('button', { name: ar ? 'حذف الرقم' : 'Remove number' }).click()
    await expect(phones.locator('legend span')).toBeVisible()
    await expect(phones.locator('input[type=tel]')).toHaveValue('0990000000')
    await expect(
      form.getByRole('button', { name: ar ? 'حفظ التغييرات' : 'Save changes' }),
    ).toBeEnabled()
    await form.getByRole('button', { name: ar ? 'إلغاء' : 'Cancel' }).click()
    await expect(form).toHaveCount(0)
  })
