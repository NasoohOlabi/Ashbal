import { afterEach, beforeEach, expect, test, vi } from 'vitest-runner'
import { makeEvent } from '../shared/ledger'
import { grantStorageKey } from '../src/offlineAccess'
import { metricsHeader, resetMetrics } from '../src/peers/metrics'
import {
  offlineAttendanceRecordSchema,
  offlineAttendanceSyncSchema,
} from '../shared/offlineAttendance'
import type { AttendanceOutcome, PendingAttendance } from '../src/offlineAttendanceStore'

vi.doMock('../src/neon', () => ({
  request: vi.fn(),
  NeonRequestError: class extends Error {
    constructor(public status: number) {
      super('Request failed')
    }
  },
}))

vi.doMock('../src/offlineAttendanceStore', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/offlineAttendanceStore')>()),
  listPendingAttendance: vi.fn(),
  listPendingStudent: vi.fn(),
  recordStudentOutcome: vi.fn(),
  recordAttendanceOutcomes: vi.fn(),
  snapshotKey: vi.fn(),
}))

const { NeonRequestError, request } = await import('../src/neon')
const {
  listPendingAttendance,
  listPendingStudent,
  recordStudentOutcome,
  recordAttendanceOutcomes,
  snapshotKey,
} = await import('../src/offlineAttendanceStore')
const { syncOfflineAttendance, syncOfflineStudent } = await import('../src/offlineAttendanceSync')

const userId = 'synthetic-teacher'
const cacheKey = 'synthetic-grant'
const account = {
  id: crypto.randomUUID(),
  name: 'Teacher',
  role: 'teacher',
  canRead: true,
  canWrite: true,
  expiresAt: null,
}
const saved = ({ event }: { event: PendingAttendance['event'] }): AttendanceOutcome => ({
  id: event.id,
  kind: 'saved',
  current: { eventId: event.id, status: event.payload.status },
})

function mark(previous?: PendingAttendance): PendingAttendance {
  const event = makeEvent('Synthetic Teacher', {
    kind: 'attendance',
    date: '2026-12-12',
    studentId: previous?.event.payload.studentId ?? crypto.randomUUID(),
    enrollmentId: previous?.event.payload.enrollmentId ?? crypto.randomUUID(),
    status: previous ? 'absent' : 'present',
  })
  return {
    ...offlineAttendanceRecordSchema.parse({
      event,
      editTime: event.editTime,
      expectedEventId: previous?.event.id ?? null,
    }),
    outcome: null,
  }
}

function postedBatches() {
  return vi.mocked(request).mock.calls.map(([, , body]) => offlineAttendanceSyncSchema.parse(body))
}

beforeEach(() => {
  resetMetrics()
  vi.resetAllMocks()
  vi.stubGlobal('navigator', {
    locks: { request: async (_name: string, run: () => Promise<unknown>) => run() },
  })
  const grant = JSON.stringify({ userId, generation: crypto.randomUUID(), account })
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => (key === grantStorageKey ? grant : null),
  })
  vi.mocked(snapshotKey).mockReturnValue(cacheKey)
  vi.mocked(request).mockImplementation(async (_path, _userId, body) => ({
    outcomes: offlineAttendanceSyncSchema.parse(body).records.map(saved),
  }))
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

test('batches independent marks and preserves predecessor versions for subsequent marks', async () => {
  const first = { ...mark(), expectedRevision: 'unknown' as const }
  const next = mark(first)
  const independent = mark()
  const independentNext = mark(independent)
  const cleared = mark()
  cleared.event.payload.status = null
  const clearedNext = mark(cleared)
  const confirmed = { eventId: crypto.randomUUID(), status: 'present' as const }
  const accepted: AttendanceOutcome[] = [
    { id: first.event.id, kind: 'unchanged', current: confirmed },
    saved(independent),
    { id: cleared.event.id, kind: 'unchanged', current: null },
  ]
  vi.mocked(listPendingAttendance).mockResolvedValue([
    first,
    next,
    independent,
    independentNext,
    cleared,
    clearedNext,
  ])
  vi.mocked(request).mockResolvedValueOnce({ outcomes: accepted })

  const outcomes = await syncOfflineAttendance(userId)

  const batches = postedBatches()
  expect(JSON.parse(metricsHeader(30_000)['x-ashbal-metrics']).cloudWrites).toBe(2)
  expect(batches.map(({ records }) => records.map(({ event }) => event.id))).toEqual([
    [first.event.id, independent.event.id, cleared.event.id],
    [next.event.id, independentNext.event.id, clearedNext.event.id],
  ])
  expect(batches[0].records[0].expectedRevision).toBe('unknown')
  expect(batches[1].records.map(({ expectedEventId }) => expectedEventId)).toEqual([
    confirmed.eventId,
    independent.event.id,
    null,
  ])
  expect(outcomes).toEqual([...accepted, saved(next), saved(independentNext), saved(clearedNext)])
  expect(vi.mocked(recordAttendanceOutcomes).mock.calls).toEqual([
    [userId, accepted, cacheKey],
    [userId, outcomes.slice(3), cacheKey],
  ])
})

