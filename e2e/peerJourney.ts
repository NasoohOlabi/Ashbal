import { generateKeyPairSync, sign } from 'node:crypto'
import { type Page } from '@playwright/test'
import { courseId } from './syntheticNotebook'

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
