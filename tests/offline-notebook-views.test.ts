import { expect, test } from 'vitest-runner'
import { makeEvent, projectEvents } from '../shared/ledger'
import { compactSummary, notebookSummarySchema, summaryAttendance } from '../src/notebookSummary'
import {
  applyNotebookDelta,
  storedFocus,
  notebookViewSchema,
  type NotebookFocus,
  type NotebookView,
} from '../src/notebookDelta'
import { parseStoredNotebook } from '../src/offlineAttendanceStore'
import {
  recordViewEvent,
  rememberView,
  savedView,
  savedViewsSchema,
  selectView,
  type SavedViews,
} from '../src/offlineNotebookViews'

const course = '40000000-0000-4000-8000-000000000001'
const student = '20000000-0000-4000-8000-000000000001'
const enrollmentId = '30000000-0000-4000-8000-000000000001'
const otherId = '50000000-0000-4000-8000-000000000001'
const date = '2026-12-19'
const session = { kind: 'session', course, date } as const
const view = notebookViewSchema.parse({
  teacher: {
    role: 'teacher',
    id: '10000000-0000-4000-8000-000000000001',
    name: 'Teacher',
    canRead: true,
    canWrite: true,
    expiresAt: null,
    invitationProfile: { verifiedPhone: null, phone: null, requiresSetup: false },
  },
  students: [{ kind: 'student', studentId: student, name: 'Student', active: true, group: '' }],
  courses: [{ id: course, name: 'Practice', open: true, globalDefault: true }],
  enrollments: [
    {
      id: enrollmentId,
      courseId: course,
      studentId: student,
      level: '',
      practical: null,
      theory: null,
    },
  ],
  events: [],
  focus: { kind: 'session', recordedEnrollmentIds: [] },
})

function reopen(
  saved: SavedViews,
  request: NotebookFocus,
  page: NotebookView,
  preference?: string,
) {
  const selected = selectView(saved, request, preference)
  if (!selected) return
  return savedView(saved, selected, {
    scope: selected.scope,
    focus: page.focus,
    events: page.events,
  })
}

test('a large restore yields to other tasks and validates every event in storage order', async () => {
  const mark = makeEvent('Teacher', {
    kind: 'attendance',
    studentId: student,
    enrollmentId,
    date,
    status: 'excused',
  })
  const events = Array.from({ length: 10_000 }, (_, i) => ({
    ...mark,
    id: crypto.randomUUID(),
    actor: ` Teacher ${i} `,
  }))
  const channel = new MessageChannel()
  try {
    const restored = parseStoredNotebook({ notebook: { ...view, events } })
    const interaction = new Promise<string>((resolve) => {
      channel.port1.onmessage = () => resolve('interactive')
      channel.port2.postMessage(null)
    })
    expect(await Promise.race([restored, interaction])).toBe('interactive')
    const parsed = (await restored)?.notebook?.events
    expect(parsed?.map(({ id }) => id)).toEqual(events.map(({ id }) => id))
    expect(parsed?.every(({ actor }, i) => actor === `Teacher ${i}`)).toBe(true)
  } finally {
    channel.port1.close()
    channel.port2.close()
  }
})

test('a malformed last event rejects the entire notebook even with a usable legacy roster', async () => {
  const legacy = { students: [], courses: [], attendance: [], notes: [] }
  expect(await parseStoredNotebook(legacy)).toEqual(legacy)
  const note = makeEvent('Teacher', {
    kind: 'note',
    studentId: student,
    date,
    tags: ['reading'],
    text: 'Practice',
  })
  const events = [...Array(10_000).fill(note), { ...note, payload: { kind: 'invalid' } }]
  expect(await parseStoredNotebook({ ...legacy, notebook: { ...view, events } })).toBeNull()
})

