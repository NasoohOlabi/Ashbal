import { expect, test } from 'vitest-runner'
import { makeEvent, projectEvents } from '../shared/ledger'
import { courseSchema, enrollmentSchema, neonAdminBoardSchema } from '../shared/neon'
import { workspaceChangeSchema } from '../shared/workspaceEdits'
import {
  followAcceptedEdits,
  prepareEdit,
  settleEdit,
  type WorkspaceEntry,
} from '../src/workspaceJournal'
import { projectBoard, projectCatalog, projectWorkspaceEvents } from '../src/workspaceProjection'
import { catalogEdit } from '../src/accountRequest'
import { projectRecord } from '../src/memorizationModel'

const id = () => crypto.randomUUID()
const courseId = id()
const enrollmentId = id()
const studentId = id()
const course = courseSchema.parse({ id: courseId, name: 'Winter', revision: '7' })
const enrollment = enrollmentSchema.parse({
  id: enrollmentId,
  studentId,
  courseId,
  level: 'A',
  practical: 90,
  theory: 80,
  revision: '12',
})
const base = { courses: [course], roster: [], enrollments: [enrollment] }
const student = {
  studentId,
  firstName: 'Local',
  lastName: 'Learner',
  group: 'Weekend',
  active: true,
  teacherId: null,
}
const attendance = { date: '2026-10-12', id: id(), clientTime: '2026-10-12T10:02:00.000Z' }

test('one local add-and-mark projects a student, membership and Present mark exactly once', () => {
  const change = prepareEdit(
    {
      path: '/api/admin/students/attendance',
      body: { student, enrollment: { id: enrollmentId, courseId }, attendance },
    },
    { create: true },
  )
  const initial = { courses: [course], roster: [], enrollments: [] }
  const catalog = projectCatalog(initial, [change])
  expect(catalog.roster.map((row) => row.name)).toEqual(['Local Learner'])
  expect(catalog.enrollments).toMatchObject([{ id: enrollmentId, studentId, active: true }])
  expect(projectCatalog(catalog, [change])).toEqual(catalog)
  const board = neonAdminBoardSchema.parse({ students: [], teachers: [], accounts: [] })
  expect(projectBoard(board, [change])?.students).toMatchObject([{ studentId, firstName: 'Local' }])
  const events = projectWorkspaceEvents([], [change], 'Teacher')
  expect(events).toHaveLength(1)
  expect(projectWorkspaceEvents(events, [change], 'Teacher')).toEqual(events)
  expect(projectEvents(events).attendance[0].value).toMatchObject({
    studentId,
    enrollmentId,
    status: 'present',
  })
  expect(board.students).toEqual([])
  expect(initial.roster).toEqual([])
})

test('local reversal appends to confirmed sequence and disappears on a rejected change', () => {
  const mark = makeEvent('Staff', {
    kind: 'attendance',
    studentId,
    enrollmentId,
    date: attendance.date,
    status: 'absent',
  })
  const correction = makeEvent('Staff', {
    kind: 'reversal',
    targetId: mark.id,
    reason: 'Wrong day',
  })
  const edit = prepareEdit({ path: '/api/events/correct', body: { events: [correction] } })
  const projected = projectWorkspaceEvents([mark], [edit], 'Staff')
  expect(projected).toEqual([mark, correction])
  expect(projectEvents(projected).attendance).toEqual([])
  settleEdit([edit], edit.id, { failure: { status: 409 } })
  expect(projectWorkspaceEvents([mark], [edit], 'Staff')).toEqual([mark])
  expect(
    workspaceChangeSchema.safeParse({ path: '/api/events/correct', body: { events: [mark] } })
      .success,
  ).toBe(false)
})

test('withdrawal and receipt edits preserve other grades, assignment and received dates', () => {
  const receipt = prepareEdit(
    {
      path: '/api/admin/enrollments/materials',
      body: { id: enrollmentId, item: 'folder', received: true },
    },
    { base: '12' },
  )
  const withdraw = prepareEdit(
    {
      path: '/api/admin/enrollments/assignment',
      body: { kind: 'edit', id: enrollmentId, courseId, active: false },
    },
    { base: '12' },
  )
  const {
    enrollments: [saved],
  } = projectCatalog(base, [receipt, withdraw])
  expect(saved).toMatchObject({
    ...enrollment,
    active: false,
    folderReceivedOn: receipt.receivedOn,
  })
  expect(enrollment.active).toBe(true)
  expect(receipt.receivedOn).toMatch(/^\d{4}-\d{2}-\d{2}$/)
  expect(enrollment.folderReceivedOn).toBeNull()
})

test('success advances only matching rows, including in a multi-student edit', () => {
  const first = prepareEdit(
    {
      path: '/api/admin/enrollments/assignment',
      body: { kind: 'edit', id: enrollmentId, courseId, level: 'B' },
    },
    { base: '12' },
  )
  const multiple = prepareEdit(
    {
      path: '/api/admin/enrollments/assignment',
      body: { kind: 'group', ids: [id(), enrollmentId], courseId, teacherId: id() },
    },
    { base: '5,12' },
  )
  const other = prepareEdit(first.change, { base: '13' })
  const entries = [first, multiple, other]
  const { id: original, time } = multiple
  settleEdit(entries, first.id, { revision: '14' })
  expect(multiple).toMatchObject({ base: '5,14', id: original, time, state: 'pending' })
  expect(other.base).toBe('13')
  settleEdit(entries, first.id, { revision: '17' })
  expect(multiple.base).toBe('5,14')
  settleEdit(entries, multiple.id, { failure: { status: 409 } })
  expect(multiple.state).toBe('review')
  expect(other.state).toBe('review')
  expect(projectCatalog(base, entries).enrollments[0].level).toBe('B')
})

