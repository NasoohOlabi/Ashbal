import { IDBFactory, IDBKeyRange, IDBObjectStore } from 'fake-indexeddb'
import { afterEach, beforeEach, expect, test, vi } from 'vitest-runner'
import { makeEvent, projectEvents } from '../shared/ledger'
import { neonSnapshotSchema } from '../shared/neon'
import { offlineAttendanceRecordSchema } from '../shared/offlineAttendance'
import { offlineStudentOperationSchema } from '../shared/offlineStudent'
import {
  authorizeLocalGrant,
  clearOfflineAccess,
  grantStorageKey,
  localGrant,
  pointsStoragePrefix,
} from '../src/offlineAccess'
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
import { openDatabase, prepareOfflineQueues, transaction } from '../src/offlineDatabase'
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

function storedAccess(initial: unknown) {
  const saved = new Map<string, string>()
  if (initial) saved.set(grantStorageKey, JSON.stringify(initial))
  vi.stubGlobal('localStorage', {
    get length() {
      return saved.size
    },
    key: (index: number) => [...saved.keys()][index] ?? null,
    getItem: (key: string) => saved.get(key) ?? null,
    setItem: (key: string, value: string) => saved.set(key, value),
    removeItem: (key: string) => saved.delete(key),
  })
  return saved
}

function openPreviousBuild() {
  return new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open('halaqa-offline-attendance', 2)
    request.onerror = () => reject(request.error)
    request.onupgradeneeded = () => {
      for (const name of ['pending', 'studentPending', 'snapshots', 'rosters'])
        request.result.createObjectStore(name)
    }
    request.onsuccess = () => resolve(request.result)
  })
}

async function seedPreviousBuild(legacyMark: unknown, legacyNote: unknown, hold = false) {
  const db = await openPreviousBuild()
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(['pending', 'studentPending'], 'readwrite')
    tx.objectStore('pending').put([legacyMark], userId)
    tx.objectStore('studentPending').put([legacyNote], userId)
    tx.oncomplete = () => resolve()
    tx.onabort = () => reject(tx.error)
  })
  if (!hold) db.close()
  return db
}

function rawQueue(store: 'pending' | 'studentPending', key: IDBValidKey) {
  return transaction<unknown>(store, 'readonly', (rows, done) => {
    const request = rows.get(key)
    request.onsuccess = () => done(request.result)
  })
}

test('a replacement writer cannot see or settle legacy work and the original writer can recover it', async () => {
  const saved = storedAccess(grant)
  const pointsKey = pointsStoragePrefix + grant.generation + ':pending'
  saved.set(pointsKey, '[]')
  const legacyMark = { ...mark('present'), outcome: null }
  const legacyNote = { operation: note(), outcome: null }
  if (legacyNote.operation.kind !== 'note') throw new Error('Expected note')
  await seedPreviousBuild(legacyMark, legacyNote)
  const staleKey = snapshotKey(userId)
  authorizeLocalGrant(userId, { ...grant.account, name: 'Updated name' })
  expect(snapshotKey(userId)).toBe(staleKey)
  expect(saved.has(pointsKey)).toBe(true)

  // The old build had no owner record. Rotate before the first queue read.
  const replacement = { ...grant.account, id: crypto.randomUUID(), role: 'administrator' as const }
  authorizeLocalGrant(userId, replacement)
  expect(saved.has(pointsKey)).toBe(false)
  expect(await Promise.all([listPendingAttendance(userId), listPendingStudent(userId)])).toEqual([
    [],
    [],
  ])
  expect(await rawQueue('pending', userId)).toBeUndefined()
  expect(await rawQueue('studentPending', userId)).toBeUndefined()
  await expect(openPreviousBuild()).rejects.toMatchObject({ name: 'VersionError' })
  await recordAttendanceOutcomes(
    userId,
    [{ id: legacyMark.event.id, kind: 'saved', current: null }],
    staleKey,
  )
  await recordStudentOutcome(
    userId,
    { id: legacyNote.operation.event.id, kind: 'saved', currentWhatsapp: null },
    staleKey,
  )
  const ownMark = mark(null)
  const ownNote = note()
  await queueNotebookOperations(userId, [ownMark], [ownNote])
  await clearOfflineAccess()
  expect(await listPendingAttendance(userId)).toEqual([])
  expect(await listPendingStudent(userId)).toEqual([])
  await expect(queueNotebookOperations(userId, [mark(null)], [])).rejects.toThrow('access changed')
  authorizeLocalGrant(userId, grant.account)
  expect(localGrant(userId)?.generation).not.toBe(grant.generation)
  expect(await listPendingAttendance(userId)).toEqual([legacyMark])
  expect(await listPendingStudent(userId)).toEqual([legacyNote])
  authorizeLocalGrant(userId, replacement)
  expect(await listPendingAttendance(userId)).toEqual([{ ...ownMark, outcome: null }])
  expect(await listPendingStudent(userId)).toEqual([{ operation: ownNote, outcome: null }])
})

