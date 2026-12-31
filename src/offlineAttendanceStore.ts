import { readBatchedSnapshot } from '@nasooholabi/sanad-core/indexeddb'
import { z } from 'zod'
import { notebookDocument, openDatabase, readSnapshot, transaction } from './offlineDatabase'
import { attendanceScopeKey, makeEvent, projectEvents, statusSchema } from '../shared/ledger'
import { neonSnapshotSchema, type NeonSnapshot } from '../shared/neon'
import {
  offlineProfileOperationSchema,
  offlineStudentOperationSchema,
  offlineStudentOutcomeSchema,
  profileFields,
  type EditableProfile,
  type ProfileField,
} from '../shared/offlineStudent'
import {
  offlineAttendanceOutcomeSchema,
  offlineAttendanceRecordSchema,
  offlineAttendanceResponseSchema,
} from '../shared/offlineAttendance'
import { localGrant } from './offlineAccess'
import { queueLease } from './offlineQueueOwner'
import { applyStudentProfile } from './offlineNotebookData'
import {
  notebookScopeSchema,
  storedFocus,
  type NotebookFocus,
  type NotebookView,
} from './notebookDelta'
import {
  recordViewEvent,
  rememberView,
  savedView,
  savedViewsSchema,
  scopeKey,
  selectView,
  type SavedViews,
} from './offlineNotebookViews'

export function snapshotKey(userId: string) {
  const grant = localGrant(userId)
  return grant ? JSON.stringify([userId, grant.generation]) : userId
}

const revisionSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('unknown') }),
  z.object({
    kind: z.literal('confirmed'),
    eventId: z.uuid().nullable(),
    status: statusSchema.nullable(),
  }),
])
export const preparedRosterSchema = z.object({
  courseId: z.uuid(),
  courseName: z.string(),
  date: z.iso.date(),
  students: z.array(
    z.object({
      studentId: z.uuid(),
      enrollmentId: z.uuid(),
      name: z.string(),
      group: z.string(),
      groupName: z.string().optional(),
      level: z.string(),
      revision: revisionSchema,
    }),
  ),
})
export type PreparedRoster = z.infer<typeof preparedRosterSchema>

export const syncResponseSchema = offlineAttendanceResponseSchema
export type AttendanceOutcome = z.infer<typeof offlineAttendanceOutcomeSchema>
const pendingSchema = offlineAttendanceRecordSchema.extend({
  outcome: offlineAttendanceOutcomeSchema.nullable(),
})
export type PendingAttendance = z.infer<typeof pendingSchema>

function writableQueue(userId: string, scope: string) {
  const lease = queueLease(userId)
  if (!lease || snapshotKey(userId) !== scope) throw new Error('Your access changed.')
  return lease
}

const queueChangeEvent = 'halaqa-offline-queue-change'

function notifyQueueChanged(appendKey?: string) {
  window.dispatchEvent(new CustomEvent(queueChangeEvent, { detail: appendKey }))
  try {
    localStorage.setItem(queueChangeEvent, crypto.randomUUID())
  } catch {
    // The committed change is still visible in this tab.
  }
}

export function subscribeOfflineQueue(refresh: (appendKey?: string) => void) {
  const onChange = (event: Event) =>
    refresh(
      event instanceof CustomEvent && typeof event.detail === 'string' ? event.detail : undefined,
    )
  const onStorage = (event: StorageEvent) => {
    if (event.key === queueChangeEvent) refresh()
  }
  window.addEventListener(queueChangeEvent, onChange)
  window.addEventListener('storage', onStorage)
  return () => {
    window.removeEventListener(queueChangeEvent, onChange)
    window.removeEventListener('storage', onStorage)
  }
}

export async function listPendingAttendance(userId: string): Promise<PendingAttendance[]> {
  const scope = snapshotKey(userId)
  const lease = queueLease(userId)
  if (!lease) return []
  const { slot } = lease
  return transaction('pending', 'readonly', (store, done) => {
    const request = store.get(slot)
    request.onsuccess = () =>
      done(
        !lease.current() || snapshotKey(userId) !== scope
          ? []
          : z.array(pendingSchema).parse(request.result ?? []),
      )
  })
}

// Use a distinct IndexedDB key so an older client cannot open a partial
// response as if it were the complete offline notebook.
const viewsKey = (key: string) => ['views', key]
const pageKey = (key: string, scope: NotebookFocus) => [...viewsKey(key), scopeKey(scope)]

function matchesGrant(
  teacher: NeonSnapshot['teacher'],
  grant: NonNullable<ReturnType<typeof localGrant>>,
) {
  return (
    teacher.canRead &&
    teacher.id === grant.account.id &&
    teacher.role === grant.account.role &&
    teacher.canWrite === grant.account.canWrite &&
    teacher.expiresAt === grant.account.expiresAt
  )
}

