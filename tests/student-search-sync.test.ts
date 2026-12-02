import { afterEach, expect, test, vi } from 'vitest-runner'
import {
  hashStudentSearch,
  queueStudentSearchVote,
  startStudentSearchSync,
} from '../src/studentSearchSync'

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

test('acknowledging a vote preserves a newer selection queued during the request', async () => {
  const queryHash = await hashStudentSearch('mira')
  if (!queryHash) throw new Error('SHA-256 unavailable')
  vi.useFakeTimers()
  const userId = 'staff-a'
  const first = {
    queryHash,
    studentId: '00000000-0000-4000-8000-000000000001',
    observedAt: Date.now(),
  }
  const next = {
    queryHash,
    studentId: '00000000-0000-4000-8000-000000000002',
    observedAt: first.observedAt + 1,
  }
  const initialPost = Promise.withResolvers<Response>()
  const posted = vi.fn<(payload: unknown, userId: string | null) => void>()
  vi.stubGlobal('localStorage', {
    getItem(key: string) {
      return Object.getOwnPropertyDescriptor(this, key)?.value ?? null
    },
    setItem(key: string, value: string) {
      Object.defineProperty(this, key, { value, enumerable: true, configurable: true })
    },
    removeItem(key: string) {
      Reflect.deleteProperty(this, key)
    },
  })
  vi.stubGlobal(
    'window',
    Object.assign(new EventTarget(), { location: new URL('http://localhost') }),
  )
  vi.stubGlobal('document', Object.assign(new EventTarget(), { hidden: false }))
  vi.stubGlobal('navigator', { onLine: true })
  vi.stubGlobal('fetch', (_url: string, { method, body, headers }: RequestInit) => {
    if (method === 'GET') return Promise.resolve(Response.json({ hints: [] }))
    posted(JSON.parse(typeof body === 'string' ? body : ''), new Headers(headers).get('X-User-Id'))
    return posted.mock.calls.length === 1
      ? initialPost.promise
      : Promise.resolve(Response.json({ accepted: true }))
  })

  queueStudentSearchVote(userId, first)
  queueStudentSearchVote('staff-b', next)
  const stop = startStudentSearchSync(userId)
  try {
    await Promise.resolve()
    await vi.advanceTimersByTimeAsync(1)
    expect(posted).toHaveBeenCalledExactlyOnceWith({ votes: [first] }, userId)
    queueStudentSearchVote(userId, next)
    await vi.advanceTimersByTimeAsync(300)
    expect(posted).toHaveBeenCalledTimes(1)
    initialPost.resolve(Response.json({ accepted: true }))
    await vi.advanceTimersByTimeAsync(1)
    expect(posted).toHaveBeenCalledTimes(2)
    expect(posted).toHaveBeenLastCalledWith({ votes: [next] }, userId)
    window.dispatchEvent(new Event('online'))
    await vi.advanceTimersByTimeAsync(1)
    expect(posted).toHaveBeenCalledTimes(2)
  } finally {
    stop()
  }
})
