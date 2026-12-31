import assert from 'node:assert/strict'
import type { Attendance } from '../shared/ledger'
import {
  atRiskRegulars,
  courseReadinessOverview,
  dailyRetentionBreakdown,
  groupAttendanceSummary,
  medianRecordingMinute,
  weekdayAttendanceAverages,
} from '../shared/summaryAnalytics'

// Keep this suite runnable by both Bun and the repository's Vitest gate.
const runner = process.versions.bun ? await import('node:test') : await import('vitest-runner')
const test: (name: string, run: () => void) => void = runner.test

function mark(date: string, studentId: string, status: Attendance['status'] = 'present') {
  return { value: { kind: 'attendance', date, studentId, status } satisfies Attendance }
}

test('daily retention counts first arrivals, consecutive runs, returns and drop-offs', () => {
  const rows = [
    mark('2026-01-08', 'persisted'),
    mark('2026-01-08', 'returner'),
    mark('2026-01-08', 'new'),
    mark('2026-01-04', 'returner', 'absent'),
    mark('2026-01-07', 'persisted'),
    mark('2026-01-07', 'drops'),
    mark('2026-01-03', 'persisted'),
    mark('2026-01-03', 'returner'),
    mark('2026-01-03', 'persisted'),
  ]
  assert.deepEqual(dailyRetentionBreakdown(rows), [
    {
      date: '2026-01-03',
      total: 2,
      streak: 0,
      repeat: 0,
      returned: 0,
      first: 2,
      droppedFromPrev: 0,
    },
    {
      date: '2026-01-07',
      total: 2,
      streak: 0,
      repeat: 1,
      returned: 0,
      first: 1,
      droppedFromPrev: 1,
    },
    {
      date: '2026-01-08',
      total: 3,
      streak: 1,
      repeat: 0,
      returned: 1,
      first: 1,
      droppedFromPrev: 1,
    },
  ])
})

test('weekday averages follow Saturday-to-Friday UTC order and skip zero-present dates', () => {
  const days = weekdayAttendanceAverages([
    mark('2026-01-03', 'a'),
    mark('2026-01-10', 'a'),
    mark('2026-01-10', 'b'),
    mark('2026-01-10', 'c'),
    mark('2026-01-04', 'a'),
    mark('2026-01-11', 'a', 'absent'),
    mark('2026-01-09', 'b', 'excused'),
  ])
  assert.deepEqual(
    days.map(({ dayOfWeek }) => dayOfWeek),
    [6, 0, 1, 2, 3, 4, 5],
  )
  assert.deepEqual(days[0], { dayOfWeek: 6, sessions: 2, averagePresent: 2, totalPresent: 4 })
  assert.deepEqual(days[1], { dayOfWeek: 0, sessions: 1, averagePresent: 1, totalPresent: 1 })
  assert.deepEqual(days[6], { dayOfWeek: 5, sessions: 0, averagePresent: 0, totalPresent: 0 })
})

test('group averages include students without marks and all dates with some attendance', () => {
  const rows = [
    mark('2026-01-03', 'a'),
    mark('2026-01-04', 'a'),
    mark('2026-01-05', 'a'),
    mark('2026-01-03', 'c'),
    mark('2026-01-04', 'd'),
    mark('2026-01-06', 'e', 'absent'),
  ]
  const students = [
    { studentId: 'a', group: 'Unrelated', groupName: ' Zeta ' },
    { studentId: 'b', group: 'Zeta' },
    { studentId: 'c', group: 'Gamma' },
    { studentId: 'd', group: 'Alpha' },
    { studentId: 'e', group: ' ' },
  ]
  assert.deepEqual(groupAttendanceSummary(students, rows, 50), [
    {
      group: 'Zeta',
      totalStudents: 2,
      activePresentStudents: 1,
      averageAttendanceRate: 50,
      meetsMinimum: true,
    },
    {
      group: 'Alpha',
      totalStudents: 1,
      activePresentStudents: 1,
      averageAttendanceRate: 33,
      meetsMinimum: false,
    },
    {
      group: 'Gamma',
      totalStudents: 1,
      activePresentStudents: 1,
      averageAttendanceRate: 33,
      meetsMinimum: false,
    },
  ])
})