export async function getSavedViews(
  userId: string,
  key: string,
  scope?: NotebookFocus,
  preference?: string,
) {
  const grant = localGrant(userId)
  if (!grant || grant.account.role === 'student' || snapshotKey(userId) !== key) return null
  type Selection = SavedViews & { view?: NotebookView | undefined }
  return transaction<Selection | null>('snapshots', 'readonly', (store, done) => {
    const request = store.get(viewsKey(key))
    request.onsuccess = () => {
      const saved = savedViewsSchema.safeParse(request.result).data
      if (!saved || !matchesGrant(saved.catalog.teacher, grant) || snapshotKey(userId) !== key)
        return done(null)
      const selected = scope && selectView(saved, scope, preference)
      if (!selected) return done(saved)
      if (selected.scope.kind === 'catalog')
        return done({ ...saved, view: savedView(saved, selected) })
      const page = store.get(pageKey(key, selected.scope))
      page.onsuccess = () => {
        if (snapshotKey(userId) !== key) return done(null)
        done({ ...saved, view: savedView(saved, selected, page.result) })
      }
    }
  })
}

export async function cacheNotebookView(key: string, scope: NotebookFocus, view: NotebookView) {
  // Validate URL-derived scope before entering an IndexedDB callback.
  notebookScopeSchema.parse(scope)
  if (scope.kind !== view.focus?.kind) throw new Error('Unmatched notebook view')
  return transaction<void>('snapshots', 'readwrite', (store, done) => {
    const request = store.get(viewsKey(key))
    if (scope.kind !== 'catalog')
      store.put({ scope, focus: storedFocus(view.focus), events: view.events }, pageKey(key, scope))
    request.onsuccess = () => {
      const previous = savedViewsSchema.safeParse(request.result).data ?? null
      const saved = rememberView(previous, scope, view)
      if (previous) {
        const kept = new Set(saved.slices.map((entry) => scopeKey(entry.scope)))
        for (const entry of previous.slices)
          if (!kept.has(scopeKey(entry.scope))) store.delete(pageKey(key, entry.scope))
      }
      store.put({ ...saved, baseRevision: undefined }, viewsKey(key))
      done()
    }
  })
}

// A new commit ID, even for an unchanged event count. Write it on both
// records in the same transaction so a racing restore cannot pair two bases.
function updateSavedViews(
  store: IDBObjectStore,
  key: string,
  update?: (saved: SavedViews) => void,
) {
  const baseRevision = crypto.randomUUID()
  const request = store.get(viewsKey(key))
  request.onsuccess = () => {
    const saved = savedViewsSchema.safeParse(request.result).data
    if (!saved) return
    update?.(saved)
    store.put({ ...saved, baseRevision }, viewsKey(key))
  }
  return baseRevision
}

function updateViewProfile(saved: SavedViews, studentId: string, patch: Partial<EditableProfile>) {
  saved.catalog.students = saved.catalog.students.map((student) =>
    student.studentId === studentId ? applyStudentProfile(student, patch) : student,
  )
}
export function attendanceKey(item: PendingAttendance) {
  const payload = item.event.payload
  return JSON.stringify([payload.studentId, payload.enrollmentId, payload.date])
}

type ConfirmedMark = {
  event: PendingAttendance['event']
  current: AttendanceOutcome['current']
}

function updateAttendanceCaches(
  tx: IDBTransaction,
  userId: string,
  cacheKey: string,
  marks: ConfirmedMark[],
) {
  // Sync sends only one head per attendance scope. Preserve reply order for the event log.
  const scopes = new Map(marks.map((mark) => [attendanceScopeKey(mark.event.payload), mark]))
  const events = marks
    .filter(({ event, current }) => current?.eventId === event.id)
    .map(({ event }) => event)
  const snapshots = tx.objectStore('snapshots')
  const baseRevision = updateSavedViews(snapshots, cacheKey, (saved) => {
    for (const event of events) recordViewEvent(saved, event)
  })
  const request = snapshots.get(cacheKey)
  request.onsuccess = () => {
    if (request.result === undefined) return
    const snapshot = offlineSnapshotSchema.parse(request.result)
    snapshot.attendance = snapshot.attendance.filter(
      (entry) => !scopes.has(attendanceScopeKey(entry)),
    )
    for (const { event, current } of marks) {
      if (!current?.status) continue
      const { studentId, enrollmentId, date } = event.payload
      snapshot.attendance.push({
        studentId,
        enrollmentId,
        date,
        eventId: current.eventId,
        status: current.status,
      })
    }
    if (snapshot.notebook && events.length) {
      const additions = new Map(events.map((event) => [event.id, event]))
      for (const event of snapshot.notebook.events) additions.delete(event.id)
      snapshot.notebook.events.push(...additions.values())
    }
    snapshots.put({ ...snapshot, baseRevision }, cacheKey)
  }

  const cursorRequest = tx.objectStore('rosters').openCursor()
  cursorRequest.onsuccess = () => {
    const cursor = cursorRequest.result
    if (!cursor) return
    if (typeof cursor.key === 'string') {
      const key: unknown = JSON.parse(cursor.key)
      if (Array.isArray(key) && key[0] === userId) {
        const roster = preparedRosterSchema.parse(cursor.value)
        let changed = false
        for (const student of roster.students) {
          const mark = scopes.get(attendanceScopeKey({ ...student, date: roster.date }))
          if (!mark) continue
          student.revision = {
            kind: 'confirmed',
            eventId: mark.current?.eventId ?? null,
            status: mark.current?.status ?? null,
          }
          changed = true
        }
        if (changed) cursor.update(roster)
      }
    }
    cursor.continue()
  }
}

