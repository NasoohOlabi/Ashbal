import { z } from 'zod'
import { statusSchema } from '../../shared/ledger'
import { accountFetch } from '../accountRequest'
import { notebookViewSchema } from '../notebookDelta'
import { localGrant } from '../offlineAccess'
import { getOfflineSnapshot, listPendingAttendance } from '../offlineAttendanceStore'
import type { IdentityScope } from './identity'

const common = { id: z.uuid(), studentId: z.uuid(), review: z.boolean() }
// The local channel carries only pending attendance and signed withdrawals.
export const changeSchema = z.strictObject({
  ...common,
  kind: z.literal('attendance'),
  date: z.iso.date(),
  enrollmentId: z.uuid(),
  status: statusSchema.nullable(),
})
export type Change = z.infer<typeof changeSchema>

export function rosterScope(snapshot: {
  students: { id: string; name: string }[]
  courses: { id: string; name: string; enrollments: { id: string; studentId: string }[] }[]
}) {
  const students = new Set(snapshot.students.map((s) => s.id))
  const enrollments = new Map(
    snapshot.courses.flatMap((course) =>
      course.enrollments.map((item) => [item.id, item.studentId] as const),
    ),
  )
  return {
    allows(change: Change) {
      return (
        students.has(change.studentId) && enrollments.get(change.enrollmentId) === change.studentId
      )
    },
  }
}

export type RosterScope = ReturnType<typeof rosterScope>

export async function readRoster(scope: IdentityScope) {
  if (scope.role === 'station' || scope.role === 'student') return
  const { userId, generation } = scope
  if (localGrant(userId)?.generation !== generation) throw new Error('Access changed')
  const snapshot = await getOfflineSnapshot(userId)
  if (!snapshot && navigator.onLine) {
    // Discovery only needs the roster. Leave the history download to the notebook.
    // Small notebooks and older servers can still return a complete snapshot.
    // A failed peer read must never invalidate the notebook's session or caches.
    const response = await accountFetch('/api/notebook?focusView=catalog', userId)
    if (!response.ok) throw new Error('Peer roster unavailable')
    const data = notebookViewSchema.parse(await response.json())
    if (
      localGrant(userId)?.generation !== generation ||
      data.teacher.role !== scope.role ||
      (data.focus && data.focus.kind !== 'catalog')
    )
      throw new Error('Access changed')
    return rosterScope({
      students: data.students
        .filter((s) => s.active)
        .map((s) => ({ id: s.studentId, name: s.name })),
      courses: data.courses.map((course) => ({
        ...course,
        enrollments: data.enrollments.filter((e) => e.courseId === course.id),
      })),
    })
  }
  if (!snapshot || localGrant(userId)?.generation !== generation)
    throw new Error('Notebook unavailable')
  return rosterScope(snapshot)
}

export async function readChanges(scope: IdentityScope, roster: RosterScope): Promise<Change[]> {
  if (scope.role === 'station' || scope.role === 'student' || !scope.canWrite) return []
  const { userId, generation } = scope
  if (localGrant(userId)?.generation !== generation) throw new Error('Access changed')
  const attendance = await listPendingAttendance(userId)
  if (localGrant(userId)?.generation !== generation) throw new Error('Access changed')
  const changes: Change[] = []
  for (const { event, outcome } of attendance) {
    changes.push({ ...event.payload, id: event.id, review: !!outcome })
  }
  return changes.filter(roster.allows)
}
