import { z } from 'zod'
import type { Claims } from './identity'
import type { ScanTotal } from './model'

const digest = z.string().regex(/^[A-Za-z0-9_-]{43}$/)
export const scanSchema = z.strictObject({
  type: z.literal('scan'),
  sequence: z.int().positive().max(2147483647),
  digest,
})
export const saltSchema = z.strictObject({ type: z.literal('salt'), salt: digest })
export const totalSchema = z.strictObject({
  type: z.literal('total'),
  courseId: z.uuid(),
  date: z.iso.date(),
  unique: z.int().nonnegative().max(20000),
  repeats: z.int().nonnegative().max(20000),
})
export type Capture = { pairingId: string; date: string; sequence: number; qr: string }

function encode(bytes: Uint8Array) {
  return btoa(String.fromCharCode(...bytes))
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replaceAll('=', '')
}

export async function scanKey(salt: string) {
  const bytes = Uint8Array.from(
    atob(digest.parse(salt).replaceAll('-', '+').replaceAll('_', '/')),
    (c) => c.charCodeAt(0),
  )
  return crypto.subtle.importKey('raw', bytes, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
}

// The reusable student card never leaves the station on the peer channel.
export async function scanMessage(key: CryptoKey, scan: Capture) {
  const signature = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(scan.qr))
  return { type: 'scan', sequence: scan.sequence, digest: encode(new Uint8Array(signature)) }
}

export function acceptsTotal(claims: Claims, total: ScanTotal) {
  return (
    claims.role === 'administrator' ||
    claims.role === 'teacher' ||
    (claims.role === 'station' && claims.courseId === total.courseId && claims.date === total.date)
  )
}

// Dedupe a retry by origin and queue sequence. The same card at another
// station counts as a repeat. These figures have no effect on attendance.
export function scanCounter() {
  const groups = new Map<string, { salt: string; events: Set<string>; cards: Set<string> }>()
  function group(claims: Claims) {
    if (claims.role !== 'station' || !claims.courseId || !claims.date)
      throw new Error('Station required')
    const key = claims.courseId + ':' + claims.date
    let value = groups.get(key)
    if (!value) {
      if (groups.size >= 64) throw new Error('Too many station groups')
      value = {
        salt: encode(crypto.getRandomValues(new Uint8Array(32))),
        events: new Set(),
        cards: new Set(),
      }
      groups.set(key, value)
    }
    return { value, courseId: claims.courseId, date: claims.date }
  }
  return {
    salt: (claims: Claims) => group(claims).value.salt,
    record(claims: Claims, scan: z.infer<typeof scanSchema>): ScanTotal | undefined {
      const {
        value: { cards, events },
        courseId,
        date,
      } = group(claims)
      const id = claims.key + ':' + scan.sequence
      if (events.has(id)) return
      if (events.size >= 20000) throw new Error('Station group full')
      events.add(id)
      cards.add(scan.digest)
      return { courseId, date, unique: cards.size, repeats: events.size - cards.size }
    },
  }
}