export async function recordAttendanceOutcomes(
  userId: string,
  outcomes: AttendanceOutcome[],
  cacheKey: string,
) {
  const lease = queueLease(userId)
  if (!lease || snapshotKey(userId) !== cacheKey) return
  const { slot } = lease
  const db = await openDatabase()
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(['pending', 'rosters', 'snapshots'], 'readwrite')
      const pending = tx.objectStore('pending')
      const request = pending.get(slot)
      request.onsuccess = () => {
        if (!lease.current() || snapshotKey(userId) !== cacheKey) return
        // Another tab may have appended successors while the request was in flight.
        const queue = z.array(pendingSchema).parse(request.result ?? [])
        const byId = new Map(queue.map((item) => [item.event.id, item]))
        const confirmed: ConfirmedMark[] = []
        for (const outcome of outcomes) {
          const item = byId.get(outcome.id)
          if (!item) continue
          item.outcome = outcome
          if (outcome.kind === 'saved' || outcome.kind === 'unchanged') {
            confirmed.push({ event: item.event, current: outcome.current })
          }
        }
        if (confirmed.length) updateAttendanceCaches(tx, userId, cacheKey, confirmed)
        const removed = new Set(confirmed.map(({ event }) => event.id))
        const remaining = queue.filter((item) => !removed.has(item.event.id))
        for (const item of remaining) {
          const previous = item.expectedEventId && byId.get(item.expectedEventId)
          if (
            previous &&
            previous.outcome?.kind === 'unchanged' &&
            attendanceKey(previous) === attendanceKey(item)
          )
            item.expectedEventId = previous.outcome.current?.eventId ?? null
        }
        pending.put(remaining, slot)
      }
      tx.oncomplete = () => resolve()
      tx.onerror = () => reject(tx.error)
      tx.onabort = () => reject(tx.error ?? new Error('Offline storage transaction aborted.'))
    })
  } finally {
    db.close()
  }
  notifyQueueChanged()
}

export async function resolveAttendanceConflict(
  userId: string,
  id: string,
  choice: 'server' | 'local',
) {
  if (!navigator.locks)
    throw new Error('This browser cannot safely coordinate offline sync between tabs.')
  const cacheKey = snapshotKey(userId)
  const lease = writableQueue(userId, cacheKey)
  return navigator.locks.request(`halaqa-offline-sync:${userId}`, async () => {
    const { slot } = lease
    if (!lease.current()) throw new Error('Your access changed.')
    const queue = await listPendingAttendance(userId)
    const conflict = queue.find((item) => item.event.id === id && item.outcome?.kind === 'conflict')
    if (!conflict || !conflict.outcome) throw new Error('This conflict is no longer available.')
    const key = attendanceKey(conflict)
    const chain = queue.filter((item) => attendanceKey(item) === key)
    const latest = chain.at(-1)
    if (!latest) throw new Error('This conflict is no longer available.')
    const current = conflict.outcome.current
    const db = await openDatabase()
    try {
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(['pending', 'rosters', 'snapshots'], 'readwrite')
        const pending = tx.objectStore('pending')
        const get = pending.get(slot)
        get.onsuccess = () => {
          if (!lease.current() || snapshotKey(userId) !== cacheKey) return tx.abort()
          const fresh = z.array(pendingSchema).parse(get.result ?? [])
          const freshChain = fresh.filter((item) => attendanceKey(item) === key)
          if (JSON.stringify(freshChain) !== JSON.stringify(chain)) {
            tx.abort()
            return
          }
          const event =
            choice === 'local' ? makeEvent(latest.event.actor, latest.event.payload) : null
          const replacement = event
            ? [
                {
                  ...latest,
                  event,
                  editTime: event.editTime,
                  expectedEventId: current?.eventId ?? null,
                  expectedRevision: undefined,
                  outcome: null,
                },
              ]
            : []
          pending.put(
            [...fresh.filter((item) => attendanceKey(item) !== key), ...replacement],
            slot,
          )
          const snapshotRequest = tx.objectStore('snapshots').get(cacheKey)
          snapshotRequest.onsuccess = () => {
            if (snapshotRequest.result === undefined) return
            const snapshot = offlineSnapshotSchema.parse(snapshotRequest.result)
            const payload = latest.event.payload
            snapshot.attendance = snapshot.attendance.filter(
              (entry) =>
                !(
                  entry.studentId === payload.studentId &&
                  entry.enrollmentId === payload.enrollmentId &&
                  entry.date === payload.date
                ),
            )
            if (current?.status)
              snapshot.attendance.push({
                studentId: payload.studentId,
                enrollmentId: payload.enrollmentId,
                date: payload.date,
                eventId: current.eventId,
                status: current.status,
              })
            const snapshots = tx.objectStore('snapshots')
            const baseRevision = updateSavedViews(snapshots, cacheKey)
            snapshots.put({ ...snapshot, baseRevision }, cacheKey)
          }
          const cursorRequest = tx.objectStore('rosters').openCursor()
          cursorRequest.onsuccess = () => {
            const cursor = cursorRequest.result
            if (!cursor) return
            if (typeof cursor.key === 'string') {
              const rosterKeyValue: unknown = JSON.parse(cursor.key)
              const roster = preparedRosterSchema.parse(cursor.value)
              if (
                Array.isArray(rosterKeyValue) &&
                rosterKeyValue[0] === userId &&
                roster.date === latest.event.payload.date
              ) {
                cursor.update({
                  ...roster,
                  students: roster.students.map((student) =>
                    student.enrollmentId === latest.event.payload.enrollmentId
                      ? {
                          ...student,
                          revision: {
                            kind: 'confirmed',
                            eventId: current?.eventId ?? null,
                            status: current?.status ?? null,
                          },
                        }
                      : student,
                  ),
                })
              }
            }
            cursor.continue()
          }
        }
        tx.oncomplete = () => resolve()
        tx.onerror = () => reject(tx.error)
        tx.onabort = () =>
          reject(tx.error ?? new Error('The pending attendance changed. Reload and try again.'))
      })
    } finally {
      db.close()
    }
    notifyQueueChanged()
  })
}