test.each(['missing', 'student', 'contradictory'] as const)(
  'an upgrade preserves ambiguous raw queues without assigning them to a new login (%s owner)',
  async (source) => {
    const saved = storedAccess(
      source === 'missing'
        ? null
        : source === 'student'
          ? { ...grant, account: { ...grant.account, role: 'student', canWrite: false } }
          : grant,
    )
    if (source === 'contradictory')
      saved.set(
        'halaqa-offline-access',
        JSON.stringify({
          userId,
          actor: 'Other',
          expires: null,
          teacher: { ...grant.account, id: crypto.randomUUID() },
        }),
      )
    const pending = { ...mark('present'), outcome: null }
    const student = { operation: note(), outcome: null }
    await seedPreviousBuild(pending, student)
    await prepareOfflineQueues()
    authorizeLocalGrant(userId, grant.account)
    expect(await listPendingAttendance(userId)).toEqual([])
    expect(await listPendingStudent(userId)).toEqual([])
    expect(await rawQueue('pending', ['unassigned', userId])).toEqual([pending])
    expect(await rawQueue('studentPending', ['unassigned', userId])).toEqual([student])
    expect(await rawQueue('pending', userId)).toBeUndefined()
    expect(await rawQueue('studentPending', userId)).toBeUndefined()
    await expect(openPreviousBuild()).rejects.toMatchObject({ name: 'VersionError' })
  },
)

test('a blocked upgrade is retryable after closing the old tab and releases upgraded connections', async () => {
  storedAccess(grant)
  const pending = { ...mark('present'), outcome: null }
  const old = await seedPreviousBuild(pending, { operation: note(), outcome: null }, true)
  const versionChanged = vi.fn()
  old.onversionchange = versionChanged
  await expect(prepareOfflineQueues()).rejects.toThrow('blocked')
  expect(versionChanged).toHaveBeenCalledOnce()
  old.close()
  await prepareOfflineQueues()
  expect(await listPendingAttendance(userId)).toEqual([pending])
  const live = await openDatabase()
  expect(live.version).toBe(3)
  await new Promise<void>((resolve, reject) => {
    const future = indexedDB.open('halaqa-offline-attendance', 4)
    future.onblocked = () => reject(new Error('The previous connection is still open'))
    future.onsuccess = () => {
      future.result.close()
      resolve()
    }
    future.onerror = () => reject(future.error)
  })
})

test('a sign-out during a blocked upgrade protects existing rows without keeping a second login record', async () => {
  const saved = storedAccess(grant)
  const pending = { ...mark('present'), outcome: null }
  const student = { operation: note(), outcome: null }
  const old = await seedPreviousBuild(pending, student, true)
  await expect(prepareOfflineQueues()).rejects.toThrow('blocked')
  await clearOfflineAccess()
  expect([...saved]).toEqual([])

  // An old tab may still append after the old grant was retired. Do not mix
  // those rows with the two queues protected under the pre-upgrade writer.
  const lateMark = { ...mark(null), outcome: null }
  const lateNote = { operation: note(), outcome: null }
  await new Promise<void>((resolve, reject) => {
    const tx = old.transaction(['pending', 'studentPending'], 'readwrite')
    tx.objectStore('pending').add([lateMark], userId)
    tx.objectStore('studentPending').add([lateNote], userId)
    tx.oncomplete = () => resolve()
    tx.onabort = () => reject(tx.error)
  })
  old.close()
  await prepareOfflineQueues()
  expect([...saved]).toEqual([])
  authorizeLocalGrant(userId, grant.account)
  expect(JSON.parse(saved.get(grantStorageKey) ?? 'null')).not.toHaveProperty('queuesUnverified')
  expect(await listPendingAttendance(userId)).toEqual([pending])
  expect(await listPendingStudent(userId)).toEqual([student])
  expect(await rawQueue('pending', ['unassigned', userId])).toEqual([lateMark])
  expect(await rawQueue('studentPending', ['unassigned', userId])).toEqual([lateNote])
  await clearOfflineAccess()
  expect([...saved]).toEqual([])
})

