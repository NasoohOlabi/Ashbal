import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest-runner'
import type { Claims, IdentityScope } from '../src/peers/identity'
import { idleView, type PeerView } from '../src/peers/model'
import { metric, metricsHeader } from '../src/peers/metrics'

vi.doMock('../src/peers/identity', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/peers/identity')>()),
  prepareIdentity: vi.fn(),
}))
const { PeerDeniedError, prepareIdentity } = await import('../src/peers/identity')
const { autoConnect } = await import('../src/peers/automatic')

const staff = {
  role: 'teacher',
  userId: 'staff',
  generation: 'grant',
  canWrite: true,
} as const satisfies IdentityScope
const station = {
  role: 'station',
  pairingId: 'linked-station',
  date: '2026-12-15',
} as const satisfies IdentityScope
const [localKey, hostKey, otherKey] = [1, 2, 3].map((seed) =>
  Buffer.alloc(32, seed).toString('base64url'),
)

function claims(key: string, scope: IdentityScope = staff): Claims {
  return {
    v: 1,
    role: scope.role,
    key,
    canWrite: scope.role === 'station' || scope.canWrite,
    expiresAt: Date.now() + 180_000,
    courseId: scope.role === 'station' ? 'course' : null,
    date: scope.role === 'station' ? scope.date : null,
  }
}

function code(type: 'offer' | 'answer', slot: number, version: number) {
  return (
    'ASHBAL-PEERS-1:' +
    JSON.stringify([
      type,
      slot,
      `d4b52a25-1b1a-4525-9d29-${String(version).padStart(12, '0')}`,
      type === 'offer' ? 'actpass' : 'active',
      ['ufrg', 'a'.repeat(22), 'f'.repeat(64), '0', 5000, true, [['A', 1, '192.168.1.2', 1234]]],
    ])
  )
}

function reply(
  host: string | null,
  peers: string[] = [],
  inbox: { from: string; code: string }[] = [],
) {
  return Response.json({ host, peers, inbox })
}

const http = vi.fn<(path: string, init: RequestInit) => Promise<Response>>()
const browser = Object.assign(new EventTarget(), { location: new URL('https://app.test/') })
const navigator = { onLine: true }
const visible = Object.assign(new EventTarget(), { visibilityState: 'visible' })
const advance = (ms = 0) => vi.advanceTimersByTimeAsync(ms)
const instances: ReturnType<typeof autoConnect>[] = []

function create(scope: IdentityScope = staff, beforeStart?: () => Promise<void>) {
  let view = idleView(scope.role)
  const identity = {
    issuer: 'issuer',
    certificate: { certificate: 'test-certificate', signature: 'test-signature' },
    claims: claims(localKey, scope),
    sign: vi.fn(),
  }
  vi.mocked(prepareIdentity).mockResolvedValue(identity)
  function update(patch: Partial<PeerView>) {
    view = { ...view, ...patch }
    automatic.changed()
  }
  const start = vi.fn(async (mode: 'host' | 'join') => {
    if (beforeStart) await beforeStart()
    update({ mode, pairing: mode === 'join' ? { slot: 0 } : undefined })
  })
  const actions = {
    add: vi.fn(() => {
      let slot = 1
      while (view.devices.some((device) => device.slot === slot && device.phase !== 'failed'))
        slot++
      update({
        pairing: { slot },
        devices: [
          ...view.devices.filter((device) => device.slot !== slot),
          { slot, phase: 'pairing' },
        ],
      })
    }),
    receive: vi.fn<(code: string) => void>(),
    remove: vi.fn((slot: number) =>
      update({
        pairing: undefined,
        devices: view.devices.filter((device) => device.slot !== slot),
      }),
    ),
    end: vi.fn(() => update(idleView(scope.role))),
  }
  const denied = vi.fn()
  const automatic = autoConnect({ scope, getView: () => view, start, actions, denied })
  instances.push(automatic)
  return {
    automatic,
    identity,
    start,
    actions,
    denied,
    update,
    getView: () => view,
    verify(slot: number, key: string) {
      if (!automatic.allow(slot, claims(key))) return false
      update({
        pairing: undefined,
        devices: [
          ...view.devices.filter((device) => device.slot !== slot),
          { slot, phase: 'connected' },
        ],
      })
      return true
    },
  }
}

