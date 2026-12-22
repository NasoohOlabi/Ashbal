import { test, expect } from '@playwright/test'
import { courseId, mockSyntheticNotebook } from './syntheticNotebook'
for (const language of ['ar', 'en']) {
  test('WhatsApp comparison ' + language, { tag: '@landscape' }, async ({ page }, info) => {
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
    let stage = 'error'
    await page.route('**/api/admin/whatsapp', (route) => {
      const body = route.request().postDataJSON()
      if (body.action === 'disconnect') {
        expect(stage).toBe('error')
        stage = 'off'
      } else if (body.action === 'pair-code') {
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
    await page.goto('/?page=app&view=settings&settingsSection=hub&course=' + courseId)
    await page.getByRole('link', { name: ar ? 'واتساب' : 'WhatsApp', exact: true }).click()
    const screen = page.locator('.wa-flow')
    await expect(page).toHaveURL(/courseView=whatsapp/)
    await screen
      .getByRole('button', { name: ar ? 'إعادة ضبط الربط والمحاولة مجدداً' : 'Reset and try again' })
      .click()
    await expect(screen.getByRole('textbox')).toBeVisible()
    await info.attach('phone-setup', { body: await page.screenshot(), contentType: 'image/png' })
    await screen.getByRole('button', { name: ar ? 'رمز QR' : 'QR code', exact: true }).click()
    await expect(screen.getByText(ar ? 'عرض رمز QR' : 'Show QR code')).toBeVisible()
    await screen
      .getByRole('button', { name: ar ? 'رقم الهاتف' : 'Phone number', exact: true })
      .click()
    if ((page.viewportSize()?.height ?? 0) > 640)
      await expect(
        screen.getByRole('button', { name: ar ? 'طلب رمز الربط' : 'Get pairing code' }),
      ).toBeInViewport({ ratio: 1 })
    await screen.getByRole('textbox').fill('٠٩٩٩١٢٣٤٥٦')
    await screen.getByText(ar ? 'طلب رمز الربط' : 'Get pairing code').click()
    await expect(screen.getByText('TEST–1234')).toBeVisible()
    expect(await screen.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
    stage = 'ready'
    await page.goto('/?page=app&view=courses&courseView=students&course=' + courseId)
    await page.getByRole('button', { name: ar ? 'واتساب' : 'WhatsApp', exact: true }).click()
    await expect(screen.getByText('TEST–1234')).toHaveCount(0)
    await expect(screen.getByText('+963999444444')).toBeVisible()
    await info.attach('membership', { body: await page.screenshot(), contentType: 'image/png' })
    await expect(
      screen.getByRole('button', { name: ar ? 'نسخ الدعوة' : 'Copy invitation' }).first(),
    ).toBeVisible()
    expect(await screen.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
    await page.goBack()
    await expect(screen).toHaveCount(0)
  })
}