test.each([false, true])(
  'stops conflicted chains and retries forbidden heads only on request (%s)',
  async (retryForbidden) => {
    const conflicted = mark()
    conflicted.outcome = { id: conflicted.event.id, kind: 'conflict', current: null }
    const forbidden = mark()
    forbidden.outcome = { id: forbidden.event.id, kind: 'forbidden', current: null }
    const forbiddenNext = mark(forbidden)
    const conflicting = mark()
    const independent = mark()
    const independentNext = mark(independent)
    vi.mocked(listPendingAttendance).mockResolvedValue([
      conflicted,
      mark(conflicted),
      forbidden,
      forbiddenNext,
      conflicting,
      mark(conflicting),
      independent,
      independentNext,
    ])
    const conflict = { id: conflicting.event.id, kind: 'conflict', current: null }
    vi.mocked(request).mockResolvedValueOnce({
      outcomes: [...(retryForbidden ? [saved(forbidden)] : []), conflict, saved(independent)],
    })

    await syncOfflineAttendance(userId, retryForbidden)

    expect(postedBatches().map(({ records }) => records.map(({ event }) => event.id))).toEqual([
      [...(retryForbidden ? [forbidden.event.id] : []), conflicting.event.id, independent.event.id],
      [...(retryForbidden ? [forbiddenNext.event.id] : []), independentNext.event.id],
    ])
    expect(recordAttendanceOutcomes).toHaveBeenCalledWith(
      userId,
      expect.arrayContaining([conflict]),
      cacheKey,
    )
  },
)

test('limits each request to 500 records', async () => {
  const queue = Array.from({ length: 501 }, () => mark())
  vi.mocked(listPendingAttendance).mockResolvedValue(queue)

  const outcomes = await syncOfflineAttendance(userId)

  const batches = postedBatches()
  expect(batches.map(({ records }) => records.length)).toEqual([500, 1])
  expect(batches.flatMap(({ records }) => records.map(({ event }) => event.id))).toEqual(
    queue.map(({ event }) => event.id),
  )
  expect(outcomes).toEqual(queue.map(saved))
})

test('bounds serialized batches by the UTF-8 byte limit', async () => {
  const first = mark()
  const second = mark()
  first.event.receivedAt = second.event.receivedAt = 'ض'.repeat(512 * 1024)
  vi.mocked(listPendingAttendance).mockResolvedValue([first, second])

  await syncOfflineAttendance(userId)

  const batches = postedBatches()
  expect(batches.map(({ records }) => records.map(({ event }) => event.id))).toEqual([
    [first.event.id],
    [second.event.id],
  ])
  for (const body of batches)
    expect(Buffer.byteLength(JSON.stringify(body))).toBeLessThanOrEqual(2 * 1024 * 1024)
})

test('keeps an oversized record queued without sending an invalid request', async () => {
  const oversized = mark()
  oversized.event.receivedAt = 'ض'.repeat(1024 * 1024)
  vi.mocked(listPendingAttendance).mockResolvedValue([oversized])

  await expect(syncOfflineAttendance(userId)).rejects.toThrow('exceeds the sync size limit')

  expect(request).not.toHaveBeenCalled()
  expect(recordAttendanceOutcomes).not.toHaveBeenCalled()
})