test('validation failure stops transitive dependents while leaving independent work and retry IDs intact', () => {
  const second = id()
  const single = (target: string) =>
    prepareEdit(
      {
        path: '/api/admin/enrollments/assignment',
        body: { kind: 'edit', id: target, courseId, level: 'B' },
      },
      { base: '12' },
    )
  const first = single(enrollmentId)
  const group = prepareEdit(
    {
      path: '/api/admin/enrollments/assignment',
      body: { kind: 'group', ids: [enrollmentId, second], courseId, teacherId: id() },
    },
    { base: '12,12' },
  )
  const last = single(second)
  const independent = single(id())
  const entries = [first, group, last, independent]
  const identities = () => entries.map(({ id, time, change }) => ({ id, time, change }))
  const original = structuredClone(identities())
  expect(() => settleEdit(entries, first.id, { failure: { status: 403 } })).toThrow()
  expect(entries.every(({ state }) => state === 'pending')).toBe(true)
  settleEdit(entries, first.id, { failure: { status: 422 } })
  expect(entries.map(({ state }) => state)).toEqual(['review', 'review', 'review', 'pending'])
  expect(first.failure?.status).toBe(422)
  expect(identities()).toEqual(original)
  settleEdit(entries, first.id, { revision: '13' })
  expect(entries.map(({ state }) => state)).toEqual(['review', 'review', 'review', 'pending'])
})

test('a bulk change retains existing revisions while waiting for two local enrollments', () => {
  const ids = [id(), id()]
  const local = ids.map((newId) =>
    prepareEdit(
      {
        path: '/api/admin/enrollments/membership',
        body: { id: newId, studentId: id(), courseId, active: true },
      },
      { create: true },
    ),
  )
  const body = {
    kind: 'group' as const,
    ids: [ids[1], enrollmentId, ids[0]],
    courseId,
    teacherId: id(),
  }
  const assignment = prepareEdit(
    { path: '/api/admin/enrollments/assignment', body },
    catalogEdit(body, [enrollment]),
  )
  const entries = [...local, assignment]
  expect(assignment.partialBase).toEqual([null, '12', null])
  settleEdit(entries, local[0].id, { revision: '30' })
  expect(assignment.partialBase).toEqual([null, '12', '30'])
  settleEdit(entries, local[1].id, { revision: '31' })
  expect(assignment.base).toBe('31,12,30')
  expect(assignment.partialBase).toBeUndefined()
})

test('the same ID on different record types never advances an unrelated base', () => {
  const close = prepareEdit(
    {
      path: '/api/admin/courses/status',
      body: { id: enrollmentId, open: false },
    },
    { base: '12' },
  )
  const material = prepareEdit(
    {
      path: '/api/admin/enrollments/materials',
      body: { id: enrollmentId, item: 'folder', received: true },
    },
    { base: '12' },
  )
  settleEdit([close, material], close.id, { revision: '14' })
  expect(material.base).toBe('12')
})

test('the first edit after creating a course uses its acknowledged version before readback', () => {
  const create = prepareEdit(
    { path: '/api/admin/courses', body: { id: courseId, name: 'New' } },
    { create: true },
  )
  const entries: WorkspaceEntry[] = [create]
  settleEdit(entries, create.id, { revision: '20' })
  const close = prepareEdit({
    path: '/api/admin/courses/status',
    body: { id: courseId, open: false },
  })
  followAcceptedEdits(entries, close)
  entries.push(close)
  expect(close.base).toBe('20')
  expect(projectCatalog({ ...base, courses: [] }, entries).courses).toMatchObject([
    { id: courseId, open: false },
  ])
  create.remaining = []
  expect(projectCatalog(base, entries).courses[0].name).toBe('Winter')
})

test('a shared memorization page keeps separate course credits and pending ids until server readback', () => {
  const record = {
    id: id(),
    studentId,
    fromPage: 592,
    toPage: 592,
    enrollmentId,
    memorizedOn: attendance.date,
  }
  const partial = projectRecord(
    { pages: [], partials: [], enrollments: [] },
    { ...record, surah: 87 },
  )
  expect(partial.pages).toEqual([])
  expect(partial.partials[0].parts).toEqual([
    { surah: 87, enrollmentId, memorizedOn: attendance.date },
  ])
  const complete = projectRecord(partial, { ...record, id: id(), enrollmentId: null })
  expect(complete.partials).toEqual([])
  expect(complete.pages[0]).toMatchObject({ page: 592, enrollmentId: null })
  expect(complete.pages[0].parts?.find((item) => item.surah === 87)?.enrollmentId).toBe(
    enrollmentId,
  )
  expect(complete.pages[0].id).toMatch(/^pending:/)
  expect(projectRecord(complete, record)).toEqual(complete)
})

test('the journal refuses untyped requests, account grants, and unexpected profile fields', () => {
  for (const change of [
    { path: '/api/admin/accounts/grant', body: { role: 'administrator' } },
    { path: '/api/auth/update-user', body: { name: 'Example' } },
    {
      path: '/api/me/profile',
      body: { name: 'Example', previousName: 'Old', role: 'administrator' },
    },
    { path: '/api/admin/courses', body: { name: 'Example', id: 'invalid' } },
    {
      path: '/api/memorization/record',
      body: {
        id: id(),
        studentId,
        fromPage: 604,
        toPage: 1,
        memorizedOn: attendance.date,
        enrollmentId,
      },
    },
  ])
    expect(workspaceChangeSchema.safeParse(change).success).toBe(false)
})
