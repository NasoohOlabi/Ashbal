import { expect, test, vi } from 'vitest-runner'
import { neonAccountSchema } from '../shared/neon'
import type { LedgerEvent } from '../shared/ledger'
import { authorizeLocalGrant, clearOfflineAccess, localGrant } from '../src/offlineAccess'
import * as metrics from '../src/peers/metrics'
import {
  applyNotebookDelta,
  notebookBaseHeader,
  notebookDeltaHeader,
  NotebookDeltaError,
  notebookViewSchema,
  parseNotebookBaseToken,
  type NotebookView,
} from '../src/notebookDelta'

const teacherId = '11111111-1111-4111-8111-111111111111'
const studentId = '22222222-2222-4222-8222-222222222222'
const courseId = '44444444-4444-4444-8444-444444444444'
const enrollmentId = '55555555-5555-4555-8555-555555555555'
const digestA = 'A'.repeat(43)
const digestB = 'B'.repeat(43)
const digestC = 'C'.repeat(43)

function makeTeacher(overrides: Partial<NotebookView['teacher']> = {}): NotebookView['teacher'] {
  return {
    role: 'administrator',
    id: teacherId,
    name: 'Admin',
    canRead: true,
    canWrite: true,
    expiresAt: null,
    ...overrides,
  }
}

function makeAttendanceEvent(id: string, date: string): LedgerEvent {
  return {
    id,
    actor: 'Admin',
    clientTime: '2026-12-15T08:00:00.000Z',
    receivedAt: '2026-12-15T08:00:01.000Z',
    payload: {
      kind: 'attendance',
      studentId,
      enrollmentId,
      date,
      status: 'present',
    },
  }
}

function makeSnapshot(events: LedgerEvent[], focus?: NotebookView['focus']): NotebookView {
  return notebookViewSchema.parse({
    teacher: makeTeacher(),
    students: [
      {
        kind: 'student',
        studentId,
        teacherId,
        name: 'Student One',
        group: 'Group A',
        active: true,
      },
    ],
    courses: [{ id: courseId, name: 'Course One' }],
    enrollments: [
      {
        id: enrollmentId,
        courseId,
        studentId,
        level: '',
        practical: null,
        theory: null,
      },
    ],
    events,
    ...(focus ? { focus } : {}),
  })
}

function withMockBrowser() {
  const originalWindow = Object.getOwnPropertyDescriptor(globalThis, 'window')
  const originalStorage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')
  const originalFetch = globalThis.fetch
  const storage = new Map<string, string>()
  const windowTarget = new EventTarget()
  Object.defineProperty(windowTarget, 'location', { value: new URL('http://localhost/') })
  Object.defineProperty(globalThis, 'window', { configurable: true, value: windowTarget })
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => storage.set(key, value),
      removeItem: (key: string) => storage.delete(key),
    },
  })
  return () => {
    clearOfflineAccess()
    globalThis.fetch = originalFetch
    if (originalWindow) Object.defineProperty(globalThis, 'window', originalWindow)
    else Reflect.deleteProperty(globalThis, 'window')
    if (originalStorage) Object.defineProperty(globalThis, 'localStorage', originalStorage)
    else Reflect.deleteProperty(globalThis, 'localStorage')
  }
}

test('parseNotebookBaseToken accepts canonical v1 tokens and rejects malformed ones', () => {
  expect(parseNotebookBaseToken(`v1:full:${digestA}:0:${digestB}`)).toEqual({
    mode: 'full',
    token: `v1:full:${digestA}:0:${digestB}`,
  })
  expect(parseNotebookBaseToken(`v1:focus:${digestA}:121529:${digestB}`)).toEqual({
    mode: 'focus',
    token: `v1:focus:${digestA}:121529:${digestB}`,
  })
  for (const invalid of [
    null,
    '',
    `v2:full:${digestA}:0:${digestB}`,
    `v1:partial:${digestA}:0:${digestB}`,
    `v1:full:${digestA}:01:${digestB}`,
    `v1:full:${digestA}:-1:${digestB}`,
    `v1:full:short:0:${digestB}`,
    `v1:full:${digestA}:0:${digestB}:extra`,
  ]) {
    expect(parseNotebookBaseToken(invalid)).toBeNull()
  }
})

