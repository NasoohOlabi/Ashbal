import { IDBFactory, IDBKeyRange, IDBObjectStore } from 'fake-indexeddb'
import { afterEach, beforeEach, expect, test, vi } from 'vitest-runner'
import { makeEvent, projectEvents } from '../shared/ledger'
import { neonSnapshotSchema } from '../shared/neon'
import { offlineAttendanceRecordSchema } from '../shared/offlineAttendance'
import { offlineStudentOperationSchema } from '../shared/offlineStudent'
import { grantStorageKey } from '../src/offlineAccess'
import {
  cacheOfflineRoster,
  readCommittedOverlay,
  getStoredNotebook,
  listPendingAttendance,
  listPendingStudent,
  queueNotebookOperations,
  recordAttendanceOutcomes,
  recordStudentOutcome,
  snapshotKey,
  subscribeOfflineQueue,
  type CommittedNotebook,
} from '../src/offlineAttendanceStore'
import { transaction } from '../src/offlineDatabase'
import { offlineNotebook } from '../src/offlineNotebookData'

const userId = 'synthetic-user'
const studentId = crypto.randomUUID()
const enrollmentId = crypto.randomUUID()
const courseId = crypto.randomUUID()
const date = '2026-12-19'
const mark = (status: 'present' | null) =>
  offlineAttendanceRecordSchema.parse({
    event: makeEvent('Teacher', { kind: 'attendance', studentId, enrollmentId, date, status }),
    expectedEventId: null,
  })
const previous = mark('present').event
const notebook = neonSnapshotSchema.parse({
  teacher: {
    id: crypto.randomUUID(),
    name: 'Teacher',
    role: 'teacher',
    canRead: true,
    canWrite: true,
    expiresAt: null,
  },
  students: [{ kind: 'student', studentId, name: 'Student', active: true, group: '' }],
  courses: [{ id: courseId, name: 'Course', open: true }],
  enrollments: [
    { id: enrollmentId, studentId, courseId, level: '', practical: null, theory: null },
  ],
  events: [previous],
})
const grant = { userId, generation: crypto.randomUUID(), account: notebook.teacher }
const note = () =>
  offlineStudentOperationSchema.parse({
    kind: 'note',
    event: makeEvent('Teacher', {
      kind: 'note',
      studentId,
      date,
      tags: ['reading'],
      text: 'Practice',
    }),
  })

beforeEach(() => {
  vi.stubGlobal('indexedDB', new IDBFactory())
  vi.stubGlobal('IDBKeyRange', IDBKeyRange)
  vi.stubGlobal('window', new EventTarget())
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => (key === grantStorageKey ? JSON.stringify(grant) : null),
    setItem: vi.fn(),
  })
})
afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

async function restore(base?: CommittedNotebook) {
  const key = snapshotKey(userId)
  if (base && (await readCommittedOverlay(userId, base))) return base
  return getStoredNotebook(key, true)
}

test('local appends reuse only the committed base and replay both durable queues in order after restart', async () => {
  const base = await cacheOfflineRoster(userId, notebook)
  const reads = vi.spyOn(IDBObjectStore.prototype, 'get')
  const worker = vi.fn(() => {
    throw new Error('No worker in unit tests')
  })
  vi.stubGlobal('Worker', worker)
  const changes = vi.fn()
  subscribeOfflineQueue(changes)
  const ids = [previous.id]
  const notes = []
  for (let i = 0; i < 10; i++) {
    const next = { ...mark(i % 2 ? 'present' : null), expectedEventId: previous.id }
    const operation = note()
    if (operation.kind !== 'note') throw new Error('Expected note')
    await queueNotebookOperations(userId, [next], [operation])
    expect(changes).toHaveBeenLastCalledWith(base.key)
    ids.push(next.event.id)
    notes.push(operation.event.id)
    const overlay = await readCommittedOverlay(userId, base)
    if (!overlay) throw new Error('Expected a local overlay')
    const [, marks, students] = overlay
    expect(marks.map((item) => item.expectedEventId)).toEqual(ids.slice(0, -1))
    const local = offlineNotebook(base, notebook.teacher, marks, students)
    expect(local.events.map((event) => event.id)).toEqual([...ids, ...notes])
    expect([...projectEvents(local.events).attendanceVersions.values()][0].event.id).toBe(
      next.event.id,
    )
  }
  expect(worker).not.toHaveBeenCalled()
  expect(reads.mock.calls.some(([key]) => key === base.key)).toBe(false)
  expect(base.notebook.events).toEqual([previous])
  const before = await listPendingAttendance(userId)
  const restarted = await restore()
  expect(worker).toHaveBeenCalledTimes(1)
  expect(restarted?.notebook).not.toBe(base.notebook)
  const after = await listPendingAttendance(userId)
  expect(after).toEqual(before)
  const local = offlineNotebook(
    restarted!,
    notebook.teacher,
    after,
    await listPendingStudent(userId),
  )
  expect(local.events.map((event) => event.id)).toEqual([...ids, ...notes])
})

