import { expect, type Page, type TestInfo } from '@playwright/test'
import { courseId, mockSyntheticNotebook } from './syntheticNotebook'

export async function verifyMemorization(page: Page, info: TestInfo, ar: boolean) {
  const { students, enrollments } = await mockSyntheticNotebook(page)
  const studentId = students[0].studentId
  const enrollmentId = enrollments[0].id
  const credit = { memorizedOn: '2026-01-03', enrollmentId }
  const pages = [582, 583, 584, 591, 595, 596, 597, 598, 599, 600, 601, 602, 603, 604].map(
    (page) => ({ ...credit, id: crypto.randomUUID(), page }),
  )
  const part = { ...credit, id: crypto.randomUUID(), page: 592, parts: [{ ...credit, surah: 87 }] }
  let saved = false
  let operation = ''
  await page.route('**/api/memorization?*', (r) =>
    r.fulfill({
      json: {
        pages,
        partials: saved ? [part] : [],
        enrollments: [{ id: enrollmentId, courseId, name: 'Winter', active: true, open: true }],
      },
    }),
  )
  await page.route('**/api/memorization/record', (r) => {
    const body = r.request().postDataJSON()
    expect(body).toMatchObject({ studentId, fromPage: 591, toPage: 592, surah: 87, enrollmentId })
    operation = body.id
    saved = true
    return r.fulfill({ json: { ok: true } })
  })
  await page.route('**/api/memorization/correct', (r) => {
    expect(r.request().postDataJSON()).toMatchObject({
      kind: 'undo',
      studentId,
      eventId: operation,
    })
    saved = false
    return r.fulfill({ json: { ok: true } })
  })
  if (ar) await page.addInitScript(() => localStorage.setItem('halaqa-language-preference', 'ar'))
  await page.goto('/?page=app&view=memorization&student=' + studentId)
  const button = (name: string) => page.getByRole('button', { name, exact: true })
  async function capture(name: string) {
    await page.evaluate(() => document.fonts.ready)
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
    await info.attach(name, {
      body: await page.screenshot({ scale: 'css' }),
      contentType: 'image/png',
    })
  }
  const totals = page.locator('.memo-summary b')
  await expect(totals).toHaveText(['14', '27'])
  await capture('surahs')
  if (info.project.name === 'mobile') {
    await page.setViewportSize({ width: 320, height: 740 })
    await capture('narrow')
  }
  const summaryTop = () =>
    page.locator('.memo-summary').evaluate((el) => el.getBoundingClientRect().top + window.scrollY)
  const initialTop = await summaryTop()
  await page.locator('.memo-partial .memo-quick').click()
  const dialog = page.getByRole('dialog')
  await expect(dialog).toContainText('16–19')
  await expect(dialog.locator('.memo-note')).toBeVisible()
  await dialog.locator('select').selectOption(enrollmentId)
  await capture('record')
  await dialog.locator('button.primary').click()
  await expect(totals).toHaveText(['14', '28'])
  const toast = page.locator('[data-workspace-toast][data-kind="success"]')
  await expect(toast).toContainText(ar ? 'تم الحفظ.' : 'Saved.')
  expect(await summaryTop()).toBe(initialTop)
  await page.evaluate(() => window.scrollTo(0, 0))
  await capture('saved')
  await button(ar ? 'الخريطة' : 'Map').click()
  await page.locator('.memo-tiles .some').click()
  await expect(page.locator('.memo-focus h2')).toContainText('592')
  await capture('map')
  await button(ar ? 'الصفحات' : 'Pages').click()
  await expect(page.locator('.memo-list .memo-row')).toHaveCount(15)
  await capture('pages')
  await toast.getByRole('button', { name: ar ? 'تراجع' : 'Undo' }).click()
  await expect(totals).toHaveText(['14', '27'])
  await expect(toast).toContainText(ar ? 'تم الحفظ.' : 'Saved.')
  await page.mouse.move(0, 0)
  await expect(toast).toHaveCount(0, { timeout: 10000 })
  expect(await summaryTop()).toBe(initialTop)
  await page.reload()
  await expect(page.locator('.memo-list .memo-row')).toHaveCount(14)
  await button(ar ? 'تسجيل' : 'Record').click()
  await dialog.locator('input').fill('٥٩٢')
  await dialog.locator('.memo-row').click()
  await expect(dialog.locator('.memo-options .memo-between')).toHaveCount(2)
  await dialog.locator('.icon-button').click()
  await expect(dialog).toHaveCount(0)
}