test('partial snapshots are scoped to the exact course and date and omit invitation data', () => {
  const saved = rememberView(null, session, view)
  expect(saved.catalog.teacher).not.toHaveProperty('invitationProfile')
  expect(saved.catalog).not.toHaveProperty('events')
  expect(reopen(saved, session, view)?.focus).toEqual(view.focus)
  expect(selectView(saved, { ...session, date: '2026-12-18' })).toBeUndefined()
  expect(selectView(saved, { ...session, course: otherId })).toBeUndefined()
  expect(selectView(saved, { ...session, course: '' })).toBeUndefined()
  expect(reopen(saved, { ...session, course: '' }, view, '')?.focus).toEqual(view.focus)
  expect(reopen(saved, { kind: 'catalog' }, view)?.events).toEqual([])
  const wrongDay = { ...session, date: '2026-12-18' }
  expect(savedView(saved, saved.slices[0], { ...view, scope: wrongDay })).toBeUndefined()
  expect(savedView(saved, saved.slices[0], undefined)).toBeUndefined()
})

test('a summary retains decoded marks and note counts across an IndexedDB clone', () => {
  const scope = { kind: 'summary', course } as const
  const summary = notebookViewSchema.parse({
    ...view,
    focus: {
      kind: 'summary',
      summary: {
        students: [student],
        enrollments: [enrollmentId],
        dates: [date],
        marks: [[0, 0, [0]]],
        receivedMinutes: [[123]],
        notes: [[0, 2]],
      },
    },
  })
  const saved = savedViewsSchema.parse(structuredClone(rememberView(null, scope, summary)))
  expect(saved.slices[0]).not.toHaveProperty('focus')
  expect(selectView(saved, { kind: 'register' })).toBeUndefined()
  expect(reopen(saved, { kind: 'register' }, summary, course)?.focus).toEqual(summary.focus)
  const noDefault = {
    ...saved,
    catalog: {
      ...saved.catalog,
      courses: saved.catalog.courses.map((entry) => ({ ...entry, globalDefault: false })),
    },
  }
  expect(selectView(noDefault, { kind: 'register' }, '')?.scope).toEqual(scope)
  expect(selectView(noDefault, { kind: 'register' })).toBeUndefined()
  const page = structuredClone({ scope, focus: summary.focus, events: summary.events })
  const projection = savedView(saved, saved.slices[0], page)?.focus
  expect(projection).toEqual(summary.focus)
  if (projection?.kind !== 'summary') throw new Error('Expected a summary')
  const change = makeEvent('Teacher', {
    kind: 'attendance',
    studentId: student,
    enrollmentId,
    date,
    status: 'excused',
  })
  const clear = makeEvent('Teacher', {
    kind: 'attendance',
    studentId: student,
    enrollmentId,
    date,
    status: null,
  })
  const merged = (events: typeof view.events) =>
    summaryAttendance(projection.summary, projectEvents(events).attendanceVersions)
  expect(merged([change]).map((row) => row.value.status)).toEqual(['excused'])
  expect(merged([change, clear])).toEqual([])
  expect(savedView(saved, saved.slices[0], { ...page, focus: view.focus })).toBeUndefined()
})

test('focused register updates survive a validated round trip without expanding marks on disk', () => {
  const scope = { kind: 'register' } as const
  const summary = {
    dates: [date, '2026-12-20'],
    students: [student],
    enrollments: [enrollmentId],
    marks: [
      [0, 0, [0, 5]],
      [0, null, [1]],
    ],
    receivedMinutes: [[0, 100], [-1]],
    notes: [[0, 3]],
  }
  const focus = { kind: 'register', summary }
  const updated = applyNotebookDelta(view, { delta: 'focus_replace', events: [], focus })
  const saved = rememberView(null, scope, updated)
  const page = structuredClone({ scope, focus: storedFocus(updated.focus), events: [] })
  expect(page.focus).toEqual(focus)
  const restored = savedView(saved, saved.slices[0], page)
  expect(restored?.focus).toEqual(updated.focus)
  if (restored?.focus?.kind !== 'register') throw new Error('Expected the register')
  expect(
    restored.focus.summary.attendance.map(({ value, receivedAtMinute }) => [
      value.status,
      receivedAtMinute,
    ]),
  ).toEqual([
    ['present', 0],
    ['excused', 100],
    ['absent', -1],
  ])
  expect(restored.focus.summary.noteCounts.get(student)).toBe(3)
  const corrupt = { ...focus, summary: { ...summary, marks: [[0, 0, [6]]] } }
  expect(savedView(saved, saved.slices[0], { ...page, focus: corrupt })).toBeUndefined()
  expect(() =>
    applyNotebookDelta(view, { delta: 'focus_replace', events: [], focus: corrupt }),
  ).toThrow()
})