test('a legacy clockless record exactly at the HTTP byte limit retains its wire identity', async () => {
  const item = mark()
  item.event.editTime = undefined
  item.editTime = undefined
  const record = { event: item.event, expectedEventId: null }
  const empty = JSON.stringify({ accountId: userId, records: [record] })
  item.event.receivedAt = 'x'.repeat(2 * 1024 * 1024 - Buffer.byteLength(empty))
  vi.mocked(listPendingAttendance).mockResolvedValue([item])
  await syncOfflineAttendance(userId)
  expect(postedBatches()).toEqual([{ accountId: userId, records: [record] }])
  expect(Buffer.byteLength(JSON.stringify(postedBatches()[0]))).toBe(2 * 1024 * 1024)
})

test('an ID collision blocks only its own chain and keeps the original outcome for review', async () => {
  const first = mark()
  const independent = mark()
  const collision: AttendanceOutcome = { id: first.event.id, kind: 'id_conflict', current: null }
  const receipts = [collision, saved(independent)]
  vi.mocked(listPendingAttendance).mockResolvedValue([first, mark(first), independent])
  vi.mocked(request).mockResolvedValueOnce({ outcomes: receipts })
  expect(await syncOfflineAttendance(userId, true)).toEqual(receipts)
  expect(request).toHaveBeenCalledTimes(1)
  expect(recordAttendanceOutcomes).toHaveBeenCalledWith(userId, receipts, cacheKey)
})

test('an unchanged receipt cannot point to an uncommitted successor', async () => {
  const first = mark()
  const next = mark(first)
  vi.mocked(listPendingAttendance).mockResolvedValue([first, next])
  vi.mocked(request).mockResolvedValueOnce({
    outcomes: [
      {
        id: first.event.id,
        kind: 'unchanged',
        current: { eventId: next.event.id, status: 'absent' },
      },
    ],
  })
  await expect(syncOfflineAttendance(userId)).rejects.toThrow('pending operation')
  expect(recordAttendanceOutcomes).not.toHaveBeenCalled()
  expect(request).toHaveBeenCalledTimes(1)
})

test.each([
  ['missing', (first: AttendanceOutcome) => [first]],
  [
    'extra',
    (first: AttendanceOutcome, second: AttendanceOutcome) => [first, second, saved(mark())],
  ],
  ['duplicate', (first: AttendanceOutcome) => [first, first]],
  ['reordered', (first: AttendanceOutcome, second: AttendanceOutcome) => [second, first]],
  ['foreign', (first: AttendanceOutcome) => [first, saved(mark())]],
])('rejects a response with %s outcomes before recording any', async (_label, arrange) => {
  const first = mark()
  const second = mark()
  vi.mocked(listPendingAttendance).mockResolvedValue([first, second])
  vi.mocked(request).mockResolvedValueOnce({ outcomes: arrange(saved(first), saved(second)) })

  await expect(syncOfflineAttendance(userId)).rejects.toThrow('did not match the queued records')
  expect(metricsHeader(30_000)).toEqual({})

  expect(recordAttendanceOutcomes).not.toHaveBeenCalled()
})

test('retries the same batch after a lost reply and a server error', async () => {
  vi.useFakeTimers()
  const queue = [mark(), mark()]
  vi.mocked(listPendingAttendance).mockResolvedValue(queue)
  vi.mocked(request)
    .mockRejectedValueOnce(new TypeError('Connection lost'))
    .mockRejectedValueOnce(new NeonRequestError(503))

  const sync = syncOfflineAttendance(userId)
  await vi.runAllTimersAsync()

  expect(await sync).toEqual(queue.map(saved))
  const [first, second, third] = vi.mocked(request).mock.calls
  expect(request).toHaveBeenCalledTimes(3)
  expect(first).toEqual(['/api/attendance/sync', userId, postedBatches()[0], false])
  expect(second[2]).toBe(first[2])
  expect(third[2]).toBe(first[2])
  expect(recordAttendanceOutcomes).toHaveBeenCalledTimes(1)
})

test('stops retrying a batch when its grant expires during backoff', async () => {
  vi.useFakeTimers()
  vi.mocked(listPendingAttendance).mockResolvedValue([mark(), mark()])
  vi.mocked(request).mockRejectedValueOnce(new TypeError('Connection lost'))

  const sync = syncOfflineAttendance(userId)
  await vi.advanceTimersByTimeAsync(1)
  expect(request).toHaveBeenCalledTimes(1)
  vi.mocked(snapshotKey).mockReturnValue('expired-grant')
  await vi.runAllTimersAsync()

  expect(await sync).toEqual([])
  expect(request).toHaveBeenCalledTimes(1)
  expect(recordAttendanceOutcomes).not.toHaveBeenCalled()
})