test('applyNotebookDelta strictly validates and recombines full and focused deltas without mutating base', () => {
  const e1 = makeAttendanceEvent('33333333-3333-4333-8333-333333333331', '2026-12-14')
  const e2 = makeAttendanceEvent('33333333-3333-4333-8333-333333333332', '2026-12-15')
  const e3 = makeAttendanceEvent('33333333-3333-4333-8333-333333333333', '2026-12-15')

  const fullBase = makeSnapshot([e1])
  const fullNext = applyNotebookDelta(fullBase, {
    delta: 'append',
    baseCount: 1,
    events: [e2, e3],
  })
  expect(fullBase.events).toHaveLength(1)
  expect(fullNext.events.map((event) => event.id)).toEqual([e1.id, e2.id, e3.id])
  expect(fullNext.focus).toBeUndefined()

  expect(() =>
    applyNotebookDelta(fullBase, { delta: 'append', baseCount: 2, events: [e2] }),
  ).toThrow(NotebookDeltaError)
  expect(() =>
    applyNotebookDelta(fullBase, { delta: 'append', baseCount: 1, events: [e2], extra: true }),
  ).toThrow()
  expect(() =>
    applyNotebookDelta(fullBase, {
      delta: 'focus_append',
      baseCount: 1,
      events: [e2],
      focus: { kind: 'catalog' },
    }),
  ).toThrow(NotebookDeltaError)

  const focusBase = makeSnapshot([e1], {
    kind: 'session',
    recordedEnrollmentIds: [enrollmentId],
    presentCountsByStudentId: { [studentId]: 1 },
  })
  const focusAppended = applyNotebookDelta(focusBase, {
    delta: 'focus_append',
    baseCount: 1,
    events: [e2],
    focus: {
      kind: 'session',
      recordedEnrollmentIds: [enrollmentId],
      presentCountsByStudentId: { [studentId]: 2 },
    },
  })
  expect(focusBase.events).toHaveLength(1)
  expect(focusAppended.events.map((event) => event.id)).toEqual([e1.id, e2.id])
  expect(focusAppended.focus).toEqual({
    kind: 'session',
    recordedEnrollmentIds: [enrollmentId],
    presentCountsByStudentId: { [studentId]: 2 },
  })

  const focusReplaced = applyNotebookDelta(focusAppended, {
    delta: 'focus_replace',
    events: [e3],
    focus: {
      kind: 'session',
      recordedEnrollmentIds: [enrollmentId],
      presentCountsByStudentId: { [studentId]: 3 },
    },
  })
  expect(focusReplaced.events.map((event) => event.id)).toEqual([e3.id])
  expect(() =>
    applyNotebookDelta(focusBase, { delta: 'append', baseCount: 1, events: [e2] }),
  ).toThrow(NotebookDeltaError)
})

test('discovery requests the catalog when the full offline notebook is still loading', async () => {
  const restore = withMockBrowser()
  vi.stubGlobal('navigator', { onLine: true })
  try {
    const store = await import('../src/offlineAttendanceStore')
    vi.spyOn(store, 'getOfflineSnapshot').mockResolvedValue(null)
    const { readRoster } = await import('../src/peers/changes')
    authorizeLocalGrant('host', neonAccountSchema.parse(makeTeacher()))
    const urls: string[] = []
    globalThis.fetch = async (input) => {
      urls.push(new URL(String(input)).search)
      return Response.json(makeSnapshot([], urls.length === 1 ? { kind: 'catalog' } : undefined))
    }
    const generation = localGrant('host')!.generation
    for (let i = 0; i < 2; i++) {
      const roster = await readRoster({
        userId: 'host',
        generation,
        role: 'administrator',
        canWrite: true,
      })
      const mark = {
        kind: 'attendance' as const,
        id: crypto.randomUUID(),
        date: '2026-12-18',
        studentId,
        enrollmentId,
        status: 'present' as const,
        review: false,
      }
      expect(roster?.allows(mark)).toBe(true)
      expect(roster?.allows({ ...mark, studentId: crypto.randomUUID() })).toBe(false)
    }
    expect(urls).toEqual(['?focusView=catalog', '?focusView=catalog'])
  } finally {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
    restore()
  }
})