const offlineSnapshotSchema = z.object({
  notebook: neonSnapshotSchema.optional(),
  students: z.array(
    z.object({
      id: z.uuid(),
      name: z.string(),
      group: z.string(),
      groupName: z.string().optional(),
      level: z.string(),
      phone: z.string().nullable(),
    }),
  ),
  courses: z.array(
    z.object({
      id: z.uuid(),
      name: z.string(),
      open: z.boolean().default(true),
      enrollments: z.array(
        z.object({
          id: z.uuid(),
          studentId: z.uuid(),
          level: z.string(),
          groupId: z.uuid().nullish(),
          groupName: z.string().nullish(),
          provisional: z.boolean().optional(),
          active: z.boolean().default(true),
        }),
      ),
    }),
  ),
  attendance: z.array(
    z.object({
      studentId: z.uuid(),
      enrollmentId: z.uuid().optional(),
      date: z.iso.date(),
      eventId: z.uuid(),
      status: statusSchema,
    }),
  ),
  notes: z.array(
    z.object({
      id: z.uuid(),
      studentId: z.string(),
      date: z.iso.date(),
      text: z.string(),
      tags: z.array(z.string()),
    }),
  ),
})
export type OfflineSnapshot = z.infer<typeof offlineSnapshotSchema>

export async function getOfflineSnapshot(userId: string, key = snapshotKey(userId)) {
  return offlineSnapshotSchema.safeParse(await readSnapshot(key)).data ?? null
}

// Modern snapshots include a complete notebook alongside its derived roster
// and attendance. Validate only the representation the workspace will render.
const notebookHeader = neonSnapshotSchema.omit({ events: true })
export type StoredNotebook = ({ notebook: NeonSnapshot } | OfflineSnapshot) & {
  baseRevision?: string
}
export type CommittedNotebook = { key: string; baseRevision: string; notebook: NeonSnapshot }

async function readNotebook(
  key: string,
  read: (key: string) => Promise<unknown>,
  large = false,
  signal?: AbortSignal,
): Promise<StoredNotebook | null> {
  let legacy: OfflineSnapshot | null = null
  const decoded = await readBatchedSnapshot({
    key,
    ...(signal !== undefined ? { signal } : {}),
    ...(large && typeof Worker !== 'undefined'
      ? {
          worker: () =>
            new Worker(new URL('./notebookSnapshot.worker.ts', import.meta.url), {
              type: 'module',
            }),
        }
      : {}),
    read: async (key) => {
      const raw = await read(key)
      const document = notebookDocument(raw)
      // Only a missing complete notebook may fall back to a legacy projection.
      // An invalid event tail must reject the entire record.
      if (!document && !signal?.aborted) legacy = offlineSnapshotSchema.safeParse(raw).data ?? null
      return document
    },
    parseHeader: (value) => notebookHeader.parse(value),
    parseItem: (value) => neonSnapshotSchema.shape.events.element.parse(value),
  })
  if (signal?.aborted) return null
  if (!decoded) return legacy
  const baseRevision = z.uuid().safeParse(decoded.revision).data
  return {
    notebook: { ...decoded.header, events: decoded.items },
    ...(baseRevision !== undefined ? { baseRevision } : {}),
  }
}

export function parseStoredNotebook(raw: unknown) {
  return readNotebook('', async () => raw)
}

export function getStoredNotebook(key: string, large = false, signal?: AbortSignal) {
  return readNotebook(key, readSnapshot, large, signal)
}

