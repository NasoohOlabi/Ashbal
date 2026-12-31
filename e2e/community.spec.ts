import { test, expect } from '@playwright/test'
import { courseId, mockSyntheticNotebook } from './syntheticNotebook'
for (const language of ['ar', 'en']) {
  test('WhatsApp comparison ' + language, { tag: '@landscape' }, async ({ page }, info) => {
    const ar = language === 'ar'
    const { students } = await mockSyntheticNotebook(page)
    let fatherPhone: string | null = null
    let attempts = 0
    await page.route('**/api/student/sync', (route) => {
      const { operation } = route.request().postDataJSON()
      expect(operation).toMatchObject({
        kind: 'profile-v1',
        studentId: students[1].studentId,
        expected: { fatherPhone: null },
      })
      expect(operation.changes).toEqual({ fatherPhone: '+963999444444' })
      if (++attempts === 1)
        return route.fulfill({
          json: {
            id: operation.id,
            kind: 'conflict',
            currentWhatsapp: '0999123451',
            profileConflicts: ['fatherPhone'],
          },
        })
      fatherPhone = operation.changes.fatherPhone
      return route.fulfill({
        json: {
          id: operation.id,
          kind: 'saved',
          currentWhatsapp: '0999123451',
          profile: {
            firstName: students[1].name,
            lastName: '',
            whatsapp: '0999123451',
            location: null,
            birthYear: null,
            fatherPhone,
          },
        },
      })
    })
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
            fatherPhone: i === 1 ? fatherPhone : null,
          })),
        },
      }),
    )
    let stage = 'error'
    let interrupted = 0
    await page.route('**/api/admin/whatsapp', (route) => {
      const body = route.request().postDataJSON()
      if (body.action === 'directory')
        return route.fulfill({ json: { students: [], groups: [], account: null } })
      if (body.action === 'disconnect') {
        expect(stage).toBe('error')
        stage = 'off'
      } else if (body.action === 'pair-code') {
        expect(body.phone).toBe('963999123456')
        expect(stage).toBe('off')
        stage = 'pending'
      } else if (body.action === 'sync') {
        expect(stage).toBe('linked')
        stage = 'syncing'
        return route.fulfill({ json: { phase: 'pending', owner: true, generation: 1 } })
      } else {
        expect(body.action).toBe('status')
        if (stage === 'syncing') {
          interrupted++
          if (interrupted === 1) return route.abort('failed')
          if (interrupted === 2 && ar) return route.fulfill({ status: 429 })
          stage = 'ready'
        }
      }
      if (stage !== 'ready')
        return route.fulfill({
          json: {
            phase: stage === 'linked' ? 'ready' : stage,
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
          mapping: { two: 'all' },
          snapshot: {
            groups: [
              {
                id: 'one',
                name: 'Community',
                phones: ['+963999444444'],
                hidden: 1,
                code: 'syntheticExample',
              },
              { id: 'two', name: 'Second group', phones: [], hidden: 0, code: 'syntheticSecond' },
            ],
          },
        },
      })
    })
    await page.goto('/?page=app&view=settings&settingsSection=hub&course=' + courseId)
    await page
      .getByRole('link', { name: ar ? 'ربط الهاتف' : 'Phone connection', exact: true })
      .click()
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
    stage = 'linked'
    await page.goto('/?page=app&view=settings&settingsSection=hub&course=' + courseId)
    const category = page
      .locator('.settings-hub-category')
      .filter({ hasText: ar ? 'واتساب' : 'WhatsApp' })
    await expect(category.getByRole('link')).toHaveCount(4)
    await category.getByRole('link', { name: ar ? 'مقارنة العضوية' : 'Compare membership' }).click()
    await expect(page).toHaveURL(/courseView=whatsapp-diff/)
    await screen.getByRole('button', { name: ar ? 'تحديث العضوية' : 'Refresh membership' }).click()
    if (ar) {
      const retry = screen.getByRole('button', { name: 'إعادة التحقق من الحالة' })
      await expect(retry).toBeVisible({ timeout: 10000 })
      await expect(screen.locator('.wa-wait')).toHaveCount(0)
      await retry.click()
    }
    await expect(screen.getByText('+963 999 444 444')).toBeVisible({ timeout: 10000 })
    await expect(screen.getByRole('alert')).toHaveCount(0)
    await expect(screen.getByRole('link', { name: '+963 999 444 444' })).toHaveAttribute(
      'href',
      'tel:+963999444444',
    )
    await page.context().grantPermissions(['clipboard-read', 'clipboard-write'])
    const copy = screen.getByRole('button', { name: ar ? /نسخ الرقم/ : /Copy number/ })
    await expect(copy).toHaveCSS('box-shadow', 'none')
    await expect(copy).toHaveCSS('width', '44px')
    await info.attach('phone-row', {
      body: await copy.locator('xpath=ancestor::section[1]').screenshot(),
      contentType: 'image/png',
    })
    await copy.click()
    await expect(screen.getByText(ar ? 'تم النسخ' : 'Copied', { exact: true })).toBeAttached()
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe('+963999444444')
    expect(interrupted).toBe(ar ? 3 : 2)
    await screen.getByRole('button', { name: ar ? /ربط بطالب/ : /Assign to student/ }).click()
    const form = screen.getByRole('group', { name: ar ? 'ربط بطالب' : 'Assign to student' })
    await form.getByRole('searchbox').fill('Omar')
    await form.getByRole('button', { name: /Omar/ }).click()
    await expect(form.locator('option[value="whatsapp"]')).toHaveCount(0)
    await form.getByRole('combobox').selectOption('fatherPhone')
    expect(await screen.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
    const save = form.getByRole('button', { name: ar ? 'حفظ الرقم' : 'Save number' })
    await save.scrollIntoViewIfNeeded()
    await info.attach('assign-contact', { body: await page.screenshot(), contentType: 'image/png' })
    await save.click()
    await expect(form.getByRole('alert')).toBeVisible()
    await expect(save).toBeDisabled()
    await form.getByRole('combobox').selectOption('fatherPhone')
    await save.click()
    await expect(screen.getByText('+963 999 444 444')).toHaveCount(0)
    await expect(screen.getByRole('progressbar')).toHaveAttribute('value', '1')
    await screen.getByRole('button', { name: ar ? 'مجموعات المجتمع' : 'Community groups' }).click()
    await expect(screen.getByText('+963 999 444 444')).toHaveCount(0)
    await expect(screen.getByRole('combobox')).toHaveCount(2)
    await page.goBack()
    await category.getByRole('link', { name: ar ? 'مجموعات المجتمع' : 'Community groups' }).click()
    await expect(page).toHaveURL(/courseView=whatsapp-groups/)
    await expect(screen.getByRole('combobox')).toHaveCount(2)
    await page.goBack()
    await category.getByRole('link', { name: ar ? 'دعوات المجموعات' : 'Group invitations' }).click()
    await expect(page).toHaveURL(/courseView=whatsapp-invites/)
    await expect(
      screen.getByRole('button', { name: ar ? 'نسخ الدعوة' : 'Copy invitation' }).first(),
    ).toBeVisible()
    await page.goto('/?page=app&view=courses&courseView=students&course=' + courseId)
    await page.getByRole('button', { name: ar ? 'واتساب' : 'WhatsApp', exact: true }).click()
    await expect(screen.getByText('TEST–1234')).toHaveCount(0)
    await expect(screen.getByRole('progressbar')).toHaveAttribute('value', '1')
    await expect(screen.getByText('+963 999 444 444')).toHaveCount(0)
    await screen.getByRole('combobox').first().selectOption('two')
    await info.attach('membership', { body: await page.screenshot(), contentType: 'image/png' })
    await screen.getByRole('button', { name: ar ? 'دعوات المجموعات' : 'Group invitations' }).click()
    await expect(page).toHaveURL(/courseView=whatsapp-invites/)
    await expect(screen.getByRole('combobox').first()).toHaveValue('two')
    await expect(
      screen.getByRole('button', { name: ar ? 'نسخ الدعوة' : 'Copy invitation' }).first(),
    ).toBeVisible()
    expect(await screen.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
    await page.goBack()
    await expect(screen).toHaveCount(0)
  })
}
