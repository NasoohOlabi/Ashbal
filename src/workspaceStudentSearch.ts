import type { Attendance } from '../shared/ledger'
import type { NeonRosterStudent } from '../shared/neon'

export function studentGroup(student: NeonRosterStudent) {
  return student.groupName ?? ''
}

export function countAttendance(records: { value: Attendance }[], dates?: Set<string>) {
  const counts = new Map<string, { present: number; total: number }>()
  for (const { value } of records) {
    if (dates && !dates.has(value.date)) continue
    const count = counts.get(value.studentId) ?? { present: 0, total: 0 }
    count.total++
    if (value.status === 'present') count.present++
    counts.set(value.studentId, count)
  }
  return counts
}

export function attendancePrior(counts: ReturnType<typeof countAttendance>, studentId: string) {
  const count = counts.get(studentId)
  return count ? (count.present + 1) / (count.total + 2) : 0.5
}
