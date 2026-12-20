import { z } from 'zod'
import { studentNameErrorSchema } from '../shared/neon'
import { workspaceChangeSchema, type WorkspaceChange } from '../shared/workspaceEdits'
import { newEditVersion, observedRevisions } from './accountRequest'
import { localGrant } from './offlineAccess'
import { attendanceToday } from './queryState'

const revision = z.string().regex(/^\d+$/)
const entrySchema = z.strictObject({
  id: z.uuid(),
  time: z.iso.datetime(),
  change: workspaceChangeSchema,
  create: z.boolean(),
  receivedOn: z.iso.date().optional(),
  groupName: z.string().optional(),
  targets: z.array(z.string()),
  base: z
    .string()
    .regex(/^\d+(,\d+)*$/)
    .optional(),
  partialBase: z.array(revision.nullable()).optional(),
  state: z.enum(['pending', 'accepted', 'review']),
  revision: revision.optional(),
  remaining: z.array(z.string()),
  failure: z
    .object({ status: z.number(), studentNameError: studentNameErrorSchema.optional() })
    .optional(),
})
const storedRows = z.array(z.object({ sequence: z.number().int().positive(), entry: entrySchema }))

export type WorkspaceEntry = z.infer<typeof entrySchema>
export type Journal = { version: number; entries: WorkspaceEntry[]; unreadable?: boolean }
export type EditOptions = {
  base?: string
  partialBase?: (string | null)[]
  create?: boolean
  enrollmentIds?: string[]
  groupName?: string
}
export type WorkspaceScope = { userId: string; generation: string }
export const emptyJournal: Journal = { version: 0, entries: [] }

export function currentWriter({ userId, generation }: WorkspaceScope) {
  const grant = localGrant(userId)
  if (
    grant?.generation !== generation ||
    grant.account.role === 'student' ||
    !grant.account.canWrite
  )
    throw new Error('Your session has expired. Please sign in again.')
  return grant.account
}

// Each entry only masks older reads until its own projections have been
// refreshed and committed. In particular a roster pull cannot retire a mark.
function projections(change: WorkspaceChange) {
  switch (change.path) {
    case '/api/admin/students/attendance':
      return ['board', 'catalog', 'events']
    case '/api/admin/students/enroll':
    case '/api/admin/students':
      return ['board', 'catalog']
    case '/api/admin/teachers/save':
      return ['board']
    case '/api/groups/save':
      return ['groups:' + change.body.courseId, 'groups:all', 'catalog']
    case '/api/groups/enrollments':
      return ['groups:' + change.body.courseId, 'catalog']
    case '/api/me/profile':
      return ['profile']
    case '/api/memorization/record':
      return ['memo:' + change.body.studentId]
    case '/api/events/correct':
      return ['events']
    default:
      return ['catalog']
  }
}

function targets(change: WorkspaceChange, options: EditOptions) {
  switch (change.path) {
    case '/api/admin/students':
      return ['student:' + change.body.studentId]
    case '/api/admin/students/attendance':
    case '/api/admin/students/enroll':
      return ['student:' + change.body.student.studentId, 'enrollment:' + change.body.enrollment.id]
    case '/api/groups/enrollments':
      return (options.enrollmentIds ?? []).map((id) => 'enrollment:' + id)
    case '/api/admin/enrollments/assignment':
      return (change.body.kind === 'group' ? change.body.ids : [change.body.id]).map(
        (id) => 'enrollment:' + id,
      )
    case '/api/admin/enrollments/membership':
    case '/api/admin/enrollments/materials':
      return ['enrollment:' + change.body.id]
    case '/api/admin/courses':
    case '/api/admin/courses/status':
      return ['course:' + change.body.id]
    case '/api/events/correct':
      return change.body.events.map((event) => 'event:' + event.id)
    case '/api/me/profile':
      return ['profile']
    default:
      return [change.path + ':' + change.body.id]
  }
}

export function prepareEdit(change: WorkspaceChange, options: EditOptions = {}): WorkspaceEntry {
  return entrySchema.parse({
    ...newEditVersion(options.base),
    partialBase: options.partialBase,
    change,
    create: !!options.create,
    ...(change.path === '/api/admin/enrollments/materials' && change.body.received
      ? { receivedOn: attendanceToday() }
      : {}),
    state: 'pending',
    remaining: projections(change),
    targets: targets(change, options),
    groupName: options.groupName,
  })
}

