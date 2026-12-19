import { afterEach, beforeEach, expect, test, vi } from 'vitest-runner'
import type { PointWrite } from '../src/pointsQueue'

vi.doMock('../src/accountRequest', () => ({ accountFetch: vi.fn() }))
vi.doMock('../src/pointsCache', () => ({ readPointsCache: vi.fn(), writePointsCache: vi.fn() }))

const { accountFetch } = await import('../src/accountRequest')
const { readPointsCache, writePointsCache } = await import('../src/pointsCache')
const { enqueuePointWrite, readPointsQueue, replayPointWrites } = await import('../src/pointsQueue')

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
  store.clear()
  vi.stubGlobal('window', new EventTarget())
  vi.stubGlobal('navigator', {
    locks: {
      request: async (_key: string, ...args: [() => unknown] | [unknown, () => unknown]) =>
        (args.length === 2 ? args[1] : args[0])(),
    },
  })
  vi.mocked(readPointsCache).mockImplementation((account, path) => store.get(account + path))
  vi.mocked(writePointsCache).mockImplementation((account, path, value) => {
    store.set(account + path, JSON.parse(JSON.stringify(value)))
    return true
  })
  vi.mocked(accountFetch).mockImplementation(async () => Response.json({ ok: true }))
})

afterEach(() => vi.unstubAllGlobals())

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