test('getNotebookView uses delta bases across full reads, focused alternation, 304s, concurrency and revocation', async () => {
  const restore = withMockBrowser()
  const e1 = makeAttendanceEvent('33333333-3333-4333-8333-333333333331', '2026-12-14')
  const e2 = makeAttendanceEvent('33333333-3333-4333-8333-333333333332', '2026-12-15')
  const e3 = makeAttendanceEvent('33333333-3333-4333-8333-333333333333', '2026-12-15')
  const token1 = `v1:full:${digestA}:1:${digestA}`
  const token2 = `v1:full:${digestA}:2:${digestB}`
  const token3 = `v1:full:${digestA}:3:${digestC}`
  const focusToken1 = `v1:focus:${digestA}:0:${digestA}`

  const seen: { url: string; etag: string | null; base: string | null }[] = []
  let handler: (url: string, headers: Headers) => Promise<Response> | Response = () =>
    Response.json(makeSnapshot([e1]))

  globalThis.fetch = async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input)
    const headers = new Headers(init?.headers)
    seen.push({
      url: new URL(url).pathname + new URL(url).search,
      etag: headers.get('if-none-match'),
      base: headers.get(notebookBaseHeader),
    })
    return handler(url, headers)
  }

  try {
    const { getNotebook, getNotebookView, InvalidNotebookSnapshotError, NeonRequestError } =
      await import('../src/neon')
    const account = neonAccountSchema.parse(makeTeacher())
    authorizeLocalGrant('admin-1', account)

    // 1. Smoke transition: initial focused query returns a full snapshot (<= 8,000 events).
    handler = () =>
      Response.json(makeSnapshot([e1]), {
        headers: { ETag: 'W/"f1"', [notebookBaseHeader]: token1 },
      })
    const first = await getNotebookView('admin-1', {
      kind: 'session',
      date: '2026-12-15',
      course: courseId,
    })
    expect(first.events).toHaveLength(1)
    expect(seen.at(-1)).toMatchObject({ etag: null, base: null })

    // 2. Subsequent full /api/notebook request reuses the full base token from step 1.
    handler = () =>
      Response.json(
        { delta: 'append', baseCount: 1, events: [e2] },
        {
          headers: {
            ETag: 'W/"f2"',
            [notebookBaseHeader]: token2,
            [notebookDeltaHeader]: '1',
          },
        },
      )
    const second = await getNotebook('admin-1')
    expect(seen.at(-1)).toEqual({ url: '/api/notebook', etag: null, base: token1 })
    expect(second.events.map((event) => event.id)).toEqual([e1.id, e2.id])

    // 3. Unchanged refresh hits 304 and returns the exact recombined snapshot reference.
    handler = () => new Response(null, { status: 304, headers: { ETag: 'W/"f2"' } })
    const cached = await getNotebook('admin-1')
    expect(seen.at(-1)).toEqual({ url: '/api/notebook', etag: 'W/"f2"', base: token2 })
    expect(cached).toBe(second)

    // 4. Alternating focused query (catalog) must NOT evict the full /api/notebook ETag or delta base.
    handler = () =>
      Response.json(makeSnapshot([], { kind: 'catalog' }), {
        headers: { ETag: 'W/"cat1"', [notebookBaseHeader]: focusToken1 },
      })
    const catalog = await getNotebookView('admin-1', { kind: 'catalog' })
    expect(catalog.focus).toEqual({ kind: 'catalog' })
    expect(seen.at(-1)).toEqual({
      url: '/api/notebook?focusView=catalog',
      etag: null,
      base: null,
    })

    // Full read immediately after catalog still sends W/"f2" and token2!
    handler = () =>
      Response.json(
        { delta: 'append', baseCount: 2, events: [e3] },
        {
          headers: {
            ETag: 'W/"f3"',
            [notebookBaseHeader]: token3,
            [notebookDeltaHeader]: '1',
          },
        },
      )
    const third = await getNotebook('admin-1')
    expect(seen.at(-1)).toEqual({ url: '/api/notebook', etag: 'W/"f2"', base: token2 })
    expect(third.events.map((event) => event.id)).toEqual([e1.id, e2.id, e3.id])

    // 5. Malformed delta fails closed with InvalidNotebookSnapshotError and keeps prior valid base.
    handler = () =>
      Response.json(
        { delta: 'append', baseCount: 999, events: [] },
        {
          headers: {
            ETag: 'W/"bad"',
            [notebookBaseHeader]: token3,
            [notebookDeltaHeader]: '1',
          },
        },
      )
    await expect(getNotebook('admin-1')).rejects.toBeInstanceOf(InvalidNotebookSnapshotError)

    // 6. Concurrent refreshes: slower older delta completing after newer refresh does not regress cache.
    const slow = Promise.withResolvers<Response>()
    let callNum = 0
    handler = () => {
      callNum += 1
      if (callNum === 1) return slow.promise
      return Response.json(makeSnapshot([e1, e2, e3]), {
        headers: { ETag: 'W/"newer"', [notebookBaseHeader]: token3 },
      })
    }
    const slowRead = getNotebook('admin-1')
    const fastRead = await getNotebook('admin-1')
    expect(fastRead.events).toHaveLength(3)
    slow.resolve(
      Response.json(
        { delta: 'append', baseCount: 3, events: [] },
        {
          headers: {
            ETag: 'W/"older"',
            [notebookBaseHeader]: token2,
            [notebookDeltaHeader]: '1',
          },
        },
      ),
    )
    const slowResult = await slowRead
    expect(slowResult.events).toHaveLength(3)
    handler = () => new Response(null, { status: 304, headers: { ETag: 'W/"newer"' } })
    expect(await getNotebook('admin-1')).toBe(fastRead)
    expect(seen.at(-1)).toEqual({ url: '/api/notebook', etag: 'W/"newer"', base: token3 })

    // 7. Grant change mid-flight rejects in-flight delta with 409 and purges base for new grant.
    const inFlight = Promise.withResolvers<Response>()
    handler = () => inFlight.promise
    const staleDelta = getNotebook('admin-1')
    authorizeLocalGrant('admin-2', account)
    inFlight.resolve(
      Response.json(
        { delta: 'append', baseCount: 3, events: [] },
        {
          headers: {
            ETag: 'W/"stale"',
            [notebookBaseHeader]: token3,
            [notebookDeltaHeader]: '1',
          },
        },
      ),
    )
    await expect(staleDelta).rejects.toMatchObject({ status: 409 })
    expect(await staleDelta.catch((error) => error)).not.toBeInstanceOf(NeonRequestError)

    handler = () =>
      Response.json(makeSnapshot([e1]), {
        headers: { ETag: 'W/"new-grant"', [notebookBaseHeader]: token1 },
      })
    await getNotebook('admin-2')
    expect(seen.at(-1)).toEqual({ url: '/api/notebook', etag: null, base: null })

    // 8. 403 revocation purges both ETag and delta base.
    handler = () => Response.json({ error: 'Forbidden' }, { status: 403 })
    await expect(getNotebook('admin-2')).rejects.toMatchObject({ status: 403 })
    handler = () => Response.json(makeSnapshot([e1]), { headers: { ETag: 'W/"post-403"' } })
    await getNotebook('admin-2')
    expect(seen.at(-1)).toEqual({ url: '/api/notebook', etag: null, base: null })
  } finally {
    restore()
  }
})

