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
    expect(neon.isStaleAccountRead(await pending.catch((error) => error))).toBe(true)
    await read(a, reply('C'), id)
    sent()
    await read(b, reply('D'), id)
    sent()
  },
)

test.each(['local profile', 'sibling profile', 'sibling queue preparation'])(
  '%s metadata can settle during a notebook read without discarding the roster',
  async (change) => {
    const slow = Promise.withResolvers<Response>()
    fetchMock.mockReturnValueOnce(slow.promise)
    const pending = neon.getNotebookView(user, a)
    const oldValue = storage.get(grantStorageKey)!
    if (change === 'local profile') {
      authorizeLocalGrant(user, teacher, 'Updated profile')
    } else {
      const grant = JSON.parse(oldValue)
      if (change === 'sibling profile') grant.profileName = 'Updated profile'
      else delete grant.queuesUnverified
      const newValue = JSON.stringify(grant)
      storage.set(grantStorageKey, newValue)
      window.dispatchEvent(
        Object.assign(new Event('storage'), { key: grantStorageKey, oldValue, newValue }),
      )
    }
    expect(storage.get(grantStorageKey)).not.toBe(oldValue)
    slow.resolve(reply('A'))
    const first = await pending
    expect(await read(a, unchanged())).toBe(first)
    sent('A')
    expect(fetchMock).toHaveBeenCalledTimes(2)
  },
)

test.each(['verified', 'unverified', 'revoked', 'different account', 'different notice'])(
  'a delayed first-grant notice must match both validated and current access (%s)',
  async (state) => {
    const saved = storage.get(grantStorageKey)!
    const replacement = JSON.stringify({
      ...JSON.parse(saved),
      account: { ...teacher, id: crypto.randomUUID() },
    })
    if (state === 'unverified') {
      await clearOfflineAccess()
      storage.set(grantStorageKey, saved)
    }
    const slow = Promise.withResolvers<Response>()
    fetchMock.mockReturnValueOnce(slow.promise)
    const pending = neon.getNotebookView(user, a)
    if (state === 'revoked') storage.delete(grantStorageKey)
    if (state === 'different account') storage.set(grantStorageKey, replacement)
    window.dispatchEvent(
      Object.assign(new Event('storage'), {
        key: grantStorageKey,
        oldValue: null,
        newValue: state === 'different notice' ? replacement : saved,
      }),
    )
    storage.set(grantStorageKey, saved)
    slow.resolve(reply('A'))
    if (state === 'verified') expect(await pending).toMatchObject(snapshot)
    else expect(neon.isStaleAccountRead(await pending.catch((error) => error))).toBe(true)
    expect(fetchMock).toHaveBeenCalledTimes(1)
  },
)

test.each(['id', 'role', 'canRead', 'canWrite', 'expiresAt', 'generation', 'userId', 'invalid'])(
  'cross-tab changes to %s invalidate reads even when the previous bytes return',
  async (field) => {
    const slow = Promise.withResolvers<Response>()
    fetchMock.mockReturnValueOnce(slow.promise)
    const pending = neon.getNotebookView(user, a)
    const oldValue = storage.get(grantStorageKey)!
    const grant = JSON.parse(oldValue)
    const changed = {
      id: crypto.randomUUID(),
      role: 'administrator',
      canRead: false,
      canWrite: false,
      expiresAt: '2027-01-01T00:00:00.000Z',
    }
    if (field === 'generation') grant.generation = crypto.randomUUID()
    else if (field === 'userId') grant.userId = 'new-user'
    else if (field !== 'invalid') grant.account[field] = changed[field as keyof typeof changed]
    const newValue = field === 'invalid' ? '{' : JSON.stringify(grant)
    window.dispatchEvent(
      Object.assign(new Event('storage'), { key: grantStorageKey, oldValue, newValue }),
    )
    slow.resolve(reply('A'))
    expect(neon.isStaleAccountRead(await pending.catch((error) => error))).toBe(true)
    expect(fetchMock).toHaveBeenCalledTimes(1)
  },
)

test('grant replacement during decoding rejects a private read', async () => {
  const decoded = Promise.withResolvers<unknown>()
  const response = reply('A')
  response.json = () => decoded.promise
  fetchMock.mockResolvedValueOnce(response)
  const pending = neon.getNotebookView(user, a)
  // Wait until response decoding has started, then restore the same grant bytes.
  await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1))
  await Promise.resolve()
  const grant = storage.get(grantStorageKey)!
  clearOfflineAccess()
  storage.set(grantStorageKey, grant)
  decoded.resolve({ ...snapshot, focus: session })
  expect(neon.isStaleAccountRead(await pending.catch((error) => error))).toBe(true)
})