test('follow-up uses the latest six present sessions and distinguishes missed marks', () => {
  const days = Array.from({ length: 7 }, (_, index) => `2026-01-0${index + 1}`)
  const regulars = ['regular', 'visitor', 'returning']
  const students = ['anchor', ...regulars].map((studentId) => ({ studentId }))
  const rows = [
    ...days.map((day) => mark(day, 'anchor')),
    ...days.slice(1, 4).map((day) => mark(day, 'regular')),
    mark(days[4], 'regular', 'excused'),
    mark(days[6], 'regular', 'absent'),
    mark(days[0], 'visitor'),
    mark(days[1], 'visitor'),
    mark(days[1], 'returning'),
    mark(days[2], 'returning'),
    mark(days[6], 'returning'),
    mark('2026-01-10', 'anchor', 'absent'),
  ]
  assert.deepEqual(atRiskRegulars(students, rows), [
    {
      studentId: 'regular',
      priorPresent: 3,
      missedRecent: 3,
      recentMarks: ['present', 'present', 'present', 'excused', 'unmarked', 'absent'],
    },
  ])
  assert.deepEqual(atRiskRegulars(students, rows.slice(0, 2)), [])

  const smallWindow = [
    ...days.slice(0, 3).map((day) => mark(day, 'anchor')),
    mark(days[0], 'visitor'),
  ]
  assert.equal(atRiskRegulars(students, smallWindow)[0]?.priorPresent, 1)

  const manyRegulars = Array.from({ length: 8 }, (_, index) => ({ studentId: `learner-${index}` }))
  const manyMarks = manyRegulars.flatMap(({ studentId }) => [
    mark(days[0], studentId),
    mark(days[1], studentId),
  ])
  assert.equal(atRiskRegulars(manyRegulars, [...smallWindow, ...manyMarks]).length, 6)
})

test('readiness includes exact threshold boundaries and counts active receipts only', () => {
  const students = ['on', 'risk', 'below', 'withdrawn', 'unmarked'].map((studentId) => ({
    studentId,
  }))
  const enrollment = (studentId: string) => ({
    studentId,
    active: true,
    practical: null,
    theory: null,
    handbookReceived: false,
    folderReceivedOn: null,
    quranJuzReceivedOn: null,
  })
  const enrollments = [
    ...students.map(({ studentId }) => enrollment(studentId)),
    enrollment('outside-roster'),
  ]
  enrollments[0] = { ...enrollments[0], handbookReceived: true }
  const activeReceipts = [
    enrollments[0],
    { ...enrollments[1], folderReceivedOn: '2026-01-01' },
    { ...enrollments[2], quranJuzReceivedOn: '2026-01-01' },
    { ...enrollments[3], active: false, handbookReceived: true },
    enrollments[4],
    enrollments[5],
  ]
  const rows = ['on', 'risk', 'below'].flatMap((studentId, studentIndex) =>
    Array.from({ length: 20 }, (_, index) =>
      mark(
        `2026-01-${String(index + 1).padStart(2, '0')}`,
        studentId,
        index < [14, 11, 10][studentIndex] ? 'present' : 'excused',
      ),
    ),
  )
  const course = { attendanceMinimum: 70, practicalMinimum: 80, theoryMinimum: 80 }
  assert.deepEqual(courseReadinessOverview(students, rows, course, activeReceipts), {
    onTrack: 1,
    atRisk: 1,
    belowMinimum: 2,
    totalActive: 4,
    handbook: 1,
    folder: 1,
    quranJuz: 1,
  })
  assert.equal(courseReadinessOverview(students, rows, course), null)
})

test('recording median ignores entries without timestamps and preserves half minutes', () => {
  assert.equal(medianRecordingMinute([{}, {}]), null)
  assert.equal(medianRecordingMinute([{}, { receivedAtMinute: 0 }]), 0)
  assert.equal(
    medianRecordingMinute([
      { receivedAtMinute: 18 },
      {},
      { receivedAtMinute: 12 },
      { receivedAtMinute: 14 },
    ]),
    14,
  )
  assert.equal(medianRecordingMinute([{ receivedAtMinute: 19 }, { receivedAtMinute: 12 }]), 15.5)
})