test('packed marks and minutes validate every number and isolate the saved copy', () => {
  const values = [0, 2]
  const minutes = [-144_000_000_000, 144_000_000_000]
  const summary = {
    dates: [date],
    students: [student],
    enrollments: [enrollmentId],
    marks: [[0, 0, values]],
    receivedMinutes: [minutes],
    notes: [],
  }
  const parsed = notebookSummarySchema.parse(summary)
  const expected = structuredClone(summary)
  values[0] = 1
  minutes[0] = 0
  expect(compactSummary(parsed)).toEqual(expected)
  const invalid = [[0, '1'], [0, null], [0, 0.5], [0, Infinity], [0, NaN], new Array(2), '01']
  for (const entries of [...invalid, [0, -1], [0, 3]]) {
    expect(notebookSummarySchema.safeParse({ ...summary, marks: [[0, 0, entries]] }).success).toBe(
      false,
    )
  }
  for (const entries of [...invalid, [0, -144_000_000_001], [0, 144_000_000_001], [0]]) {
    expect(
      notebookSummarySchema.safeParse({ ...summary, receivedMinutes: [entries] }).success,
    ).toBe(false)
  }
})

test('recent views replace duplicates and evict only within their own kind', () => {
  const history = { kind: 'history', student, course, before: '100' } as const
  let saved = rememberView(null, history, {
    ...view,
    focus: { kind: 'history', reversedIds: [], nextBefore: null },
  })
  for (const day of [10, 11, 12, 13, 10, 14]) {
    saved = rememberView(saved, { ...session, date: `2026-12-${day}` }, view)
  }
  expect(saved.slices).toHaveLength(5)
  expect(selectView(saved, { ...session, date: '2026-12-10' })).toBeDefined()
  expect(selectView(saved, { ...session, date: '2026-12-11' })).toBeUndefined()
  expect(selectView(saved, history)).toBeDefined()
  expect(selectView(saved, { ...history, before: '' })).toBeUndefined()
  expect(selectView(saved, { ...history, student: '' })).toBeUndefined()
})

test('a committed local event survives loss of the next read and only updates relevant views once', () => {
  const mark = makeEvent('Teacher', {
    kind: 'attendance',
    studentId: student,
    enrollmentId,
    date,
    status: 'excused',
  })
  const note = makeEvent('Teacher', {
    kind: 'note',
    studentId: student,
    date,
    tags: ['revision'],
    text: 'Practice',
  })
  const profile = { kind: 'student', student } as const
  const other = { ...profile, student: otherId }
  const earlier = { ...session, date: '2026-12-18' }
  const profileView: NotebookView = { ...view, focus: { kind: 'student' } }
  let saved = rememberView(null, session, view)
  saved = rememberView(saved, earlier, view)
  saved = rememberView(saved, profile, profileView)
  saved = rememberView(saved, other, profileView)
  for (const event of [mark, note, mark, note]) recordViewEvent(saved, event)
  const events = (scope: NotebookFocus) =>
    reopen(saved, scope, scope.kind === 'student' ? profileView : view)?.events
  expect(events(session)).toEqual([mark])
  expect(events(earlier)).toEqual([])
  expect(events(profile)).toEqual([mark, note])
  expect(events(other)).toEqual([])
  expect(reopen(saved, session, { ...view, events: [mark] })?.events).toEqual([mark])
})
