import { createStudentSearch } from './rankedStudentSearch'
import { attendanceStudentName, studentDisplayName } from './studentSearch'
import type { Attendance } from '../shared/ledger'
import type { NeonRosterStudent } from '../shared/neon'

export function studentGroup(student: NeonRosterStudent) {
  return student.groupName ?? ''
}

export function recentAttendance<T extends { value: Attendance }>(records: T[], date: string) {
  const recent = new Set(
    [...new Set(records.map(({ value }) => value.date).filter((day) => day <= date))]
      .sort()
      .slice(-6),
  )
  return records.filter(({ value }) => recent.has(value.date))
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

export function createAttendanceSearch<
  T extends Parameters<typeof attendanceStudentName>[0] & ({ id: string } | { studentId: string }),
>(students: T[], language: string, records: { value: Attendance }[], date: string) {
  const collator = new Intl.Collator(language)
  const ordered = [...students].sort((a, b) =>
    collator.compare(studentDisplayName(a), studentDisplayName(b)),
  )
  const rank = createStudentSearch<T>(ordered, { displayName: attendanceStudentName })
  const days = new Set(records.map(({ value }) => value.date).filter((day) => day < date))
  const counts = countAttendance(records, new Set([...days].sort().slice(-5)))
  return (query: string, preference: (id: string) => number | undefined) =>
    rank(query, { preference, attendance: (id) => attendancePrior(counts, id) })
}
