import { test, expect } from '@playwright/test'
import { courseId, mockSyntheticNotebook } from './syntheticNotebook'
for (const language of ['ar', 'en']) {
  test('WhatsApp comparison ' + language, { tag: '@landscape' }, async ({ page }) => {
    const ar = language === 'ar'
    const { students } = await mockSyntheticNotebook(page)
    await page.addInitScript(
      (lang) => localStorage.setItem('halaqa-language-preference', lang),
      language,
    )
    await page.route('**/api/admin', (route) =>
      route.fulfill({
        json: {
          accounts: [],
          teachers: [],
          students: students.map((s, i) => ({
            ...s,
            firstName: s.name,
            lastName: '',
            teacherId: null,
            whatsapp: '099912345' + i,
          })),
        },
      }),
    )
    let stage = 'off'
    await page.route('**/api/admin/whatsapp', (route) => {
      const body = route.request().postDataJSON()
      if (body.action === 'pair-code') {
        expect(body.phone).toBe('963999123456')
        expect(stage).toBe('off')
        stage = 'pending'
      } else expect(body.action).toBe('status')
      if (stage !== 'ready')
        return route.fulfill({
          json: {
            phase: stage,
            owner: true,
            generation: 0,
            pairCode: stage === 'pending' ? 'TEST1234' : null,
          },
        })
      return route.fulfill({
        json: {
          phase: 'ready',
          generation: 1,
          owner: true,
          fresh: true,
          snapshot: {
            groups: [
              {
                id: 'one',
                name: 'Community',
                phones: ['+963999444444'],
                hidden: 1,
                code: 'syntheticExample',
              },
            ],
          },
        },
      })
    })
    await page.goto('/?page=app&view=courses&courseView=students&course=' + courseId)
    await page.getByRole('button', { name: ar ? 'واتساب' : 'WhatsApp', exact: true }).click()
    const dialog = page.getByRole('dialog')
    await expect(dialog.getByText(ar ? 'مسح رمز QR' : 'Scan QR code')).toBeVisible()
    await dialog.getByText(ar ? 'الربط برقم الهاتف' : 'Link with phone number').click()
    await dialog.getByRole('textbox').fill('٠٩٩٩١٢٣٤٥٦')
    await dialog.getByText(ar ? 'طلب رمز الربط' : 'Get pairing code').click()
    await expect(dialog.getByText('TEST–1234')).toBeVisible()
    expect(await dialog.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
    stage = 'ready'
    await dialog.getByRole('button', { name: ar ? 'إغلاق' : 'Close' }).click()
    await page.getByRole('button', { name: ar ? 'واتساب' : 'WhatsApp', exact: true }).click()
    await expect(dialog.getByText('TEST–1234')).toHaveCount(0)
    await expect(dialog.getByText('+963999444444')).toBeVisible()
    await expect(
      dialog.getByRole('button', { name: ar ? 'نسخ الدعوة' : 'Copy invitation' }).first(),
    ).toBeVisible()
    expect(await dialog.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
    await dialog.getByRole('button', { name: ar ? 'إغلاق' : 'Close' }).click()
    await expect(dialog).toHaveCount(0)
  })
}