export const rosterCachedEvent = 'ashbal-roster-cached'
export async function cacheOfflineRoster(
  userId: string,
  input: NeonSnapshot,
  key = snapshotKey(userId),
) {
  const students = input.students.filter((student) => student.active)
  const studentIds = new Set(students.map((student) => student.studentId))
  const enrollments = input.enrollments.filter((item) => studentIds.has(item.studentId))
  const projected = projectEvents(input.events)
  // The transport has already parsed the entire notebook. Only the derived
  // legacy fields below are new. Avoid cloning and validating the event log twice.
  const projection = offlineSnapshotSchema.omit({ notebook: true }).parse({
    students: students.map((student) => ({
      id: student.studentId,
      name: student.name,
      group: student.group,
      groupName: student.groupName,
      level:
        enrollments.find((item) => item.active && item.studentId === student.studentId)?.level ??
        '',
      phone: student.whatsapp || null,
    })),
    courses: input.courses.map((course) => ({
      id: course.id,
      name: course.name,
      open: course.open,
      enrollments: enrollments
        .filter((item) => item.courseId === course.id)
        .map((item) => ({
          id: item.id,
          studentId: item.studentId,
          level: item.level,
          groupId: item.groupId,
          groupName: item.groupName,
          provisional: item.provisional,
          active: item.active,
        })),
    })),
    attendance: projected.attendance
      .filter(({ value }) => studentIds.has(value.studentId))
      .map(({ event, value }) => ({ ...value, eventId: event.id })),
    notes: projected.notes
      .filter(({ value }) => studentIds.has(value.studentId))
      .map(({ event, value }) => ({ ...value, id: event.id })),
  })
  const snapshot = {
    ...projection,
    notebook: { ...input, teacher: { ...input.teacher, invitationProfile: undefined } },
  }
  const baseRevision = crypto.randomUUID()
  const db = await openDatabase()
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(['snapshots', 'rosters'], 'readwrite')
      const snapshots = tx.objectStore('snapshots')
      snapshots.put({ ...snapshot, baseRevision }, key)
      // Replace the superseded pages with a small catalog in the same commit.
      // Editors can now restore memberships without cloning every event.
      snapshots.delete(IDBKeyRange.bound(viewsKey(key), [...viewsKey(key), []]))
      snapshots.put(
        {
          ...rememberView(null, { kind: 'catalog' }, input),
          largeNotebook: input.events.length > 8000,
          baseRevision,
        },
        viewsKey(key),
      )
      if (key !== userId) snapshots.delete(userId)
      const cursorRequest = tx.objectStore('rosters').openCursor()
      cursorRequest.onsuccess = () => {
        const cursor = cursorRequest.result
        if (!cursor) return
        if (typeof cursor.key === 'string') {
          const key: unknown = JSON.parse(cursor.key)
          if (Array.isArray(key) && key[0] === userId) cursor.delete()
        }
        cursor.continue()
      }
      tx.oncomplete = () => resolve()
      tx.onerror = () => reject(tx.error)
      tx.onabort = () => reject(tx.error ?? new Error('Offline storage transaction aborted.'))
    })
    window.dispatchEvent(new CustomEvent(rosterCachedEvent, { detail: key }))
    return { key, baseRevision, notebook: snapshot.notebook }
  } finally {
    db.close()
  }
}

const pendingStudentSchema = z.object({
  operation: offlineStudentOperationSchema,
  outcome: offlineStudentOutcomeSchema.nullable(),
})
export type PendingStudent = z.infer<typeof pendingStudentSchema>

// Read the revision and both queues at one point in DB order. An
// acknowledgement must not remove a pending event under an older base.
export async function readCommittedOverlay(userId: string, base: CommittedNotebook) {
  const { key } = base
  if (snapshotKey(userId) !== key) return null
  const lease = queueLease(userId)
  const slot = lease?.slot
  const db = await openDatabase()
  try {
    const tx = db.transaction(['snapshots', 'pending', 'studentPending'], 'readonly')
    const snapshots = tx.objectStore('snapshots')
    const present = snapshots.getKey(key)
    const index = snapshots.get(viewsKey(key))
    const marks = slot ? tx.objectStore('pending').get(slot) : undefined
    const operations = slot ? tx.objectStore('studentPending').get(slot) : undefined
    await new Promise<void>((resolve, reject) => {
      tx.oncomplete = () => resolve()
      tx.onabort = () => reject(tx.error)
    })
    const grant = localGrant(userId)
    const saved = savedViewsSchema.safeParse(index.result).data
    if (
      !grant ||
      (lease && !lease.current()) ||
      snapshotKey(userId) !== key ||
      present.result !== key ||
      !saved?.baseRevision ||
      saved.baseRevision !== base.baseRevision ||
      saved.slices.length ||
      !matchesGrant(base.notebook.teacher, grant) ||
      !matchesGrant(saved.catalog.teacher, grant)
    )
      return null
    return [
      { ...saved, view: undefined },
      z.array(pendingSchema).parse(marks?.result ?? []),
      z.array(pendingStudentSchema).parse(operations?.result ?? []),
    ] as const
  } finally {
    db.close()
  }
}

