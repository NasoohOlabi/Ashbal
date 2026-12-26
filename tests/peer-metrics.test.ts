import { afterEach, expect, test, vi } from 'vitest-runner'
import { counters, metric, metricsHeader, resetMetrics } from '../src/peers/metrics'
import { summarize } from '../scripts/peer-metrics'

afterEach(() => {
  vi.restoreAllMocks()
  resetMetrics()
})

test('only sends bounded integer counters, at most once per 30 seconds', () => {
  metric('attempts')
  expect(metricsHeader(100)).toEqual({})
  metric('verified')
  metric('setupMs', 125.8)
  metric('rxBytes', NaN)
  metric('txBytes', -42)
  Reflect.apply(metric, undefined, ['unexpected', 100])
  expect(JSON.parse(metricsHeader(500)['x-ashbal-metrics'])).toEqual({
    attempts: 1,
    verified: 1,
    setupMs: 126,
  })
  for (const key of counters) metric(key, 2 ** 36)
  expect(metricsHeader(30_499)).toEqual({})
  const raw = metricsHeader(30_500)['x-ashbal-metrics']
  expect(raw.length).toBeLessThanOrEqual(1024)
  expect(metricsHeader(60_499)).toEqual({})
  const rest = metricsHeader(60_500)['x-ashbal-metrics']
  expect(rest.length).toBeLessThanOrEqual(1024)
  const entries = [...Object.entries(JSON.parse(raw)), ...Object.entries(JSON.parse(rest))]
  expect(entries).toEqual(counters.map((key) => [key, 0xffffffff]))
  expect(metricsHeader(90_500)).toEqual({})
})

test('serialization failure cannot interrupt discovery or replay the batch', () => {
  metric('iceFailed')
  vi.spyOn(JSON, 'stringify').mockImplementationOnce(() => {
    throw new Error('test')
  })
  const result = metricsHeader(0)
  expect(result).toEqual({})
  expect(metricsHeader(30_000)).toEqual({})
})

test('the operational summary separates endpoints, ignores private fields and omits unavailable estimates', async () => {
  const event = 'peer_metrics_v1'
  const staff = { event, role: 'staff', networkGroup: true, coordinator: true }
  const lines = [
    'invalid',
    JSON.stringify({ ...staff, verified: '3' }),
    JSON.stringify({ ...staff, event: 'other', txBytes: 55 }),
    JSON.stringify({
      ...staff,
      baselineBytes: 1000,
      deltaBytes: 50,
      setupMs: 45,
      verified: 1,
      host: 'private',
    }),
    JSON.stringify({
      message: JSON.stringify({
        ...staff,
        baselineBytes: 1000,
        deltaBytes: 70,
        setupMs: 55,
        verified: 1,
      }),
    }),
    JSON.stringify({
      event,
      role: 'station',
      networkGroup: false,
      coordinator: false,
      cloudWrites: 2,
      cloudMs: 610,
      iceFailed: 1,
      hostFiltered: 1,
      iceNoPair: 2,
      iceNoReply: 3,
    }),
  ]
  const result = await summarize(lines)
  expect(result).toMatchObject([
    {
      role: 'staff',
      reports: 2,
      networkReports: 2,
      coordinatorReports: 2,
      sameAccountOnlyReports: 0,
      meanSetupMs: 50,
      estimatedNotebookBytesAvoided: 1880,
    },
    {
      role: 'station',
      reports: 1,
      networkReports: 0,
      coordinatorReports: 0,
      sameAccountOnlyReports: 1,
      meanCloudReceiptMs: 305,
      totals: { iceFailed: 1, hostFiltered: 1, iceNoPair: 2, iceNoReply: 3 },
    },
  ])
  expect(result[1].estimatedNotebookBytesAvoided).toBeUndefined()
  expect(JSON.stringify(result)).not.toContain('private')
})