function submissions() {
  return http.mock.calls.flatMap(([, init]) => {
    const body = JSON.parse(String(init.body))
    return body.code ? [body] : []
  })
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.clearAllMocks()
  http.mockReset().mockImplementation(async () => reply(null))
  navigator.onLine = true
  vi.stubGlobal('navigator', navigator)
  vi.stubGlobal('window', browser)
  vi.stubGlobal('document', visible)
  vi.stubGlobal('indexedDB', {})
  vi.stubGlobal('RTCPeerConnection', class {})
  vi.stubGlobal('isSecureContext', true)
  vi.stubGlobal('fetch', http)
})

afterEach(() => {
  for (const instance of instances.splice(0)) instance.close()
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('automatic peer rendezvous', () => {
  it('keeps new counts through a hotspot outage without adding discovery calls', async () => {
    http.mockRejectedValueOnce(new TypeError('no upstream'))
    create(station)
    await advance()
    metric('updates', 5)
    await advance(12_000)
    metric('updates')
    await advance(24_000)
    expect(http).toHaveBeenCalledTimes(4)
    const reports = http.mock.calls.flatMap(([, init]) => {
      const value = new Headers(init.headers).get('x-ashbal-metrics')
      return value ? [JSON.parse(value)] : []
    })
    expect(reports).toEqual([{ discoveryFailed: 1, updates: 6, polls: 2, noHostPolls: 2 }])
  })

  it('separates waiting for discovery and an offer from verified setup without extra requests', async () => {
    const offer = code('offer', 1, 1)
    http
      .mockImplementationOnce(async () => reply(null))
      .mockImplementationOnce(async () => reply(hostKey))
      .mockImplementation(async () => reply(hostKey, [], [{ from: hostKey, code: offer }]))
    const { verify } = create(station)
    await advance(14_000)
    expect(http).toHaveBeenCalledTimes(3)
    expect(verify(1, hostKey)).toBe(true)
    await advance()
    const report = new Headers(http.mock.calls[3][1].headers).get('x-ashbal-metrics')
    expect(JSON.parse(report!)).toMatchObject({
      noHostPolls: 1,
      waitingOfferPolls: 1,
      firstHosts: 1,
      firstHostMs: 12000,
      firstAttempts: 1,
      firstAttemptMs: 13500,
      firstLinks: 1,
      firstLinkMs: 14000,
      setupMs: 500,
    })
  })

  it('backs off repeated failures for one host slot', async () => {
    http.mockImplementation(async () => reply(localKey, [hostKey]))
    const { actions, update } = create()
    await advance()
    for (const [index, delay] of [12000, 24000, 48000].entries()) {
      update({ pairing: undefined, devices: [{ slot: 1, phase: 'failed' }] })
      await advance(delay - 1)
      expect(actions.add).toHaveBeenCalledTimes(index + 1)
      await advance(1)
      expect(actions.add).toHaveBeenCalledTimes(index + 2)
    }
    const reports = http.mock.calls.map(([, init]) =>
      JSON.parse(new Headers(init.headers).get('x-ashbal-metrics') ?? '{}'),
    )
    reports.push(JSON.parse(metricsHeader(200_000)['x-ashbal-metrics'] ?? '{}'))
    expect(reports.reduce((sum, r) => sum + (r.failedBeforeAnswer ?? 0), 0)).toBe(3)
    expect(reports.reduce((sum, r) => sum + (r.firstAttempts ?? 0), 0)).toBe(1)
    expect(reports.some((r) => r.cooldownPolls)).toBe(true)
  })

  it('tries the third device before retrying two slow unreachable peers', async () => {
    const third = Buffer.alloc(32, 4).toString('base64url')
    http.mockImplementation(async () => reply(localKey, [hostKey, otherKey, third]))
    const { automatic, update, verify } = create()
    await advance()
    for (const key of [hostKey, otherKey]) {
      expect(automatic.allow(1, claims(key))).toBe(true)
      await advance(16_000)
      update({ pairing: undefined, devices: [{ slot: 1, phase: 'failed' }] })
      await advance(5)
    }
    expect(automatic.allow(1, claims(hostKey))).toBe(false)
    expect(verify(1, third)).toBe(true)
  })

  it('prepares an active staff device without prompting and does not start a room alone', async () => {
    const prompt = vi.fn()
    vi.stubGlobal('navigator', {
      ...navigator,
      mediaDevices: { getUserMedia: prompt },
      permissions: { query: prompt },
    })
    http.mockImplementationOnce(async () => reply(localKey, [localKey]))
    const { start } = create()
    await advance()
    expect(prepareIdentity).toHaveBeenCalledExactlyOnceWith(staff)
    const [path, init] = http.mock.calls[0]
    expect(path).toBe('https://app.test/api/peers/rendezvous')
    expect(init).toMatchObject({
      method: 'POST',
      credentials: 'same-origin',
      mode: 'cors',
      referrerPolicy: 'no-referrer',
      redirect: 'manual',
    })
    expect(new Headers(init.headers).get('x-user-id')).toBe('staff')
    expect(JSON.parse(String(init.body))).toEqual({ key: localKey })
    expect(start).not.toHaveBeenCalled()
    expect(prompt).not.toHaveBeenCalled()
    await advance(11_999)
    expect(http).toHaveBeenCalledTimes(1)
    await advance(1)
    expect(http).toHaveBeenCalledTimes(2)
  })

  it('leaves students and unsupported browsers out of discovery', async () => {
    create({ ...staff, role: 'student', canWrite: false })
    vi.stubGlobal('isSecureContext', false)
    create()
    await advance(60_000)
    expect(prepareIdentity).not.toHaveBeenCalled()
    expect(http).not.toHaveBeenCalled()
  })

  it('waits for the elected host’s offer on a linked station and binds the discovered slot', async () => {
    const offer = code('offer', 4, 1)
    const answer = code('answer', 4, 1)
    http
      .mockImplementationOnce(async () => reply(hostKey))
      .mockImplementationOnce(async () =>
        reply(
          hostKey,
          [],
          [
            { from: otherKey, code: offer },
            { from: hostKey, code: answer },
          ],
        ),
      )
      .mockImplementation(async () => reply(hostKey, [], [{ from: hostKey, code: offer }]))
    const { actions, automatic, identity, start, update, verify } = create(station)
    await advance(1500)
    expect(start).not.toHaveBeenCalled()
    const [path, init] = http.mock.calls[0]
    expect(path).toBe('https://app.test/attendance-station/peers/rendezvous')
    expect(init).toMatchObject({ mode: 'cors', redirect: 'manual', referrerPolicy: 'no-referrer' })
    expect(new Headers(init.headers).has('x-user-id')).toBe(false)
    expect(JSON.parse(String(init.body))).toEqual({
      key: localKey,
      pairingId: station.pairingId,
      date: station.date,
    })

    await advance(1500)
    expect(start).toHaveBeenCalledExactlyOnceWith('join', identity)
    expect(actions.receive).toHaveBeenCalledExactlyOnceWith(offer)
    expect(actions.add).not.toHaveBeenCalled()
    expect(automatic.allow(0, claims(hostKey))).toBe(false)
    expect(verify(4, otherKey)).toBe(false)
    update({ pairing: { slot: 4, code: answer } })
    await advance()
    expect(submissions()).toEqual([
      {
        key: localKey,
        pairingId: station.pairingId,
        date: station.date,
        to: hostKey,
        code: answer,
      },
    ])
    expect(verify(4, hostKey)).toBe(true)
    automatic.close()
    expect(automatic.allow(4, claims(otherKey))).toBe(false)
    expect(actions.end).not.toHaveBeenCalled()
  })

  it('replaces an unverified join with the newest offer from the elected host only', async () => {
    const first = code('offer', 1, 1)
    const second = code('offer', 2, 2)
    const latest = code('offer', 3, 3)
    let inbox = [{ from: hostKey, code: first }]
    http.mockImplementation(async () => reply(hostKey, [], inbox))
    const { actions, update, verify } = create(station)
    await advance()
    update({ pairing: { slot: 1, code: code('answer', 1, 1) } })
    inbox = [
      { from: hostKey, code: first },
      { from: otherKey, code: latest },
    ]
    await advance(1500)
    expect(actions.end).not.toHaveBeenCalled()
    inbox = [
      { from: hostKey, code: second },
      { from: hostKey, code: latest },
    ]
    await advance(1500)
    expect(actions.receive.mock.calls).toEqual([[first], [latest]])
    expect(actions.end).toHaveBeenCalledTimes(1)
    expect(verify(3, otherKey)).toBe(false)
    inbox = [{ from: hostKey, code: second }]
    await advance(1500)
    expect(verify(3, hostKey)).toBe(true)
    inbox = [{ from: hostKey, code: code('offer', 4, 4) }]
    await advance(21_000)
    expect(actions.receive).toHaveBeenCalledTimes(2)
    expect(actions.end).toHaveBeenCalledTimes(1)
    const report = http.mock.calls
      .map(([, init]) => new Headers(init.headers).get('x-ashbal-metrics'))
      .find(Boolean)
    expect(JSON.parse(report!)).toMatchObject({
      failedAfterAnswer: 1,
      failedSetupMs: 3000,
      firstAttempts: 1,
      firstLinks: 1,
    })
  })

  it('serializes host slots and accepts only answers from the invited key and matching nonce', async () => {
    const [offer, answer, stale] = [code('offer', 1, 1), code('answer', 1, 1), code('answer', 1, 2)]
    http
      .mockImplementationOnce(async () => reply(localKey, [hostKey, otherKey]))
      .mockImplementationOnce(async () =>
        reply(
          localKey,
          [hostKey, otherKey],
          [
            { from: otherKey, code: answer },
            { from: hostKey, code: stale },
          ],
        ),
      )
      .mockImplementation(async () =>
        reply(localKey, [hostKey, otherKey], [{ from: hostKey, code: answer }]),
      )
    const { actions, automatic, getView, identity, start, update, verify } = create()
    await advance()
    expect(start).toHaveBeenCalledExactlyOnceWith('host', identity)
    expect(actions.add).toHaveBeenCalledTimes(1)
    update({ pairing: { slot: 1, code: offer } })
    await advance()
    expect(submissions()).toEqual([{ key: localKey, to: hostKey, code: offer }])
    expect(actions.receive).not.toHaveBeenCalled()
    await advance(1500)
    expect(actions.receive).toHaveBeenCalledExactlyOnceWith(answer)
    expect(verify(1, otherKey)).toBe(false)
    expect(verify(1, hostKey)).toBe(true)
    await advance()
    expect(actions.add).toHaveBeenCalledTimes(2)
    expect(verify(2, hostKey)).toBe(false)
    const report = new Headers(http.mock.calls[3][1].headers).get('x-ashbal-metrics')
    expect(JSON.parse(report!)).toMatchObject({
      answersReceived: 1,
      answerWaitMs: 1500,
      busyPolls: 2,
    })

    automatic.close()
    expect(actions.remove).not.toHaveBeenCalled()
    expect(actions.end).not.toHaveBeenCalled()
    expect(getView().devices[0]).toEqual({ slot: 1, phase: 'connected' })
    expect(automatic.allow(1, claims(otherKey))).toBe(false)
    expect(automatic.allow(2, claims(hostKey))).toBe(false)
    const requests = http.mock.calls.length
    await advance(40_000)
    expect(http).toHaveBeenCalledTimes(requests)
  })

  it('retries a failed slot and a failed send while keeping verified peers during HTTP and offline loss', async () => {
    http.mockImplementation(async () => reply(localKey, [hostKey, otherKey]))
    const { actions, getView, update, verify } = create()
    await advance()
    expect(verify(1, hostKey)).toBe(true)
    await advance()
    const offer = code('offer', 2, 2)
    http.mockRejectedValueOnce(new TypeError('Network unavailable'))
    update({ pairing: { slot: 2, code: offer } })
    await advance()
    await advance(1500)
    expect(submissions()).toEqual([
      { key: localKey, to: otherKey, code: offer },
      { key: localKey, to: otherKey, code: offer },
    ])
    update({
      pairing: undefined,
      devices: [
        { slot: 1, phase: 'connected' },
        { slot: 2, phase: 'failed' },
      ],
    })
    await advance()
    expect(actions.add).toHaveBeenCalledTimes(2)
    navigator.onLine = false
    browser.dispatchEvent(new Event('offline'))
    const requests = http.mock.calls.length
    await advance(25_000)
    expect(http).toHaveBeenCalledTimes(requests)
    expect(getView().devices[0]).toEqual({ slot: 1, phase: 'connected' })
    expect(actions.end).not.toHaveBeenCalled()
    expect(actions.remove).not.toHaveBeenCalled()

    navigator.onLine = true
    browser.dispatchEvent(new Event('online'))
    await advance()
    expect(actions.add).toHaveBeenCalledTimes(3)
    expect(getView().pairing?.slot).toBe(2)
  })

  it.each([401, 403, 404, 410])('stops and reports rendezvous denial %i', async (status) => {
    http.mockResolvedValue(new Response(null, { status }))
    const { denied, start } = create()
    await advance(30_000)
    expect(denied).toHaveBeenCalledTimes(1)
    expect(start).not.toHaveBeenCalled()
    expect(http).toHaveBeenCalledTimes(1)
  })

  it('reports identity denial and ignores unavailable or invalid rendezvous capability', async () => {
    const { automatic, denied, start } = create()
    vi.mocked(prepareIdentity).mockRejectedValueOnce(new PeerDeniedError())
    await advance()
    expect(denied).toHaveBeenCalledTimes(1)
    expect(http).not.toHaveBeenCalled()
    automatic.close()

    http
      .mockResolvedValueOnce(new Response(null, { status: 503 }))
      .mockResolvedValueOnce(reply(localKey, ['x'.repeat(43)]))
    const other = create()
    await advance(24_000)
    expect(start).not.toHaveBeenCalled()
    expect(other.start).not.toHaveBeenCalled()
    expect(other.denied).not.toHaveBeenCalled()
  })

  it('cancels a pending automatic start during shutdown and ignores its continuation', async () => {
    let finish!: () => void
    const pending = new Promise<void>((resolve) => {
      finish = resolve
    })
    http.mockImplementation(async () => reply(localKey, [hostKey]))
    const next = create(staff, () => pending)
    await advance()
    expect(next.start).toHaveBeenCalledTimes(1)
    next.automatic.close()
    next.automatic.close()
    expect(next.actions.end).not.toHaveBeenCalled()
    finish()
    await advance()
    expect(next.actions.add).not.toHaveBeenCalled()
  })

  it('stops at certificate expiry without touching the room or relaxing an automatic slot', async () => {
    http.mockImplementation(async () => reply(localKey, [hostKey]))
    const { actions, automatic, identity } = create()
    identity.claims.expiresAt = Date.now() + 1000
    await advance()
    expect(actions.add).toHaveBeenCalledTimes(1)
    await advance(1000)
    const requests = http.mock.calls.length
    browser.dispatchEvent(new Event('online'))
    await advance(65_000)
    expect(http).toHaveBeenCalledTimes(requests)
    expect(actions.end).not.toHaveBeenCalled()
    expect(actions.remove).not.toHaveBeenCalled()
    expect(automatic.allow(1, claims(otherKey))).toBe(false)
  })

  it('times out a fetch and closes without changing the room', async () => {
    let received: AbortSignal | undefined
    http.mockImplementation(
      (_path, request) =>
        new Promise((_resolve, reject) => {
          received = request.signal ?? undefined
          received?.addEventListener('abort', () => reject(received?.reason), { once: true })
        }),
    )
    const { actions, automatic } = create()
    await advance()
    expect(received?.aborted).toBe(false)
    await advance(8000)
    expect(received?.aborted).toBe(true)
    await advance(12_000)
    expect(http).toHaveBeenCalledTimes(2)
    automatic.close()
    expect(received?.aborted).toBe(true)
    expect(actions.end).not.toHaveBeenCalled()
    expect(actions.remove).not.toHaveBeenCalled()
  })

  it('holds a scoped Web Lock so two tabs cannot discover at the same time', async () => {
    vi.spyOn(crypto.subtle, 'digest').mockResolvedValue(new ArrayBuffer(32))
    let tail: Promise<unknown> = Promise.resolve()
    const request = vi.fn(
      (_name: string, _options: LockOptions, callback: LockGrantedCallback<unknown>) => {
        tail = tail.then(() => callback({ name: 'device', mode: 'exclusive' }))
        return tail
      },
    )
    vi.stubGlobal('navigator', { ...navigator, locks: { request } })
    const first = create()
    create()
    await advance(1)
    expect(request).toHaveBeenCalledTimes(2)
    expect(request.mock.calls[0][0]).toBe(request.mock.calls[1][0])
    expect(prepareIdentity).toHaveBeenCalledTimes(1)
    first.automatic.close()
    await advance(1)
    expect(prepareIdentity).toHaveBeenCalledTimes(2)
  })
})