test('replacement with the same event count, grant rotation and eviction all force a disk read', async () => {
  const base = await cacheOfflineRoster(userId, notebook)
  const replacement = await cacheOfflineRoster(userId, { ...notebook, events: [mark(null).event] })
  const reads = vi.spyOn(IDBObjectStore.prototype, 'get')
  expect((await restore(base))?.notebook).toEqual(replacement.notebook)
  expect(reads).toHaveBeenCalledWith(base.key)
  grant.generation = crypto.randomUUID()
  const key = snapshotKey(userId)
  expect(key).not.toBe(base.key)
  expect(await restore(replacement)).toBeNull()
  expect(reads).toHaveBeenCalledWith(key)
  const fresh = await cacheOfflineRoster(userId, notebook)
  await transaction<void>('snapshots', 'readwrite', (store, done) => {
    store.delete(key)
    done()
  })
  expect(await restore(fresh)).toBeNull()
})

test('an aborted write emits no success notification and leaves both queues intact', async () => {
  const base = await cacheOfflineRoster(userId, notebook)
  const changes = vi.fn()
  subscribeOfflineQueue(changes)
  const put = IDBObjectStore.prototype.put
  vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(function (
    this: IDBObjectStore,
    value,
    key,
  ) {
    const request = put.call(this, value, key)
    if (this.name === 'studentPending') this.transaction.abort()
    return request
  })
  await expect(queueNotebookOperations(userId, [mark(null)], [note()])).rejects.toThrow()
  expect(changes).not.toHaveBeenCalled()
  expect(await readCommittedOverlay(userId, base)).toMatchObject([{}, [], []])
})

test('a corrupt or absent catalog revision, or a foreign teacher, cannot authorize reuse', async () => {
  const base = await cacheOfflineRoster(userId, notebook)
  const indexKey = ['views', base.key]
  for (const patch of [{ baseRevision: 'bad' }, { baseRevision: undefined }]) {
    await transaction<void>('snapshots', 'readwrite', (store, done) => {
      const request = store.get(indexKey)
      request.onsuccess = () => {
        store.put({ ...request.result, ...patch }, indexKey)
        done()
      }
    })
    expect(await readCommittedOverlay(userId, base)).toBeNull()
    expect((await restore(base))?.notebook).not.toBe(base.notebook)
  }
  const fresh = await cacheOfflineRoster(userId, notebook)
  expect(
    await readCommittedOverlay(userId, {
      ...fresh,
      notebook: { ...notebook, teacher: { ...notebook.teacher, id: crypto.randomUUID() } },
    }),
  ).toBeNull()
})

test('acknowledgements rotate the base and preserve exact successors, blocked outcomes and external invalidation', async () => {
  const base = await cacheOfflineRoster(userId, notebook)
  const first = mark(null)
  const next = mark('present')
  const operation = note()
  if (operation.kind !== 'note') throw new Error('Expected note')
  const changes = vi.fn()
  subscribeOfflineQueue(changes)
  await queueNotebookOperations(userId, [first, next], [operation], base.key)
  expect((await listPendingAttendance(userId))[0].expectedEventId).toBe(previous.id)
  const current = { eventId: previous.id, status: 'present' as const }
  await recordAttendanceOutcomes(
    userId,
    [{ id: first.event.id, kind: 'unchanged', current }],
    base.key,
  )
  expect(changes).toHaveBeenLastCalledWith(undefined)
  const updated = await restore(base)
  expect(updated?.baseRevision).not.toBe(base.baseRevision)
  const conflict = { id: next.event.id, kind: 'conflict' as const, current }
  await recordAttendanceOutcomes(userId, [conflict], base.key)
  await recordStudentOutcome(
    userId,
    { id: operation.event.id, kind: 'saved', currentWhatsapp: null },
    base.key,
  )
  const after = await restore(base)
  expect(after?.baseRevision).not.toBe(updated?.baseRevision)
  expect(after?.notebook?.events).toEqual([previous, operation.event])
  const successor = mark(null)
  await queueNotebookOperations(userId, [successor], [])
  expect(await listPendingAttendance(userId)).toEqual([
    { ...next, expectedEventId: previous.id, outcome: conflict },
    { ...successor, expectedEventId: next.event.id, outcome: null },
  ])
  window.dispatchEvent(Object.assign(new Event('storage'), { key: 'halaqa-offline-queue-change' }))
  expect(changes).toHaveBeenLastCalledWith()
})
