import { afterEach, beforeEach, expect, test, vi } from 'vitest-runner'
import type { PointWrite } from '../src/pointsQueue'

vi.doMock('../src/accountRequest', () => ({ accountFetch: vi.fn() }))
let generation = 'initial'
vi.doMock('../src/offlineAccess', () => ({ localGrant: () => ({ generation }) }))
vi.doMock('../src/pointsCache', () => ({ readPointsCache: vi.fn(), writePointsCache: vi.fn() }))

const { accountFetch } = await import('../src/accountRequest')
const { readPointsCache, writePointsCache } = await import('../src/pointsCache')
const { enqueuePointWrite, readPointsQueue, replayPointWrites, sendOrQueuePointWrite } =
  await import('../src/pointsQueue')

const userId = 'synthetic-user'
const store = new Map<string, unknown>()
const date = '2026-12-19'
const studentId = '40000000-0000-4000-8000-000000000001'
const teacherId = '40000000-0000-4000-8000-000000000002'
const memorization = (): PointWrite => ({
  path: '/api/memorization/record',
  body: {
    id: crypto.randomUUID(),
    studentId,
    fromPage: 5,
    toPage: 6,
    memorizedOn: date,
    enrollmentId: null,
  },
})
const manual = (): PointWrite => ({
  path: '/api/points/manual',
  body: { id: crypto.randomUUID(), studentId, teacherId, date, points: 7, reason: 'Effort' },
})
const assessment = (): PointWrite => ({
  path: '/api/points/cst',
  body: { id: crypto.randomUUID(), studentId, date, sabr: 'Reading', mark: '' },
})

