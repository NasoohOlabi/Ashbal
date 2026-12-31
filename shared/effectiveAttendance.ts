import { indexById } from './ids'
import type { Attendance } from './ledger'
import type { Enrollment, NeonRosterStudent } from './neon'

export type AttendanceRecord = { value: Attendance; receivedAtMinute?: number; inferred?: true }

function addDate(index: Map<string, Set<string>>, id: string, date: string) {
  const dates = index.get(id)
  if (dates) dates.add(date)
  else index.set(id, new Set([date]))
}

// Use the complete course's surviving marks to establish dates, even if a
// teacher is looking at just one group. Only expand the requested students.
export function effectiveAttendance(
  records: readonly AttendanceRecord[],
  enrollments: readonly Pick<
    Enrollment,
    'id' | 'courseId' | 'studentId' | 'active' | 'provisional'
  >[],
  students: readonly Pick<NeonRosterStudent, 'studentId' | 'active' | 'deleted'>[],
  peerDates?: Record<string, string[]>,
) {
  const active = new Set(students.filter((s) => s.active && !s.deleted).map((s) => s.studentId))
  const byId = indexById(enrollments, (entry) => entry.id)
  const sessions = new Map<string, Set<string>>()
  const marked = new Map<string, Set<string>>()
  const result: AttendanceRecord[] = []
  for (const record of records) {
    if (record.inferred) continue
    result.push(record)
    const { enrollmentId, studentId, date } = record.value
    if (!enrollmentId) continue
    const entry = byId.get(enrollmentId)
    if (!entry || entry.studentId !== studentId) continue
    if (!peerDates) addDate(sessions, entry.courseId, date)
    addDate(marked, enrollmentId, date)
  }
  for (const { id, courseId, studentId, active: enrolled, provisional } of enrollments) {
    if (!enrolled || provisional || !active.has(studentId)) continue
    // Focused student reads contain only that student's events. An empty
    // peer list means clearing their own last mark can remove the date.
    const dates = peerDates ? peerDates[id] : sessions.get(courseId)
    if (!dates) continue
    const own = marked.get(id)
    // Each enrollment's marks are a subset of its course dates. Focused
    // reads supply peer dates independently, so equal counts there can differ.
    if (dates instanceof Set && own?.size === dates.size) continue
    for (const date of dates) {
      if (own?.has(date)) continue
      result.push({
        inferred: true,
        value: { kind: 'attendance', studentId, enrollmentId: id, date, status: 'absent' },
      })
    }
  }
  return result
}
