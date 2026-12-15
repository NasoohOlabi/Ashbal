import { z } from 'zod'
import { gradeValuesSchema } from '../../shared/gradeSync'
import { statusSchema } from '../../shared/ledger'
import {
  offlineProfileOperationSchema,
  offlineStudentOperationSchema,
} from '../../shared/offlineStudent'
import { gradeScope, pendingGrades } from '../gradeSync'
import { getNotebookView } from '../neon'
import { localGrant } from '../offlineAccess'
import {
  getOfflineSnapshot,
  listPendingAttendance,
  listPendingStudent,
  studentOperationId,
} from '../offlineAttendanceStore'
import type { IdentityScope } from './identity'

const common = { id: z.uuid(), studentId: z.uuid(), review: z.boolean() }
const note = offlineStudentOperationSchema.options[0].shape.event.shape.payload
// Only the pending values travel. Never copy account details, previous values, receipts
// or a complete notebook into a peer packet.
export const changeSchema = z.discriminatedUnion('kind', [
  z.strictObject({
    ...common,
    kind: z.literal('attendance'),
    date: z.iso.date(),
    enrollmentId: z.uuid(),
    status: statusSchema.nullable(),
  }),
  z.strictObject({ ...common, ...note.shape }),
  z.strictObject({
    ...common,
    kind: z.literal('profile'),
    changes: offlineProfileOperationSchema.shape.changes.strict(),
  }),
  z.strictObject({
    ...common,
    kind: z.literal('grade'),
    enrollmentId: z.uuid(),
    changes: gradeValuesSchema.partial(),
  }),
])
export type Change = z.infer<typeof changeSchema>

export function rosterScope(snapshot: {
  students: { id: string; name: string }[]
  courses: { id: string; name: string; enrollments: { id: string; studentId: string }[] }[]
}) {
  const students = new Map(snapshot.students.map((s) => [s.id, s.name]))
  const enrollments = new Map(
    snapshot.courses.flatMap((course) =>
      course.enrollments.map(
        (item) => [item.id, { studentId: item.studentId, course: course.name }] as const,
      ),
    ),
  )
  return {
    students,
    enrollments,
    courses: new Map(snapshot.courses.map((course) => [course.id, course.name])),
    allows(change: Change) {
      return (
        students.has(change.studentId) &&
        (!('enrollmentId' in change) ||
          enrollments.get(change.enrollmentId)?.studentId === change.studentId)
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
    const data = await getNotebookView(userId, { kind: 'catalog' })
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
  const grades = scope.role === 'administrator' ? gradeScope(userId) : null
  const [attendance, students, edits] = await Promise.all([
    listPendingAttendance(userId),
    listPendingStudent(userId),
    grades ? pendingGrades(grades) : [],
  ])
  if (localGrant(userId)?.generation !== generation) throw new Error('Access changed')
  const changes: Change[] = []
  for (const { event, outcome } of attendance) {
    changes.push({ ...event.payload, id: event.id, review: !!outcome })
  }
  for (const { operation, outcome } of students) {
    const meta = { id: studentOperationId(operation), review: !!outcome }
    if (operation.kind === 'note') changes.push({ ...meta, ...operation.event.payload })
    else
      changes.push({
        ...meta,
        kind: 'profile',
        studentId: operation.studentId,
        changes:
          operation.kind === 'contact' ? { whatsapp: operation.whatsapp } : operation.changes,
      })
  }
  for (const { operation, outcome } of edits) {
    const enrollment = roster.enrollments.get(operation.id)
    if (!enrollment) continue
    changes.push({
      kind: 'grade',
      id: operation.requestId,
      enrollmentId: operation.id,
      studentId: enrollment.studentId,
      changes: Object.fromEntries(
        Object.entries(operation.fields).map(([field, change]) => [field, change.next]),
      ),
      review: !!outcome,
    })
  }
  return changes.filter(roster.allows)
}