export type StudentOperation = z.infer<typeof offlineStudentOperationSchema>
export type StudentOutcome = z.infer<typeof offlineStudentOutcomeSchema>
export function studentOperationId(operation: StudentOperation) {
  return operation.kind === 'note' ? operation.event.id : operation.id
}
function updateSavedStudent(
  snapshot: OfflineSnapshot,
  studentId: string,
  patch: Partial<EditableProfile>,
) {
  if (snapshot.notebook)
    snapshot.notebook.students = snapshot.notebook.students.map((student) =>
      student.studentId === studentId ? applyStudentProfile(student, patch) : student,
    )
  snapshot.students = snapshot.students.map((student) =>
    student.id === studentId
      ? {
          ...student,
          name:
            patch.firstName === undefined
              ? student.name
              : [patch.firstName, patch.lastName].filter(Boolean).join(' '),
          phone: patch.whatsapp === undefined ? student.phone : patch.whatsapp,
        }
      : student,
  )
}
export async function listPendingStudent(userId: string): Promise<PendingStudent[]> {
  const scope = snapshotKey(userId)
  const lease = queueLease(userId)
  if (!lease) return []
  const { slot } = lease
  return transaction('studentPending', 'readonly', (store, done) => {
    const request = store.get(slot)
    request.onsuccess = () =>
      done(
        !lease.current() || snapshotKey(userId) !== scope
          ? []
          : z.array(pendingStudentSchema).parse(request.result ?? []),
      )
  })
}
export async function queueStudentOperation(userId: string, operation: StudentOperation) {
  const value = pendingStudentSchema.parse({ operation, outcome: null })
  const scope = snapshotKey(userId)
  const lease = writableQueue(userId, scope)
  const { slot } = lease
  await transaction<void>('studentPending', 'readwrite', (store, done) => {
    const request = store.get(slot)
    request.onsuccess = () => {
      if (!lease.current() || snapshotKey(userId) !== scope) return store.transaction.abort()
      const queue = z.array(pendingStudentSchema).parse(request.result ?? [])
      const studentId = value.operation.kind === 'contact' ? value.operation.studentId : null
      const previous = studentId
        ? queue.findLast(
            (entry) =>
              entry.operation.kind === 'contact' && entry.operation.studentId === studentId,
          )
        : undefined
      const operation =
        value.operation.kind === 'contact' && previous?.operation.kind === 'contact'
          ? { ...value.operation, expectedWhatsapp: previous.operation.whatsapp }
          : value.operation
      store.put([...queue, { ...value, operation }], slot)
      done()
    }
  })
  notifyQueueChanged()
}