test.each(['pending', 'studentPending', 'both'] as const)(
  'an initially empty %s store cannot attribute a later v2 append to either writer',
  async (empty) => {
    const saved = storedAccess(grant)
    const old = await openPreviousBuild()
    const first = { ...mark('present'), outcome: null }
    const noteA = { operation: note(), outcome: null }
    if (empty !== 'both') {
      const store = empty === 'pending' ? 'studentPending' : 'pending'
      old
        .transaction(store, 'readwrite')
        .objectStore(store)
        .put([store === 'pending' ? first : noteA], userId)
    }

    // Both the direct storage path and the sign-in path must protect the
    // absence of an edit before the original account leaves.
    await expect(openDatabase()).rejects.toThrow('blocked')
    await clearOfflineAccess()
    expect([...saved]).toEqual([])
    const replacement = { ...grant.account, id: crypto.randomUUID() }
    saved.set(
      grantStorageKey,
      JSON.stringify({ ...grant, account: replacement, generation: crypto.randomUUID() }),
    )
    const late = { ...mark(null), outcome: null }
    const noteB = { operation: note(), outcome: null }
    await new Promise<void>((resolve, reject) => {
      const tx = old.transaction(['pending', 'studentPending'], 'readwrite')
      if (empty !== 'studentPending') tx.objectStore('pending').add([late], userId)
      if (empty !== 'pending') tx.objectStore('studentPending').add([noteB], userId)
      tx.oncomplete = () => resolve()
      tx.onabort = () => reject(tx.error)
    })
    old.close()
    await prepareOfflineQueues()
    expect(await listPendingAttendance(userId)).toEqual([])
    expect(await listPendingStudent(userId)).toEqual([])
    authorizeLocalGrant(userId, grant.account)
    expect(await listPendingAttendance(userId)).toEqual(empty === 'studentPending' ? [first] : [])
    expect(await listPendingStudent(userId)).toEqual(empty === 'pending' ? [noteA] : [])
    if (empty !== 'studentPending')
      expect(await rawQueue('pending', ['unassigned', userId])).toEqual([late])
    if (empty !== 'pending')
      expect(await rawQueue('studentPending', ['unassigned', userId])).toEqual([noteB])
    expect(await rawQueue('pending', ['v3-queues-checked'])).toBeUndefined()
  },
)

test('a grant issued without notebook storage does not prove ownership of v2 edits in a fresh document', async () => {
  const saved = storedAccess(grant)
  const prior = indexedDB
  const markA = { ...mark('present'), outcome: null }
  const noteA = { operation: note(), outcome: null }
  await seedPreviousBuild(markA, noteA)
  vi.stubGlobal('indexedDB', undefined)
  await prepareOfflineQueues()
  authorizeLocalGrant(userId, { ...grant.account, id: crypto.randomUUID() })
  expect([...saved.keys()]).toEqual([grantStorageKey])
  expect(JSON.parse(saved.get(grantStorageKey) ?? 'null')).toHaveProperty('queuesUnverified', true)
  vi.stubGlobal('indexedDB', prior)
  await prepareOfflineQueues()
  expect(await listPendingAttendance(userId)).toEqual([])
  expect(await listPendingStudent(userId)).toEqual([])
  expect(await rawQueue('pending', ['unassigned', userId])).toEqual([markA])
  expect(await rawQueue('studentPending', ['unassigned', userId])).toEqual([noteA])
  await clearOfflineAccess()
  expect([...saved]).toEqual([])
})

test('a malformed worker sequence falls back to the full saved notebook without publishing its prefix', async () => {
  const base = await cacheOfflineRoster(userId, notebook)
  const stop = vi.fn()
  vi.stubGlobal(
    'Worker',
    class {
      onmessage?: (event: MessageEvent) => void
      terminate = stop
      postMessage() {
        this.onmessage?.(
          new MessageEvent('message', {
            data: { kind: 'batch', offset: 1, items: [mark(null).event] },
          }),
        )
      }
    },
  )
  expect((await getStoredNotebook(base.key, true))?.notebook).toEqual(notebook)
  expect(stop).toHaveBeenCalledOnce()
})

test('cancelling a worker read terminates it without starting a second main thread read', async () => {
  const base = await cacheOfflineRoster(userId, notebook)
  const controller = new AbortController()
  const stop = vi.fn()
  const reads = vi.spyOn(IDBObjectStore.prototype, 'get')
  vi.stubGlobal(
    'Worker',
    class {
      terminate = stop
      postMessage() {
        controller.abort()
      }
    },
  )
  expect(await getStoredNotebook(base.key, true, controller.signal)).toBeNull()
  expect(stop).toHaveBeenCalledOnce()
  expect(reads).not.toHaveBeenCalled()
})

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