test('successful mutations survive a grant switch and HTTP conflicts remain distinct', async () => {
  const slow = Promise.withResolvers<Response>()
  fetchMock.mockReturnValueOnce(slow.promise)
  const pending = neon.request('/api/admin/students', user, { name: 'Synthetic' })
  authorizeLocalGrant(user, { ...teacher, canWrite: false })
  slow.resolve(Response.json({ saved: true }))
  expect(await pending).toEqual({ saved: true })
  expect(fetchMock).toHaveBeenCalledTimes(1)
  expect(fetchMock.mock.calls[0][0]).toBe('http://localhost/api/admin/students')
  expect(fetchMock.mock.calls[0][1]).toMatchObject({
    method: 'POST',
    mode: 'cors',
    credentials: 'same-origin',
    redirect: 'error',
    referrerPolicy: 'no-referrer',
  })

  fetchMock.mockResolvedValueOnce(Response.json({ error: 'conflict' }, { status: 409 }))
  const conflict = await neon.request('/api/admin/students', user, {}).catch((error) => error)
  expect(conflict).toBeInstanceOf(neon.NeonRequestError)
  expect(conflict).toMatchObject({ status: 409 })
  expect(neon.isStaleAccountRead(conflict)).toBe(false)
})

test('a received write acknowledgement wins a simultaneous abort', async () => {
  const controller = new AbortController()
  fetchMock.mockImplementationOnce(async () => {
    controller.abort()
    return Response.json({ saved: true })
  })
  expect(
    await neon.request('/api/admin/students', user, {}, true, undefined, controller.signal),
  ).toEqual({ saved: true })
  expect(fetchMock).toHaveBeenCalledTimes(1)
})

test('a concurrent first grant rechecks the same signed-in account once, ignoring stale privileges', async () => {
  await clearOfflineAccess()
  const first = Promise.withResolvers<Response>()
  const current = { ...teacher, canWrite: false }
  fetchMock
    .mockReturnValueOnce(first.promise)
    .mockResolvedValueOnce(Response.json({ account: current }))
  const pending = neon.getAccount(user, () => true)
  authorizeLocalGrant(user, current)
  first.resolve(Response.json({ account: teacher }))
  expect(await pending).toMatchObject(current)
  expect(fetchMock).toHaveBeenCalledTimes(2)
  for (const [url, options] of fetchMock.mock.calls) {
    expect(url).toBe('http://localhost/api/me')
    expect(options).toMatchObject({
      method: 'GET',
      mode: 'same-origin',
      credentials: 'same-origin',
      redirect: 'error',
    })
    expect(new Headers(options?.headers).get('X-User-Id')).toBe(user)
  }
})

test.each(['signed out', 'switched', 'unmounted'])(
  'an account read never follows a retired session (%s)',
  async (reason) => {
    const first = Promise.withResolvers<Response>()
    fetchMock.mockReturnValueOnce(first.promise)
    const pending = neon.getAccount(user, () => reason !== 'unmounted')
    if (reason === 'signed out') await clearOfflineAccess()
    else
      authorizeLocalGrant(reason === 'switched' ? 'other' : user, { ...teacher, canWrite: false })
    first.resolve(Response.json({ account: teacher }))
    expect(neon.isStaleAccountRead(await pending.catch((cause) => cause))).toBe(true)
    expect(fetchMock).toHaveBeenCalledTimes(1)
  },
)

test('a real HTTP 409 on an account read is never retried, even without an error body', async () => {
  fetchMock.mockResolvedValueOnce(new Response(null, { status: 409 }))
  await expect(neon.getAccount(user, () => true)).rejects.toBeInstanceOf(neon.NeonRequestError)
  expect(fetchMock).toHaveBeenCalledTimes(1)
})

test('a disconnected notebook fetch is recoverable while a baseless delta blocks writes', async () => {
  fetchMock.mockRejectedValueOnce(new TypeError('Failed to fetch'))
  await expect(neon.getNotebookView(user, a)).rejects.not.toBeInstanceOf(
    neon.InvalidNotebookSnapshotError,
  )
  const delta = Response.json(
    { delta: 'focus_replace', focus: session, events: [] },
    {
      headers: { [notebookDeltaHeader]: '1' },
    },
  )
  await expect(read(a, delta)).rejects.toBeInstanceOf(neon.InvalidNotebookSnapshotError)
})
