import { generateKeyPairSync, sign } from 'node:crypto'
import { expect, type Page, type TestInfo } from '@playwright/test'
import { clickAccountAction } from './profileActions'
import { courseId, mockSyntheticNotebook } from './syntheticNotebook'

export const peerUrl = '/?page=app&tab=attendance&course=' + courseId + '&date=2026-11-18'
export const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })

export function issuer(teacherActive = () => true) {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519')
  const administrator = Buffer.alloc(32, 1).toString('base64url')
  const teacher = Buffer.alloc(32, 2).toString('base64url')
  let version = Date.now()
  return async (page: Page, role: 'teacher' | 'administrator' | 'station' | 'student') => {
    await page.route('**/peers/authorize', (route) => {
      const { key, date } = route.request().postDataJSON()
      if (role === 'teacher' && !teacherActive()) return route.fulfill({ status: 403 })
      const member = role === 'administrator' ? administrator : role === 'teacher' ? teacher : null
      const certificate = Buffer.from(
        JSON.stringify({
          v: 2,
          key,
          role,
          member,
          canWrite: role !== 'student',
          expiresAt: member ? null : Date.now() + 16 * 3_600_000,
          courseId: role === 'station' ? courseId : null,
          date: role === 'station' ? date : null,
        }),
      ).toString('base64url')
      const signature = sign(
        null,
        Buffer.from('ashbal-peer-v1.' + certificate),
        privateKey,
      ).toString('base64url')
      const payload = Buffer.from(
        JSON.stringify({
          v: 1,
          issuedAt: ++version,
          members: teacherActive() ? [administrator, teacher] : [administrator],
        }),
      ).toString('base64url')
      const directory = member
        ? {
            payload,
            signature: sign(
              null,
              Buffer.from('ashbal-peer-directory-v1.' + payload),
              privateKey,
            ).toString('base64url'),
          }
        : undefined
      return route.fulfill({
        json: { issuer: publicKey.export({ format: 'jwk' }).x, certificate, signature, directory },
      })
    })
  }
}

export async function showNetwork(page: Page, ar = false) {
  await expect(page.locator('.profile-trigger').first()).toBeVisible()
  await clickAccountAction(page, ar ? 'الشبكة المحلية' : 'Local network')
  await expect(button(page, ar ? 'إغلاق لوحة الشبكة' : 'Close network panel')).toBeVisible()
}
export async function peerLayout(page: Page, info: TestInfo, language: 'en' | 'ar') {
  const ar = language === 'ar'
  await page.addInitScript(
    (lang) => localStorage.setItem('halaqa-language-preference', lang),
    language,
  )
  await mockSyntheticNotebook(page)
  await issuer()(page, 'administrator')
  await page.goto(peerUrl)
  await page.evaluate(() => navigator.serviceWorker.ready)
  await showNetwork(page, ar)
  const host = button(page, ar ? 'استضافة الشبكة' : 'Host network')
  const add = button(page, ar ? 'إضافة جهاز' : 'Add device')
  await expect(host).toBeVisible()
  const capture = async (step: string) => {
    const dialog = page.getByRole('dialog')
    expect(await dialog.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth - innerWidth),
    ).toBeLessThanOrEqual(1)
    await info.attach(
      'peers-' + step + '-' + language + '-' + (await page.evaluate(() => innerWidth)),
      {
        body: await page.screenshot({ scale: 'css', animations: 'disabled' }),
        contentType: 'image/png',
      },
    )
  }
  await capture('prepare')
  await host.click()
  await expect(add).toBeVisible()
  await button(page, ar ? 'إنهاء الشبكة' : 'End network').click()
  await page.context().setOffline(true)
  await page.clock.setFixedTime(new Date(Date.now() + 3 * 86_400_000))
  expect((await page.reload())?.fromServiceWorker()).toBe(true)
  await showNetwork(page, ar)
  await host.click()
  await expect(add).toBeVisible()
  await expect(
    page.getByText(ar ? /هذا المتصفح موثوق دون اتصال/ : /This browser is trusted offline/),
  ).toBeVisible()
  await capture('offline')
}

export async function pairDevice(host: Page, participant: Page) {
  const copy = async (source: Page, target: Page) => {
    const code = source.getByLabel('Pairing code', { exact: true })
    const input = target.getByLabel('Received code', { exact: true })
    await expect(source.getByRole('img', { name: 'Pairing QR code' })).toBeVisible()
    if (!(await code.isVisible())) await button(source, 'Show pairing text').click()
    if (!(await input.isVisible())) await button(target, 'Show pairing text').click()
    await input.fill(await code.inputValue())
    await button(target, 'Use code').click()
  }
  await button(host, 'Add device').click()
  await copy(host, participant)
  await copy(participant, host)
  await expect(participant.getByText('Connected', { exact: true })).toBeVisible({ timeout: 15000 })
  await expect(button(host, 'Add device')).toBeEnabled()
}
