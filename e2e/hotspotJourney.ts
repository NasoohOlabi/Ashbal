import { expect, type Page, type TestInfo } from '@playwright/test'

export const testLink = '/?page=app#hotspot-test'

export async function verifyHotspotLayout(page: Page, info: TestInfo, language: 'en' | 'ar') {
  const ar = language === 'ar'
  await page.addInitScript(
    (value) => localStorage.setItem('halaqa-language-preference', value),
    language,
  )
  await page.goto(testLink)
  await page.evaluate(() => navigator.serviceWorker.ready)
  await page.context().setOffline(true)
  expect((await page.reload())?.fromServiceWorker()).toBe(true)
  const host = page.getByRole('button', { name: ar ? 'استضافة الاختبار' : 'Host test' })
  await expect(host).toBeVisible()
  await expect(page.locator('html')).toHaveAttribute('dir', ar ? 'rtl' : 'ltr')
  const width = await page.evaluate(() => innerWidth)
  async function capture(name: string) {
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      width,
    )
    await info.attach(`hotspot-${name}-${width}-${language}`, {
      body: await page.screenshot({ scale: 'css', fullPage: true, animations: 'disabled' }),
      contentType: 'image/png',
    })
  }
  await capture('start')
  await host.click()
  for (const slot of [1, 2, 3]) {
    const action = page.getByRole('button', {
      name: ar ? `إقران المحطة ${slot}` : `Pair station ${slot}`,
    })
    await expect(action).toBeVisible()
    const box = await action.boundingBox()
    expect(box?.width).toBeGreaterThanOrEqual(44)
    expect(box?.height).toBeGreaterThanOrEqual(44)
  }
  await capture('host')
  await page.getByRole('button', { name: ar ? 'إقران المحطة 1' : 'Pair station 1' }).click()
  const qr = page.getByRole('img', { name: ar ? 'رمز QR للاقتران' : 'Pairing QR code' })
  await expect(qr).toBeVisible()
  const box = await qr.boundingBox()
  expect(box?.width).toBeGreaterThanOrEqual(200)
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width)
  await page.getByRole('button', { name: ar ? 'إلغاء الاقتران' : 'Cancel pairing' }).click()
  await expect(qr).toHaveCount(0)
  await page.getByRole('button', { name: ar ? 'إنهاء الاختبار' : 'End test' }).click()
  await page.getByRole('button', { name: ar ? 'الانضمام إلى الاختبار' : 'Join test' }).click()
  await page.getByRole('button', { name: ar ? 'إظهار نص الاقتران' : 'Show pairing text' }).click()
  await expect(page.getByLabel(ar ? 'الرمز المستلَم' : 'Received code')).toBeVisible()
  await capture('join')
}
