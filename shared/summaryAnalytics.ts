import type { Attendance } from './ledger'
import type { Course, Enrollment, NeonRosterStudent } from './neon'

type SummaryRecord = { value: Attendance; receivedAtMinute?: number }
type SummaryStudent = Pick<NeonRosterStudent, 'studentId' | 'group' | 'groupName'>
type SummaryCourse = Pick<Course, 'attendanceMinimum' | 'practicalMinimum' | 'theoryMinimum'>
type SummaryEnrollment = Pick<
  Enrollment,
  | 'studentId'
  | 'active'
  | 'practical'
  | 'theory'
  | 'handbookReceived'
  | 'folderReceivedOn'
  | 'quranJuzReceivedOn'
>
type RecentMark = Attendance['status'] | 'unmarked'

export type DailyRetentionPoint = {
  date: string
  total: number
  streak: number
  repeat: number
  returned: number
  first: number
  droppedFromPrev: number
}

function presentSessions(records: readonly SummaryRecord[]) {
  const sessions = new Map<string, Set<string>>()
  for (const { value } of records) {
    if (value.status !== 'present') continue
    const present = sessions.get(value.date) ?? new Set<string>()
    present.add(value.studentId)
    sessions.set(value.date, present)
  }
  return [...sessions].sort(([a], [b]) => a.localeCompare(b))
}

export function dailyRetentionBreakdown(records: readonly SummaryRecord[]): DailyRetentionPoint[] {
  const seen = new Set<string>()
  let previousRuns = new Map<string, number>()

  return presentSessions(records).map(([date, present]) => {
    const point = {
      date,
      total: present.size,
      streak: 0,
      repeat: 0,
      returned: 0,
      first: 0,
      droppedFromPrev: 0,
    }
    const runs = new Map<string, number>()
    for (const studentId of present) {
      const run = (previousRuns.get(studentId) ?? 0) + 1
      runs.set(studentId, run)
      if (run >= 3) point.streak += 1
      else if (run === 2) point.repeat += 1
      else if (seen.has(studentId)) point.returned += 1
      else point.first += 1
      seen.add(studentId)
    }
    for (const studentId of previousRuns.keys()) {
      if (!present.has(studentId)) point.droppedFromPrev += 1
    }
    previousRuns = runs
    return point
  })
}

export function weekdayAttendanceAverages(records: readonly SummaryRecord[]) {
  const weekdays = [6, 0, 1, 2, 3, 4, 5].map((dayOfWeek) => ({
    dayOfWeek,
    sessions: 0,
    averagePresent: 0,
    totalPresent: 0,
  }))
  for (const [date, present] of presentSessions(records)) {
    const dayOfWeek = new Date(`${date}T00:00:00Z`).getUTCDay()
    const weekday = weekdays[(dayOfWeek + 1) % 7]
    weekday.sessions += 1
    weekday.totalPresent += present.size
    weekday.averagePresent = weekday.totalPresent / weekday.sessions
  }
  return weekdays
}

export function groupAttendanceSummary(
  students: readonly SummaryStudent[],
  records: readonly SummaryRecord[],
  attendanceMinimum: number,
) {
  const sessions = presentSessions(records)
  const presentByStudent = new Map<string, number>()
  for (const [, present] of sessions) {
    for (const studentId of present) {
      presentByStudent.set(studentId, (presentByStudent.get(studentId) ?? 0) + 1)
    }
  }

  const groups = new Map<
    string,
    { totalStudents: number; activePresentStudents: number; presents: number }
  >()
  for (const student of students) {
    const group = (student.groupName || student.group).trim()
    if (!group) continue
    const counts = groups.get(group) ?? { totalStudents: 0, activePresentStudents: 0, presents: 0 }
    const present = presentByStudent.get(student.studentId) ?? 0
    counts.totalStudents += 1
    counts.activePresentStudents += Number(present > 0)
    counts.presents += present
    groups.set(group, counts)
  }

  return [...groups]
    .map(([group, { totalStudents, activePresentStudents, presents }]) => {
      const averageAttendanceRate = sessions.length
        ? Math.round((presents / (totalStudents * sessions.length)) * 100)
        : 0
      return {
        group,
        totalStudents,
        activePresentStudents,
        averageAttendanceRate,
        meetsMinimum: averageAttendanceRate >= attendanceMinimum,
      }
    })
    .sort(
      (a, b) =>
        b.averageAttendanceRate - a.averageAttendanceRate || a.group.localeCompare(b.group, 'en'),
    )
}

export function atRiskRegulars(
  students: readonly Pick<SummaryStudent, 'studentId'>[],
  records: readonly SummaryRecord[],
) {
  const recent = presentSessions(records).slice(-6)
  if (recent.length < 3) return []

  const marks = new Map(recent.map(([date]) => [date, new Map<string, Attendance['status']>()]))
  for (const { value } of records) {
    marks.get(value.date)?.set(value.studentId, value.status)
  }

  return students
    .flatMap(({ studentId }) => {
      const recentMarks: RecentMark[] = recent.map(([date, present]) =>
        present.has(studentId) ? 'present' : (marks.get(date)?.get(studentId) ?? 'unmarked'),
      )
      const lastPresent = recentMarks.lastIndexOf('present')
      if (lastPresent === recent.length - 1) return []
      const priorPresent = recentMarks.filter((mark) => mark === 'present').length
      if (priorPresent < 2 && priorPresent * 2 < recent.length - 1) return []
      return [
        { studentId, priorPresent, missedRecent: recent.length - 1 - lastPresent, recentMarks },
      ]
    })
    .sort((a, b) => b.priorPresent - a.priorPresent || a.studentId.localeCompare(b.studentId, 'en'))
    .slice(0, 6)
}

export function courseReadinessOverview(
  students: readonly Pick<SummaryStudent, 'studentId'>[],
  records: readonly SummaryRecord[],
  course?: SummaryCourse,
  enrollments?: readonly SummaryEnrollment[],
) {
  if (!course || !enrollments) return null

  const roster = new Set(students.map(({ studentId }) => studentId))
  const attendance = new Map<string, { present: number; total: number }>()
  for (const { value } of records) {
    const counts = attendance.get(value.studentId) ?? { present: 0, total: 0 }
    counts.present += Number(value.status === 'present')
    counts.total += 1
    attendance.set(value.studentId, counts)
  }

  const result = {
    onTrack: 0,
    atRisk: 0,
    belowMinimum: 0,
    totalActive: 0,
    handbook: 0,
    folder: 0,
    quranJuz: 0,
  }
  for (const entry of enrollments) {
    if (!entry.active || !roster.has(entry.studentId)) continue
    const counts = attendance.get(entry.studentId)
    const rate = counts ? (counts.present / counts.total) * 100 : 0
    if (rate >= course.attendanceMinimum) result.onTrack += 1
    else if (rate >= course.attendanceMinimum - 15) result.atRisk += 1
    else result.belowMinimum += 1
    result.totalActive += 1
    result.handbook += Number(entry.handbookReceived)
    result.folder += Number(entry.folderReceivedOn !== null)
    result.quranJuz += Number(entry.quranJuzReceivedOn !== null)
  }
  return result
}

export function medianRecordingMinute(entries: readonly { receivedAtMinute?: number }[]) {
  const minutes = entries
    .flatMap(({ receivedAtMinute }) => (receivedAtMinute === undefined ? [] : [receivedAtMinute]))
    .sort((a, b) => a - b)
  if (!minutes.length) return null
  const middle = Math.floor(minutes.length / 2)
  return minutes.length % 2 ? minutes[middle] : (minutes[middle - 1] + minutes[middle]) / 2
}