test('notebook metrics use encoded lengths and retain comparable baselines across appends', async () => {
  const restore = withMockBrowser()
  const record = vi.spyOn(metrics, 'metric').mockImplementation(() => {})
  const focus = { kind: 'catalog' } as const
  const baseToken = `v1:focus:${digestA}:0:${digestB}`
  const headers = { ETag: 'W/"catalog"', [notebookBaseHeader]: baseToken }
  const append = { delta: 'focus_append', baseCount: 0, events: [], focus }
  const deltaHeaders = { ...headers, [notebookDeltaHeader]: '1' }
  const responses = [
    Response.json(makeSnapshot([], focus), {
      headers: { ...headers, 'Content-Length': '1000', 'Content-Encoding': 'gzip' },
    }),
    Response.json(append, { headers: { ...deltaHeaders, 'Content-Length': '100' } }),
    new Response(null, { status: 304, headers: { 'Content-Length': '1000' } }),
    Response.json(append, { headers: deltaHeaders }),
    Response.json(append, { headers: { ...deltaHeaders, 'Content-Length': '120' } }),
    Response.json(
      { delta: 'focus_replace', events: [], focus },
      { headers: { ...deltaHeaders, 'Content-Length': '300' } },
    ),
    Response.json(append, { headers: { ...deltaHeaders, 'Content-Length': '140' } }),
    Response.json(
      { ...append, baseCount: 99 },
      { headers: { ...deltaHeaders, 'Content-Length': '200' } },
    ),
  ]
  globalThis.fetch = async () => responses.shift()!
  try {
    const { getNotebookView, InvalidNotebookSnapshotError } = await import('../src/neon')
    authorizeLocalGrant('metrics-admin', neonAccountSchema.parse(makeTeacher()))
    for (let i = 0; i < 7; i++) await getNotebookView('metrics-admin', focus)
    await expect(getNotebookView('metrics-admin', focus)).rejects.toBeInstanceOf(
      InvalidNotebookSnapshotError,
    )
    const amounts = (name: Parameters<typeof metrics.metric>[0]) =>
      record.mock.calls.filter(([key]) => key === name).map(([, amount]) => amount ?? 1)
    expect(amounts('notebookFull')).toEqual([1])
    expect(amounts('notebookDelta')).toEqual([1, 1, 1, 1, 1])
    expect(amounts('notebookUnchanged')).toEqual([1])
    expect(amounts('notebookBytes')).toEqual([1000, 100, 120, 300, 140])
    expect(amounts('baselineBytes')).toEqual([1000, 1000])
    expect(amounts('deltaBytes')).toEqual([100, 120])
    expect(amounts('notebookMs')).toHaveLength(7)
    expect(amounts('notebookMs').every((amount) => amount >= 0)).toBe(true)
    expect(responses).toHaveLength(0)
  } finally {
    record.mockRestore()
    restore()
  }
})
