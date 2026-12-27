import { afterAll, beforeAll, beforeEach, expect, test, vi } from 'vitest-runner'
import { authorizeLocalGrant, clearOfflineAccess, grantStorageKey } from '../src/offlineAccess'
import { notebookBaseHeader, notebookDeltaHeader, type NotebookFocus } from '../src/notebookDelta'

const user = 'staff'
const teacher = {
  id: crypto.randomUUID(),
  name: 'Teacher',
  role: 'teacher' as const,
  canRead: true,
  canWrite: true,
  expiresAt: null,
}
const a = { kind: 'session', date: '2026-12-15', course: crypto.randomUUID() } as const
const b = { ...a, course: crypto.randomUUID() }
const session = { kind: 'session', recordedEnrollmentIds: [] }
const summary = { dates: [], students: [], enrollments: [], marks: [], notes: [] }
const snapshot = { teacher, students: [], courses: [], enrollments: [], events: [] }
const event = {
  id: crypto.randomUUID(),
  actor: teacher.name,
  clientTime: '2026-12-15T08:00:00Z',
  receivedAt: '2026-12-15T08:00:01Z',
  payload: { kind: 'attendance', studentId: crypto.randomUUID(), date: a.date, status: 'present' },
}
const storage = new Map<string, string>()
const fetchMock = vi.fn<typeof fetch>()
let neon: typeof import('../src/neon')

beforeAll(async () => {
  vi.stubGlobal(
    'window',
    Object.assign(new EventTarget(), { location: new URL('http://localhost/') }),
  )
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => storage.set(key, value),
    removeItem: (key: string) => storage.delete(key),
  })
  vi.stubGlobal('fetch', fetchMock)
  neon = await import('../src/neon')
})
beforeEach(() => {
  clearOfflineAccess()
  authorizeLocalGrant(user, teacher)
  fetchMock.mockReset()
})
afterAll(() => {
  clearOfflineAccess()
  vi.unstubAllGlobals()
})

function headers(key: string, count = 0) {
  return {
    ETag: `"${key}"`,
    [notebookBaseHeader]: `v1:focus:${key.repeat(43)}:${count}:${'Z'.repeat(43)}`,
  }
}
function reply(key: string, focus: unknown = session) {
  return Response.json({ ...snapshot, focus }, { headers: headers(key) })
}
function sent(key?: string, count = 0) {
  const actual = new Headers(fetchMock.mock.lastCall?.[1]?.headers)
  expect(actual.get('If-None-Match')).toBe(key ? headers(key, count).ETag : null)
  expect(actual.get(notebookBaseHeader)).toBe(key ? headers(key, count)[notebookBaseHeader] : null)
}
const unchanged = () => new Response(null, { status: 304 })
const read = (focus: NotebookFocus, response: Response, id = user) => {
  fetchMock.mockResolvedValueOnce(response)
  return neon.getNotebookView(id, focus)
}

test('course returns revalidate the exact parsed view and advance only its delta base', async () => {
  const first = await read(a, reply('A'))
  await read(b, reply('B'))
  sent()
  expect(await read(a, unchanged())).toBe(first)
  sent('A')
  await read(b, unchanged())
  sent('B')
  const next = await read(
    a,
    Response.json(
      { delta: 'focus_append', baseCount: 0, events: [event], focus: session },
      { headers: { ...headers('C', 1), [notebookDeltaHeader]: '1' } },
    ),
  )
  sent('A')
  expect(next.events.map((e) => e.id)).toEqual([event.id])
  expect(first.events).toHaveLength(0)
  expect(await read(a, unchanged())).toBe(next)
  sent('C', 1)
  const replaced = await read(a, reply('D'))
  expect(await read(a, unchanged())).toBe(replaced)
  sent('D')
  expect(fetchMock).toHaveBeenCalledTimes(8)
})

test('summary and register preserve attendance, and 304 promotes the least recent of four views', async () => {
  const first = await read(a, reply('A'))
  await read(b, reply('B'))
  const courseSummary = { kind: 'summary', course: a.course } as const
  const totals = await read(courseSummary, reply('S', { kind: 'summary', summary }))
  await read({ kind: 'register' }, reply('R', { kind: 'register', summary }))
  expect(await read(a, unchanged())).toBe(first)
  sent('A')
  await read({ ...a, date: '2026-12-14' }, reply('D'))
  sent()
  expect(await read(courseSummary, unchanged())).toBe(totals)
  sent('S')
  expect(await read(a, unchanged())).toBe(first)
  sent('A')
  await read(b, reply('B'))
  sent()
})

test('oversized views remain usable without retaining them or their old validators', async () => {
  const other = await read(b, reply('B'))
  await read(a, reply('A'))
  const events = Array(24_001).fill(event)
  const large = await read(
    a,
    Response.json(
      { ...snapshot, focus: session, events },
      { headers: headers('C', events.length) },
    ),
  )
  expect(large.events).toHaveLength(events.length)
  expect(await read(b, unchanged())).toBe(other)
  sent('B')
  await read(a, reply('D'))
  sent()
})