for (const endpoint of ['attendance', 'student'] as const) {
  test.each(['cleared', 'expired', 'reassigned', 'renewed'] as const)(
    `a legacy-only ${endpoint} lease that is %s during backoff cannot resend a write`,
    async (change) => {
      vi.useFakeTimers()
      vi.mocked(snapshotKey).mockReturnValue(userId)
      const lease = {
        userId,
        actor: account.name,
        teacher: { ...account },
        expires: Date.now() + (change === 'expired' ? 300 : 3000),
      }
      let active = true
      vi.stubGlobal('localStorage', {
        getItem: (key: string) =>
          key === 'halaqa-offline-access' && active ? JSON.stringify(lease) : null,
      })
      const operation = {
        kind: 'contact' as const,
        id: crypto.randomUUID(),
        studentId: crypto.randomUUID(),
        clientTime: new Date().toISOString(),
        expectedWhatsapp: null,
        whatsapp: '+12345678901',
      }
      vi.mocked(listPendingStudent).mockResolvedValue([{ operation, outcome: null }])
      vi.mocked(listPendingAttendance).mockResolvedValue([mark()])
      vi.mocked(request).mockRejectedValueOnce(new TypeError('Connection lost'))
      const sync =
        endpoint === 'student' ? syncOfflineStudent(userId) : syncOfflineAttendance(userId)
      await vi.advanceTimersByTimeAsync(1)
      expect(request).toHaveBeenCalledTimes(1)
      if (change === 'renewed') lease.expires += 5000
      if (change === 'cleared') active = false
      if (change === 'reassigned') lease.teacher.id = crypto.randomUUID()
      await vi.runAllTimersAsync()
      expect(await sync).toEqual([])
      expect(request).toHaveBeenCalledTimes(1)
      expect(recordAttendanceOutcomes).not.toHaveBeenCalled()
      expect(recordStudentOutcome).not.toHaveBeenCalled()
    },
  )
}

test('leaves a received batch queued if the grant changed before it completed', async () => {
  const first = mark()
  const independent = mark()
  vi.mocked(listPendingAttendance).mockResolvedValue([first, mark(first), independent])
  vi.mocked(request).mockImplementationOnce(async () => {
    vi.mocked(snapshotKey).mockReturnValue('new-grant')
    return { outcomes: [saved(first), saved(independent)] }
  })

  expect(await syncOfflineAttendance(userId)).toEqual([])

  expect(request).toHaveBeenCalledTimes(1)
  expect(recordAttendanceOutcomes).not.toHaveBeenCalled()
})

test('student delivery stops after a grant changes during an uncertain response', async () => {
  const operation = {
    kind: 'contact' as const,
    id: crypto.randomUUID(),
    studentId: crypto.randomUUID(),
    clientTime: new Date().toISOString(),
    expectedWhatsapp: null,
    whatsapp: '+12345678901',
  }
  vi.mocked(listPendingStudent).mockResolvedValue([{ operation, outcome: null }])
  vi.mocked(request).mockImplementationOnce(async () => {
    vi.mocked(snapshotKey).mockReturnValue('different-grant')
    throw new Error('Connection lost after delivery')
  })
  await expect(syncOfflineStudent(userId, false, cacheKey)).resolves.toEqual([])
  expect(request).toHaveBeenCalledTimes(1)
  expect(recordStudentOutcome).not.toHaveBeenCalled()
})

test('student delivery does not commit an acknowledgement after a grant changes', async () => {
  const operation = {
    kind: 'contact' as const,
    id: crypto.randomUUID(),
    studentId: crypto.randomUUID(),
    clientTime: new Date().toISOString(),
    expectedWhatsapp: null,
    whatsapp: '+12345678901',
  }
  vi.mocked(listPendingStudent).mockResolvedValue([{ operation, outcome: null }])
  vi.mocked(request).mockImplementationOnce(async () => {
    vi.mocked(snapshotKey).mockReturnValue('different-grant')
    return { id: operation.id, kind: 'saved', currentWhatsapp: operation.whatsapp }
  })
  await expect(syncOfflineStudent(userId, false, cacheKey)).resolves.toEqual([])
  expect(recordStudentOutcome).not.toHaveBeenCalled()
})