beforeEach(() => {
  vi.resetAllMocks()
  generation = 'initial'
  store.clear()
  vi.stubGlobal('window', new EventTarget())
  vi.stubGlobal('navigator', {
    locks: {
      request: async (
        name: string,
        ...args: [() => unknown] | [unknown, (lock: unknown) => unknown]
      ) => (args.length === 2 ? args[1]({ name }) : args[0]()),
    },
  })
  vi.mocked(readPointsCache).mockImplementation((account, path) => store.get(account + path))
  vi.mocked(writePointsCache).mockImplementation((account, path, value) => {
    store.set(account + path, JSON.parse(JSON.stringify(value)))
    return true
  })
  vi.mocked(accountFetch).mockImplementation(async () => Response.json({ ok: true }))
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

function replay(retryRejected = false) {
  return replayPointWrites(userId, retryRejected, new AbortController().signal, () => {})
}

function posts() {
  return vi.mocked(accountFetch).mock.calls.map(([path, account, body]) => ({
    path,
    account,
    body,
  }))
}

test('stores an online submission before sending and settles its late receipt only once', async () => {
  vi.useFakeTimers()
  const entry = manual()
  const delivery = Promise.withResolvers<Response>()
  const saved = vi.fn()
  vi.mocked(accountFetch).mockImplementationOnce(() => {
    expect(readPointsQueue(userId)).toEqual([{ request: entry, rejected: false }])
    return delivery.promise
  })
  const sent = sendOrQueuePointWrite(userId, entry, saved)
  await vi.advanceTimersByTimeAsync(500)
  expect(saved).toHaveBeenCalledOnce()
  await enqueuePointWrite(userId, entry)
  expect(readPointsQueue(userId)).toHaveLength(1)
  delivery.resolve(Response.json({ ok: true }))
  await sent
  await replay()
  expect(posts()).toHaveLength(1)
  expect(readPointsQueue(userId)).toEqual([])
})

test('a connection reset can confirm device storage only after the queue commit', async () => {
  const saved = vi.fn()
  const entry = manual()
  const interrupted = new TypeError('Failed to fetch')
  vi.mocked(accountFetch).mockRejectedValueOnce(interrupted).mockRejectedValueOnce(interrupted)
  vi.mocked(writePointsCache).mockReturnValueOnce(false)
  await expect(sendOrQueuePointWrite(userId, entry, saved)).rejects.toThrow(interrupted)
  expect(saved).not.toHaveBeenCalled()
  await sendOrQueuePointWrite(userId, entry, saved)
  expect(saved).toHaveBeenCalledOnce()
  expect(readPointsQueue(userId)).toEqual([{ request: entry, rejected: false }])
  await replay()
  expect(posts()).toEqual(Array(3).fill({ ...entry, account: userId }))
  expect(readPointsQueue(userId)).toEqual([])
})

test('only removes a pending write for an immediate rejection or a valid receipt', async () => {
  const saved = vi.fn()
  const entry = manual()
  vi.mocked(accountFetch)
    .mockResolvedValueOnce(Response.json({ ok: false }))
    .mockResolvedValueOnce(new Response(null, { status: 503 }))
    .mockResolvedValueOnce(new Response(null, { status: 422 }))
  await expect(sendOrQueuePointWrite(userId, entry, saved)).rejects.toThrow()
  await sendOrQueuePointWrite(userId, entry, saved)
  expect(readPointsQueue(userId)).toEqual([{ request: entry, rejected: false }])
  await sendOrQueuePointWrite(userId, entry, saved)
  expect(readPointsQueue(userId)).toEqual([])
  expect(saved).not.toHaveBeenCalled()
})

test('a late rejection stays visible after local confirmation', async () => {
  vi.useFakeTimers()
  const delivery = Promise.withResolvers<Response>()
  vi.mocked(accountFetch).mockReturnValueOnce(delivery.promise)
  const entry = memorization()
  const saved = vi.fn()
  const sent = sendOrQueuePointWrite(userId, entry, saved)
  await vi.advanceTimersByTimeAsync(500)
  delivery.resolve(new Response(null, { status: 409 }))
  await sent
  expect(saved).toHaveBeenCalledOnce()
  expect(readPointsQueue(userId)).toEqual([{ request: entry, rejected: true }])
})

test('a retired grant cannot confirm or settle an entry in the new grant', async () => {
  vi.useFakeTimers()
  const delivery = Promise.withResolvers<Response>()
  vi.mocked(accountFetch).mockReturnValueOnce(delivery.promise)
  const entry = manual()
  const saved = vi.fn()
  const sent = sendOrQueuePointWrite(userId, entry, saved)
  await vi.advanceTimersByTimeAsync(10)
  generation = 'replacement'
  await vi.advanceTimersByTimeAsync(500)
  delivery.resolve(Response.json({ ok: true }))
  await sent
  expect(saved).not.toHaveBeenCalled()
  expect(writePointsCache).toHaveBeenCalledOnce()
})

test('stores writes by account and retries the original payload after uncertain delivery', async () => {
  const entries = [memorization(), manual(), assessment()]
  for (const entry of entries) await enqueuePointWrite(userId, entry)
  await enqueuePointWrite('other-user', manual())
  vi.mocked(accountFetch)
    .mockResolvedValueOnce(Response.json({ ok: true }))
    .mockResolvedValueOnce(Response.json({ ok: false }))
  expect(await replay()).toBe('uncertain')
  expect(readPointsQueue(userId).map((entry) => entry.request)).toEqual(entries.slice(1))

  expect(await replay()).toBeUndefined()
  expect(posts()).toEqual(
    [entries[0], entries[1], entries[1], entries[2]].map((entry) => ({
      ...entry,
      account: userId,
    })),
  )
  expect(readPointsQueue(userId)).toEqual([])
  expect(readPointsQueue('other-user')).toHaveLength(1)
})

test('retains a rejected entry and continues with independent writes', async () => {
  const rejected = memorization()
  await enqueuePointWrite(userId, rejected)
  await enqueuePointWrite(userId, manual())
  vi.mocked(accountFetch).mockResolvedValueOnce(new Response(null, { status: 409 }))
  expect(await replay()).toBeUndefined()
  expect(readPointsQueue(userId)).toEqual([{ request: rejected, rejected: true }])

  await replay()
  expect(posts()).toHaveLength(2)
  await replay(true)
  expect(posts()).toHaveLength(3)
  expect(readPointsQueue(userId)).toEqual([])
})

test('stops on access loss and does not send requests from a retired local grant', async () => {
  const entries = [manual(), assessment()]
  for (const entry of entries) await enqueuePointWrite(userId, entry)
  vi.mocked(accountFetch).mockResolvedValueOnce(new Response(null, { status: 403 }))
  expect(await replay()).toBe('access')
  expect(posts()).toHaveLength(1)
  expect(readPointsQueue(userId)).toHaveLength(2)

  vi.mocked(accountFetch).mockImplementationOnce(async () => {
    store.clear()
    return Response.json({ ok: true })
  })
  await replay()
  expect(posts()).toHaveLength(2)
  expect(store.size).toBe(0)
})

test('keeps new entries appended while a delivery is in flight', async () => {
  const next = assessment()
  await enqueuePointWrite(userId, manual())
  vi.mocked(accountFetch).mockImplementationOnce(async () => {
    await enqueuePointWrite(userId, next)
    return Response.json({ ok: true })
  })
  await replay()
  expect(readPointsQueue(userId)).toEqual([{ request: next, rejected: false }])
})

test('a late replay receipt cannot remove a matching ID or notify a replacement grant', async () => {
  const first = manual()
  await enqueuePointWrite(userId, first)
  await enqueuePointWrite(userId, assessment())
  const replacement = [{ request: first, rejected: false }]
  const saved = vi.fn()
  vi.mocked(accountFetch).mockImplementationOnce(async () => {
    generation = 'replacement'
    store.set(userId + 'pending', replacement)
    return Response.json({ ok: true })
  })
  await replayPointWrites(userId, false, new AbortController().signal, saved)
  expect(saved).not.toHaveBeenCalled()
  expect(posts()).toEqual([{ ...first, account: userId }])
  expect(readPointsQueue(userId)).toEqual(replacement)
})

test('an aborted replay still commits its observed receipt and stops before the next POST', async () => {
  const first = assessment()
  const second = manual()
  await enqueuePointWrite(userId, first)
  await enqueuePointWrite(userId, second)
  const controller = new AbortController()
  const saved = vi.fn()
  vi.mocked(accountFetch).mockImplementationOnce(async () => {
    controller.abort()
    return Response.json({ ok: true })
  })
  await replayPointWrites(userId, false, controller.signal, saved)
  expect(readPointsQueue(userId)).toEqual([{ request: second, rejected: false }])
  expect(saved).not.toHaveBeenCalled()
  await replay()
  expect(posts()).toEqual([first, second].map((item) => ({ ...item, account: userId })))
})

test('a 413 or malformed receipt is uncertain and cannot report a saved edit', async () => {
  const entry = manual()
  await enqueuePointWrite(userId, entry)
  vi.mocked(accountFetch)
    .mockResolvedValueOnce(new Response(null, { status: 413 }))
    .mockResolvedValueOnce(new Response('invalid'))
  for (let attempt = 1; attempt <= 2; attempt++) {
    expect(await replay()).toBe('uncertain')
    expect(posts()).toHaveLength(attempt)
    expect(readPointsQueue(userId)).toEqual([{ request: entry, rejected: false }])
  }
})

test('does not replace corrupt saved data or confirm unavailable storage', async () => {
  store.set(userId + 'pending', false)
  await expect(enqueuePointWrite(userId, manual())).rejects.toThrow()
  await expect(replay()).rejects.toThrow()
  expect(posts()).toEqual([])
  expect(writePointsCache).not.toHaveBeenCalled()
  store.clear()
  vi.mocked(writePointsCache).mockReturnValueOnce(false)
  await expect(enqueuePointWrite(userId, manual())).rejects.toThrow('Points queue storage failed')
})
