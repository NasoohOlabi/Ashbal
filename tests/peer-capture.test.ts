import { afterAll, expect, test, vi } from 'vitest-runner'
import { notifyStationCapture, subscribeStationCaptures } from '../src/peers/capture'
import type { Claims } from '../src/peers/identity'
import { scanSchema } from '../src/peers/scans'
import { metricsHeader, resetMetrics } from '../src/peers/metrics'

vi.stubGlobal(
  'window',
  Object.assign(new EventTarget(), { location: { origin: 'http://localhost' }, setInterval }),
)
vi.stubGlobal('document', new EventTarget())
vi.doMock('../src/qrStationQueue', () => ({ readPendingStationScans: vi.fn() }))
vi.doMock('../src/peers/automatic', () => ({ autoConnect: vi.fn() }))
vi.doMock('../src/peers/room', () => ({ createRoom: vi.fn() }))
vi.doMock(import('../src/peers/identity'), async (original) => ({
  ...(await original()),
  prepareIdentity: vi.fn(),
}))

const { readPendingStationScans } = await import('../src/qrStationQueue')
const { prepareIdentity } = await import('../src/peers/identity')
const { autoConnect } = await import('../src/peers/automatic')
const { createNetwork } = await import('../src/peers/network')
const { createRoom } = await import('../src/peers/room')

const station = { role: 'station', pairingId: 'station', date: '2026-12-15' } as const
const scans = [1, 2, 3, 4].map((sequence) => ({
  ...station,
  sequence,
  qr: `ABQ1.${String(sequence).repeat(21)}A`,
}))

afterAll(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

test('capture notices run synchronously only for the matching live station and isolate failures', () => {
  const operation = new AbortController()
  const { signal } = operation
  const receive = vi.fn()
  const other = vi.fn()
  const priorDay = vi.fn()
  subscribeStationCaptures(
    station,
    () => {
      throw new Error('Peer unavailable')
    },
    signal,
  )
  subscribeStationCaptures(station, receive, signal)
  subscribeStationCaptures({ ...station, pairingId: 'other' }, other, signal)
  subscribeStationCaptures({ ...station, date: '2026-12-14' }, priorDay, signal)

  expect(() => notifyStationCapture(station, scans)).not.toThrow()
  expect(receive).toHaveBeenCalledExactlyOnceWith(scans)
  expect(other).not.toHaveBeenCalled()
  expect(priorDay).not.toHaveBeenCalled()

  operation.abort()
  notifyStationCapture(station, scans)
  expect(receive).toHaveBeenCalledTimes(1)
})

test('station replays the durable queue on salt and starts new digests without React replay', async () => {
  const send = vi.fn()
  vi.mocked(createRoom).mockReturnValue({
    send,
    add: vi.fn(),
    receive: vi.fn(),
    remove: vi.fn(),
    close: vi.fn(),
    peers: vi.fn(),
  })
  const host: Claims = {
    v: 1,
    key: 'host',
    role: 'teacher',
    expiresAt: Date.now() + 60_000,
    canWrite: false,
    courseId: null,
    date: null,
  }
  const courseId = crypto.randomUUID()
  vi.mocked(prepareIdentity).mockResolvedValue({
    claims: { ...host, key: 'station', role: 'station', date: station.date, courseId },
    issuer: 'issuer',
    certificate: { certificate: 'certificate', signature: 'signature' },
    sign: vi.fn(),
  })
  const sign = vi.spyOn(crypto.subtle, 'sign')
  const network = createNetwork(station, vi.fn())
  resetMetrics()
  try {
    network.discover()
    const identity = await prepareIdentity(station)
    await vi.mocked(autoConnect).mock.lastCall![0].start('join', identity)
    await vi.waitFor(() => expect(createRoom).toHaveBeenCalled())
    notifyStationCapture(station, scans.slice(0, 2))
    expect(sign).not.toHaveBeenCalled()

    // The first scan drained while the channel was negotiating. Replay the pending second scan.
    vi.mocked(readPendingStationScans).mockResolvedValue(scans.slice(1, 2))
    await vi.mocked(createRoom).mock.lastCall![0].receive(7, host, {
      type: 'salt',
      salt: 'A'.repeat(43),
    })
    expect(readPendingStationScans).toHaveBeenCalledWith(station)
    expect(sign).toHaveBeenCalledTimes(1)

    const pending = scans.slice(1)
    notifyStationCapture(station, pending.slice(0, 2))
    expect(sign).toHaveBeenCalledTimes(2)
    notifyStationCapture(station, pending)
    expect(sign).toHaveBeenCalledTimes(3)

    await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(3))
    await vi.mocked(createRoom).mock.lastCall![0].receive(7, host, {
      type: 'total',
      courseId,
      date: station.date,
      unique: 3,
      repeats: 0,
    })
    expect(JSON.parse(metricsHeader(30_000)['x-ashbal-metrics'] ?? '{}')).toMatchObject({
      capturesWaiting: 1,
      capturesReady: 2,
      totalsAccepted: 1,
      updates: 1,
    })
    expect(
      send.mock.calls.map(([slot, packet]) => [slot, scanSchema.parse(packet).sequence]),
    ).toEqual([
      [7, 2],
      [7, 3],
      [7, 4],
    ])
  } finally {
    network.close()
  }

  notifyStationCapture(station, [{ ...scans[0], sequence: 5 }])
  expect(sign).toHaveBeenCalledTimes(3)
})