test('small notebooks returned for focused URLs share one full slot outside the LRU', async () => {
  const full = (key: string) =>
    Response.json(snapshot, {
      headers: {
        ETag: `"${key}"`,
        [notebookBaseHeader]: headers(key)[notebookBaseHeader].replace(':focus:', ':full:'),
      },
    })
  await read(a, full('A'))
  const second = await read(b, full('B'))
  sent()
  expect(await read(b, unchanged())).toBe(second)
  await read(a, reply('C'))
  sent()
  expect(await read(b, unchanged())).toBe(second)
})

test('expanded marks share a budget even when there are no events', async () => {
  const large = {
    ...summary,
    dates: [a.date],
    students: [crypto.randomUUID()],
    marks: [[0, null, Array(113_000).fill(0)]],
  }
  const one = { kind: 'summary', course: a.course } as const
  const two = { kind: 'summary', course: b.course } as const
  await read(one, reply('A', { kind: 'summary', summary: large }))
  const second = await read(two, reply('B', { kind: 'summary', summary: large }))
  expect(await read(two, unchanged())).toBe(second)
  sent('B')
  await read(one, reply('C', { kind: 'summary', summary }))
  sent()
})

test('failed reads reject without serving stale data or displacing a valid base', async () => {
  const first = await read(a, reply('A'))
  await read(b, reply('B'))
  fetchMock.mockRejectedValueOnce(new TypeError('connection reset'))
  await expect(neon.getNotebookView(user, a)).rejects.toThrow()
  sent('A')
  await expect(
    read(
      a,
      Response.json(
        { delta: 'focus_append', baseCount: 1, events: [], focus: session },
        { headers: { ...headers('X'), [notebookDeltaHeader]: '1' } },
      ),
    ),
  ).rejects.toBeInstanceOf(neon.InvalidNotebookSnapshotError)
  expect(await read(a, unchanged())).toBe(first)
  sent('A')
})

test('concurrent paths finish independently and older reads cannot overwrite a newer response', async () => {
  const slow = Promise.withResolvers<Response>()
  fetchMock.mockReturnValueOnce(slow.promise)
  const old = neon.getNotebookView(user, a)
  const other = await read(b, reply('B'))
  const latest = await read(a, reply('C'))
  slow.resolve(reply('A'))
  await old
  expect(await read(a, unchanged())).toBe(latest)
  sent('C')
  expect(await read(b, unchanged())).toBe(other)
  sent('B')
})

test.each(['304', 'delta'])('a late %s cannot reuse a previous grant', async (kind) => {
  await read(a, reply('A'))
  await read(b, reply('B'))
  const slow = Promise.withResolvers<Response>()
  fetchMock.mockReturnValueOnce(slow.promise)
  const pending = neon.getNotebookView(user, a)
  sent('A')
  authorizeLocalGrant(user, { ...teacher, canWrite: false })
  slow.resolve(
    kind === '304'
      ? unchanged()
      : Response.json(
          { delta: 'focus_append', baseCount: 0, events: [event], focus: session },
          { headers: { ...headers('C', 1), [notebookDeltaHeader]: '1' } },
        ),
  )
  await expect(pending).rejects.toMatchObject({ status: 409 })
  expect(fetchMock).toHaveBeenCalledTimes(3)
})

test.each(['401', '403', 'sign-out', 'generation', 'account', 'storage', 'session'])(
  '%s purges all focused paths including pending completions',
  async (reason) => {
    await read(a, reply('A'))
    await read(b, reply('B'))
    const slow = Promise.withResolvers<Response>()
    fetchMock.mockReturnValueOnce(slow.promise)
    const pending = neon.getNotebookView(user, a)
    let id = user
    if (reason === '401' || reason === '403') {
      const status = Number(reason)
      await expect(read(b, new Response(null, { status }))).rejects.toMatchObject({ status })
    } else if (reason === 'sign-out') {
      const grant = storage.get(grantStorageKey)!
      clearOfflineAccess()
      // Restore the exact bytes without a new generation to isolate the synchronous purge.
      storage.set(grantStorageKey, grant)
    } else if (reason === 'storage') {
      window.dispatchEvent(Object.assign(new Event('storage'), { key: grantStorageKey }))
    } else if (reason === 'session') {
      window.dispatchEvent(new Event(neon.sessionChangeEvent))
    } else {
      if (reason === 'account') id = 'other'
      authorizeLocalGrant(id, { ...teacher, canWrite: false })
    }
    slow.resolve(reply('X'))
    await pending
    await read(a, reply('C'), id)
    sent()
    await read(b, reply('D'), id)
    sent()
  },
)