export async function resolveStudentDuplicate(
  userId: string,
  id: string,
  choice: 'confirm' | 'discard' | z.infer<typeof offlineProfileOperationSchema>,
) {
  const cacheKey = snapshotKey(userId)
  const lease = writableQueue(userId, cacheKey)
  await transaction<void>('studentPending', 'readwrite', (store, done) => {
    const request = store.get(lease.slot)
    request.onsuccess = () => {
      const queue = z.array(pendingStudentSchema).parse(request.result ?? [])
      const item = queue.find(({ operation }) => studentOperationId(operation) === id)
      if (
        !lease.current() ||
        snapshotKey(userId) !== cacheKey ||
        item?.operation.kind !== 'profile-v1' ||
        item.outcome?.kind !== 'duplicate'
      ) {
        store.transaction.abort()
        return
      }
      const operation =
        choice === 'confirm'
          ? {
              ...item.operation,
              id: crypto.randomUUID(),
              allowDuplicate: true,
            }
          : choice === 'discard'
            ? undefined
            : choice
      if (operation && operation.studentId !== item.operation.studentId) {
        store.transaction.abort()
        return
      }
      store.put(
        queue.flatMap((entry) =>
          entry === item ? (operation ? [{ operation, outcome: null }] : []) : [entry],
        ),
        lease.slot,
      )
      done()
    }
  })
  notifyQueueChanged()
}
export async function recordStudentOutcome(
  userId: string,
  outcome: StudentOutcome,
  cacheKey = snapshotKey(userId),
) {
  const lease = queueLease(userId)
  if (!lease || snapshotKey(userId) !== cacheKey) return
  const { slot } = lease
  const db = await openDatabase()
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(['studentPending', 'snapshots'], 'readwrite')
      const pending = tx.objectStore('studentPending')
      const request = pending.get(slot)
      request.onsuccess = () => {
        if (!lease.current() || snapshotKey(userId) !== cacheKey) return
        const queue = z.array(pendingStudentSchema).parse(request.result ?? [])
        const item = queue.find((entry) => studentOperationId(entry.operation) === outcome.id)
        if (!item) return
        pending.put(
          queue.flatMap((entry) =>
            studentOperationId(entry.operation) !== outcome.id
              ? [entry]
              : outcome.kind === 'saved'
                ? []
                : [{ ...entry, outcome }],
          ),
          slot,
        )
        if (outcome.kind !== 'saved') return
        const baseRevision = updateSavedViews(tx.objectStore('snapshots'), cacheKey, (saved) => {
          const operation = item.operation
          if (operation.kind === 'note') recordViewEvent(saved, operation.event)
          else if (operation.kind === 'contact')
            updateViewProfile(saved, operation.studentId, { whatsapp: outcome.currentWhatsapp })
          else if (outcome.profile) updateViewProfile(saved, operation.studentId, outcome.profile)
        })
        const snapshotRequest = tx.objectStore('snapshots').get(cacheKey)
        snapshotRequest.onsuccess = () => {
          if (snapshotRequest.result === undefined) return
          const snapshot = offlineSnapshotSchema.parse(snapshotRequest.result)
          const operation = item.operation
          if (operation.kind === 'contact') {
            updateSavedStudent(snapshot, operation.studentId, { whatsapp: outcome.currentWhatsapp })
          } else if (operation.kind === 'profile-v1') {
            if (outcome.profile) updateSavedStudent(snapshot, operation.studentId, outcome.profile)
          } else if (
            !snapshot.notes.some((note) => note.id === operation.event.id) &&
            snapshot.students.some((student) => student.id === operation.event.payload.studentId)
          ) {
            snapshot.notes.push({ ...operation.event.payload, id: operation.event.id })
            if (
              snapshot.notebook &&
              !snapshot.notebook.events.some((event) => event.id === operation.event.id)
            )
              snapshot.notebook.events.push(operation.event)
          }
          tx.objectStore('snapshots').put({ ...snapshot, baseRevision }, cacheKey)
        }
      }
      tx.oncomplete = () => resolve()
      tx.onerror = () => reject(tx.error)
      tx.onabort = () => reject(tx.error ?? new Error('Offline storage transaction aborted.'))
    })
  } finally {
    db.close()
  }
  notifyQueueChanged()
}
export async function resolveStudentConflict(
  userId: string,
  id: string,
  choice: 'server' | 'local',
  field?: ProfileField,
) {
  if (!navigator.locks)
    throw new Error('This browser cannot safely coordinate offline sync between tabs.')
  const cacheKey = snapshotKey(userId)
  const lease = writableQueue(userId, cacheKey)
  return navigator.locks.request(`halaqa-offline-student-sync:${userId}`, async () => {
    const { slot } = lease
    if (!lease.current()) throw new Error('Your access changed.')
    const db = await openDatabase()
    try {
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(['studentPending', 'snapshots'], 'readwrite')
        const pending = tx.objectStore('studentPending')
        const request = pending.get(slot)
        request.onsuccess = () => {
          if (!lease.current() || snapshotKey(userId) !== cacheKey) return tx.abort()
          const queue = z.array(pendingStudentSchema).parse(request.result ?? [])
          const item = queue.find(
            (entry) =>
              studentOperationId(entry.operation) === id && entry.outcome?.kind === 'conflict',
          )
          if (!item || item.operation.kind === 'note' || item.outcome?.kind !== 'conflict') {
            tx.abort()
            return
          }
          const studentId = item.operation.studentId
          const saveCurrent = (patch: Partial<EditableProfile>) => {
            const snapshots = tx.objectStore('snapshots')
            const baseRevision = updateSavedViews(snapshots, cacheKey, (saved) =>
              updateViewProfile(saved, studentId, patch),
            )
            const request = snapshots.get(cacheKey)
            request.onsuccess = () => {
              if (request.result === undefined) return
              const snapshot = offlineSnapshotSchema.parse(request.result)
              updateSavedStudent(snapshot, studentId, patch)
              snapshots.put({ ...snapshot, baseRevision }, cacheKey)
            }
          }
          if (item.operation.kind === 'profile-v1') {
            const current = item.outcome.profile
            if (!field || !current || !item.outcome.profileConflicts?.includes(field)) {
              tx.abort()
              return
            }
            const expected = { ...item.operation.expected, [field]: current[field] }
            const changes = { ...item.operation.changes }
            const resolved = new Set<ProfileField>([field])
            if (choice === 'server') {
              // Keeping the server's number also cancels a switch to its stale value.
              if (
                field !== 'whatsapp' &&
                field.endsWith('Phone') &&
                changes[field] &&
                changes[field] === changes.whatsapp
              )
                resolved.add('whatsapp')
              if (
                resolved.has('whatsapp') &&
                expected.whatsapp &&
                changes.unspecifiedPhone === expected.whatsapp &&
                !expected.unspecifiedPhone
              )
                resolved.add('unspecifiedPhone')
              for (const key of resolved) {
                delete expected[key]
                delete changes[key]
              }
            }
            const replacementId = crypto.randomUUID()
            const remainingConflicts = item.outcome.profileConflicts.filter(
              (key) => !resolved.has(key),
            )
            const replacement = profileFields.some((key) => changes[key] !== undefined)
              ? [
                  {
                    operation: offlineProfileOperationSchema.parse({
                      ...item.operation,
                      id: replacementId,
                      clientTime: new Date().toISOString(),
                      editTime: new Date().toISOString(),
                      expected,
                      changes,
                      allowDuplicate:
                        choice === 'server' && (field === 'firstName' || field === 'lastName')
                          ? undefined
                          : item.operation.allowDuplicate,
                    }),
                    outcome: remainingConflicts.length
                      ? { ...item.outcome, id: replacementId, profileConflicts: remainingConflicts }
                      : null,
                  },
                ]
              : []
            pending.put(
              queue.flatMap((entry) => (entry === item ? replacement : [entry])),
              slot,
            )
            saveCurrent(current)
            return
          }
          const chain = queue.filter(
            (entry) =>
              entry.operation.kind === 'contact' && entry.operation.studentId === studentId,
          )
          const latest = chain.at(-1)?.operation
          if (!latest || latest.kind !== 'contact') {
            tx.abort()
            return
          }
          const current = item.outcome.currentWhatsapp
          const replacement =
            choice === 'local'
              ? [
                  {
                    operation: {
                      ...latest,
                      id: crypto.randomUUID(),
                      clientTime: new Date().toISOString(),
                      expectedWhatsapp: current,
                    },
                    outcome: null,
                  },
                ]
              : []
          pending.put(
            [
              ...queue.filter(
                (entry) =>
                  !(entry.operation.kind === 'contact' && entry.operation.studentId === studentId),
              ),
              ...replacement,
            ],
            slot,
          )
          saveCurrent({ whatsapp: current })
        }
        tx.oncomplete = () => resolve()
        tx.onerror = () => reject(tx.error)
        tx.onabort = () =>
          reject(tx.error ?? new Error('The pending contact changed. Reload and try again.'))
      })
    } finally {
      db.close()
    }
    notifyQueueChanged()
  })
}
export async function queueNotebookOperations(
  userId: string,
  attendance: Omit<PendingAttendance, 'outcome'>[],
  students: StudentOperation[],
  previousTapSnapshotKey?: string,
) {
  const marks = attendance.map((entry) => pendingSchema.parse({ ...entry, outcome: null }))
  const appendKey = snapshotKey(userId)
  const operations = students.map((operation) =>
    pendingStudentSchema.parse({ operation, outcome: null }),
  )
  const lease = writableQueue(userId, appendKey)
  const { slot } = lease
  const db = await openDatabase()
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(['pending', 'studentPending', 'snapshots'], 'readwrite')
      const markStore = tx.objectStore('pending')
      const markRequest = markStore.get(slot)
      markRequest.onsuccess = () => {
        if (!lease.current() || snapshotKey(userId) !== appendKey) return tx.abort()
        const queue = z.array(pendingSchema).parse(markRequest.result ?? [])
        if (!marks.length) return
        const latest = new Map<string, string>()
        for (const entry of queue) latest.set(attendanceKey(entry), entry.event.id)
        const queueMarks = (snapshot: OfflineSnapshot | null) => {
          if (!lease.current()) return tx.abort()
          const versions = snapshot?.notebook
            ? projectEvents(snapshot.notebook.events).attendanceVersions
            : undefined
          for (const item of marks) {
            const key = attendanceKey(item)
            const previousId = latest.get(key)
            const scope = attendanceScopeKey(item.event.payload)
            const currentId = versions
              ? versions.get(scope)?.event.id
              : snapshot?.attendance.find((entry) => attendanceScopeKey(entry) === scope)?.eventId
            queue.push({
              ...item,
              expectedEventId:
                previousId ?? (snapshot ? (currentId ?? null) : item.expectedEventId),
              ...(previousId ? { expectedRevision: undefined } : {}),
            })
            latest.set(key, item.event.id)
          }
          markStore.put(queue, slot)
        }
        // A predecessor may already have moved from the queue to the saved snapshot.
        if (previousTapSnapshotKey && marks.some((item) => !latest.has(attendanceKey(item)))) {
          const request = tx.objectStore('snapshots').get(previousTapSnapshotKey)
          request.onsuccess = () =>
            queueMarks(offlineSnapshotSchema.safeParse(request.result).data ?? null)
        } else queueMarks(null)
      }
      const studentStore = tx.objectStore('studentPending')
      const studentRequest = studentStore.get(slot)
      studentRequest.onsuccess = () => {
        if (!lease.current() || snapshotKey(userId) !== appendKey) return tx.abort()
        const queue = z.array(pendingStudentSchema).parse(studentRequest.result ?? [])
        if (!operations.length) return
        queue.push(...operations)
        studentStore.put(queue, slot)
      }
      tx.oncomplete = () => resolve()
      tx.onerror = () => reject(tx.error)
      tx.onabort = () => reject(tx.error ?? new Error('Offline storage transaction aborted.'))
    })
  } finally {
    db.close()
  }
  notifyQueueChanged(appendKey)
}