// A queued follow-up was made against the visible local edit. Advance only
// those exact row versions, never a base obtained from another writer.
function follow(entry: WorkspaceEntry, previous: WorkspaceEntry) {
  if (entry.state !== 'pending' || entry.create) return
  const known = entry.base?.split(',') ?? entry.partialBase
  const bases = entry.targets.map((_, index) => known?.[index] ?? undefined)
  let changed = false
  entry.targets.forEach((id, index) => {
    const row = previous.targets.indexOf(id)
    if (row === -1) return
    if (previous.state === 'review') {
      entry.state = 'review'
      entry.failure = { status: 409 }
    } else if (
      previous.revision &&
      ((previous.create && !bases[index]) || bases[index] === previous.base?.split(',')[row])
    ) {
      bases[index] = previous.revision
      changed = true
    }
  })
  if (changed) {
    const observed = observedRevisions(bases)
    entry.base = observed.base
    entry.partialBase = observed.partialBase
  }
}

export function followAcceptedEdits(entries: readonly WorkspaceEntry[], edit: WorkspaceEntry) {
  for (const previous of entries) if (previous.state === 'accepted') follow(edit, previous)
}

export function settleEdit(
  entries: WorkspaceEntry[],
  id: string,
  result: { revision?: string; failure?: WorkspaceEntry['failure'] },
) {
  const index = entries.findIndex((item) => item.id === id && item.state === 'pending')
  if (index < 0) return
  const current = entries[index]
  current.state = result.failure ? 'review' : 'accepted'
  current.failure = result.failure
  current.revision = result.revision
  for (const next of entries.slice(index + 1)) follow(next, current)
}

// Keep the connection open while the authorized workspace is mounted. A
// single append can be issued and committed in the submit handler, before a
// user closes the tab. IndexedDB assigns order across tabs, not device clocks.
export function openJournal() {
  return new Promise<IDBDatabase>((resolve, reject) => {
    const open = indexedDB.open('ashbal-workspace-edits', 1)
    open.onupgradeneeded = () => {
      const store = open.result.createObjectStore('edits', {
        keyPath: 'sequence',
        autoIncrement: true,
      })
      store.createIndex('by-grant', 'scope')
    }
    open.onerror = () => reject(open.error)
    open.onsuccess = () => {
      const db = open.result
      db.onversionchange = () => db.close()
      resolve(db)
    }
  })
}

function transactionDone(tx: IDBTransaction, scope: WorkspaceScope) {
  return new Promise<void>((resolve, reject) => {
    tx.onabort = () => reject(tx.error ?? new Error('Could not save local changes.'))
    tx.oncomplete = () => {
      try {
        currentWriter(scope)
        resolve()
      } catch (error) {
        reject(error)
      }
    }
  })
}

export function storeEdit(db: IDBDatabase, scope: WorkspaceScope, entry: WorkspaceEntry) {
  currentWriter(scope)
  const tx = db.transaction('edits', 'readwrite', { durability: 'strict' })
  tx.objectStore('edits').add({ scope: [scope.userId, scope.generation], entry })
  tx.commit?.()
  return transactionDone(tx, scope)
}

// Mutate the latest rows in a single transaction. A concurrent insert cannot
// be lost when another tab acknowledges a delivery or retires a projection.
export async function accessJournal(
  db: IDBDatabase,
  scope: WorkspaceScope,
  change?: (entries: WorkspaceEntry[]) => void,
) {
  currentWriter(scope)
  const key = [scope.userId, scope.generation]
  const tx = db.transaction('edits', change ? 'readwrite' : 'readonly')
  const store = tx.objectStore('edits')
  const read = store.index('by-grant').getAll(key)
  let entries: WorkspaceEntry[] = []
  read.onsuccess = () => {
    try {
      currentWriter(scope)
      const rows = storedRows.parse(read.result)
      entries = rows.map((row) => row.entry)
      if (!change) return
      const previous = rows.map((row) => JSON.stringify(row.entry))
      change(entries)
      const kept = new Set(entries.map((entry) => entry.id))
      rows.forEach(({ entry, sequence }, index) => {
        if (!kept.has(entry.id)) store.delete(sequence)
        else if (JSON.stringify(entry) !== previous[index])
          store.put({ sequence, scope: key, entry })
      })
    } catch {
      tx.abort()
    }
  }
  await transactionDone(tx, scope)
  return entries
}
