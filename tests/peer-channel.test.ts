import { generateKeyPairSync, sign } from 'node:crypto'
import { expect, test, vi } from 'vitest-runner'
import { channelPolicy, connectChannel } from '../src/peers/channel'
import type { Claims, Identity } from '../src/peers/identity'
import { acceptsTotal, scanCounter, scanKey, scanMessage, scanSchema } from '../src/peers/scans'

const authority = generateKeyPairSync('ed25519')
function device(role: Claims['role']): Identity {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519')
  const claims: Claims = {
    v: 1,
    key: publicKey.export({ format: 'jwk' }).x!,
    role,
    canWrite: role !== 'student',
    expiresAt: Date.now() + 60_000,
    courseId: role === 'station' ? '143c6635-1be5-4e78-bad3-79ffb7212cb5' : null,
    date: role === 'station' ? '2026-12-15' : null,
  }
  const certificate = Buffer.from(JSON.stringify(claims)).toString('base64url')
  return {
    claims,
    issuer: authority.publicKey.export({ format: 'jwk' }).x!,
    certificate: {
      certificate,
      signature: sign(
        null,
        Buffer.from('ashbal-peer-v1.' + certificate),
        authority.privateKey,
      ).toString('base64url'),
    },
    sign: async (text) => sign(null, Buffer.from(text), privateKey).toString('base64url'),
  }
}

function connected(offer = 'first', role: Claims['role'] = 'administrator') {
  const ready = vi.fn()
  const failed = vi.fn()
  const delivered = vi.fn(async () => {})
  const data: unknown[] = []
  const hostIdentity = device(role)
  const participant = device('teacher')
  const host = connectChannel({
    ...channelPolicy(hostIdentity),
    hosting: true,
    offer: 'first',
    answer: 'answer',
    ready,
    receive: delivered,
    failed,
    send: (value) => {
      data.push(value)
      peer.handle(value)
    },
  })
  const peer = connectChannel({
    ...channelPolicy(participant),
    hosting: false,
    offer,
    answer: 'answer',
    ready,
    receive: delivered,
    failed,
    send: (value) => host.handle(value),
  })
  return {
    data,
    host,
    peer,
    ready,
    delivered,
    failed,
    hostIdentity,
    close() {
      host.close()
      peer.close()
    },
  }
}

test('discards pre-proof traffic and reassembles large Unicode messages in order', async () => {
  const link = connected()
  try {
    link.host.publish({ text: 'do not send' })
    await vi.waitFor(() => expect(link.ready).toHaveBeenCalledTimes(2))
    const data = { text: 'أهلًا 📚'.repeat(1200) }
    link.host.publish(data)
    link.host.publish({ text: 'after' })
    await vi.waitFor(() => expect(link.delivered).toHaveBeenCalledTimes(2))
    expect(link.delivered).toHaveBeenNthCalledWith(1, link.hostIdentity.claims, data)
    expect(link.delivered).toHaveBeenNthCalledWith(2, link.hostIdentity.claims, { text: 'after' })
    expect(link.failed).not.toHaveBeenCalled()
    expect(link.data.every((value) => Buffer.byteLength(JSON.stringify(value)) <= 8192)).toBe(true)
    link.peer.handle({ type: 'part', data: '{}', index: 1, end: true })
    await vi.waitFor(() => expect(link.failed).toHaveBeenCalledTimes(1))
    expect(link.delivered).toHaveBeenCalledTimes(2)
  } finally {
    link.close()
  }
})

test('an altered offer cannot reuse a signed handshake', async () => {
  const link = connected('different')
  try {
    await vi.waitFor(() => expect(link.failed).toHaveBeenCalledTimes(2))
    expect(link.ready).not.toHaveBeenCalled()
  } finally {
    link.close()
  }
})

test('a station certificate cannot establish a trusted host', async () => {
  const link = connected('first', 'station')
  try {
    await vi.waitFor(() => expect(link.failed).toHaveBeenCalled())
    expect(link.ready).not.toHaveBeenCalledWith(link.hostIdentity.claims)
  } finally {
    link.close()
  }
})

test('count retries once and isolate card digests and totals by session and course', async () => {
  const counter = scanCounter()
  const first = device('station').claims
  const second = device('station').claims
  const scan = {
    date: first.date!,
    pairingId: 'private',
    sequence: 1,
    qr: 'ABQ1.' + 'A'.repeat(22),
  }
  const packet = scanSchema.parse(await scanMessage(await scanKey(counter.salt(first)), scan))
  expect(Object.keys(packet).sort()).toEqual(['digest', 'sequence', 'type'])
  expect(counter.salt(first)).toBe(counter.salt(second))
  expect(counter.salt(first)).not.toBe(scanCounter().salt(first))
  expect(counter.record(first, packet)).toMatchObject({ unique: 1, repeats: 0 })
  expect(counter.record(first, packet)).toBeUndefined()
  const total = counter.record(second, packet)!
  expect(total).toMatchObject({ unique: 1, repeats: 1 })
  expect(acceptsTotal(first, total)).toBe(true)
  expect(acceptsTotal({ ...first, date: '2026-12-16' }, total)).toBe(false)
  expect(acceptsTotal({ ...first, courseId: crypto.randomUUID() }, total)).toBe(false)
  expect(acceptsTotal(device('student').claims, total)).toBe(false)
  expect(acceptsTotal(device('teacher').claims, total)).toBe(true)
})
