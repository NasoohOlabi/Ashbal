import type { LedgerEvent, Payload, Student } from './ledger'
import type { Course, Enrollment } from './neon'

export function assignedEvents(events: LedgerEvent[], students: Student[]): LedgerEvent[] {
  const ids = new Set(students.map((student) => student.studentId))
  const ordinary = new Set<string>()
  return events.filter((event) => {
    const value = event.payload
    if (value.kind === 'attendance' || value.kind === 'note') {
      if (!ids.has(value.studentId)) return false
      ordinary.add(event.id)
      return true
    }
    return value.kind === 'reversal' && ordinary.has(value.targetId)
  })
}
export function validateAssignedPayloads(
  payloads: Payload[],
  students: Student[],
  events: LedgerEvent[],
  enrollments?: Enrollment[],
  courses?: Course[],
): void {
  const active = students.filter((student) => student.active)
  const ids = new Set(active.map((student) => student.studentId))
  const allowed =
    payloads.some(({ kind }) => kind === 'reversal') &&
    new Set(
      assignedEvents(events, active)
        .filter((event) => event.payload.kind !== 'reversal')
        .map((event) => event.id),
    )
  for (const payload of payloads) {
    if (payload.kind === 'attendance' && ids.has(payload.studentId)) {
      if (
        payload.enrollmentId &&
        (!enrollments ||
          enrollments.some(
            (e) =>
              e.id === payload.enrollmentId &&
              e.studentId === payload.studentId &&
              e.active &&
              (!courses || courses.some((course) => course.id === e.courseId && course.open)),
          ))
      )
        continue
    }
    if (payload.kind === 'note' && ids.has(payload.studentId)) continue
    if (payload.kind === 'reversal' && allowed && allowed.has(payload.targetId)) continue
    throw new Error('This record is outside the active student roster.')
  }
}
