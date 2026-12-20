import { expect, test } from 'vitest-runner'
import { effectiveAttendance } from '../shared/effectiveAttendance'
import { makeEvent, projectEvents, type LedgerEvent } from '../shared/ledger'
import { courseAttendance } from '../shared/courseGrading'
import { enrollmentSchema } from '../shared/neon'

const date = '2026-12-12'
const courseId = crypto.randomUUID()
function member() {
  return enrollmentSchema.parse({
    id: crypto.randomUUID(),
    studentId: crypto.randomUUID(),
    courseId,
    level: '',
    practical: null,
    theory: null,
  })
}
const first = member()
const second = member()
const students = [first, second].map(({ studentId }) => ({ studentId, active: true }))
const mark = (entry: typeof first, status: 'early' | 'present' | 'excused' | null, day = date) =>
  makeEvent('Teacher', {
    kind: 'attendance',
    studentId: entry.studentId,
    enrollmentId: entry.id,
    date: day,
    status,
  })
const reverse = (event: LedgerEvent) =>
  makeEvent('Teacher', { kind: 'reversal', targetId: event.id, reason: 'Correction' })

test('one mark establishes a session and a blank affects the rate without a ledger write', () => {
  const events = [mark(first, 'early'), mark(second, 'present', '2026-12-11')]
  const ledger = projectEvents(events)
  const records = effectiveAttendance(ledger.attendance, [first, second], students)
  expect(courseAttendance(records, second)).toMatchObject({ present: 1, absent: 1, ratio: 50 })
  expect(
    records.find(({ value }) => value.studentId === second.studentId && value.date === date),
  ).toEqual({
    inferred: true,
    value: {
      kind: 'attendance',
      studentId: second.studentId,
      enrollmentId: second.id,
      date,
      status: 'absent',
    },
  })
  expect(ledger.attendanceVersions.size).toBe(2)
  expect(ledger.events).toEqual(events)
})

test('clears and corrections recalculate blanks only while a mark survives', () => {
  const present = mark(first, 'present')
  const excused = mark(second, 'excused')
  const clear = mark(second, null)
  const records = (...events: LedgerEvent[]) =>
    effectiveAttendance(projectEvents(events).attendance, [first, second], students).map(
      ({ value }) => value.status,
    )
  expect(records()).toEqual([])
  expect(records(present, excused)).toEqual(['present', 'excused'])
  expect(records(present, excused, clear)).toEqual(['present', 'absent'])
  expect(records(present, excused, clear, reverse(clear))).toEqual(['present', 'excused'])
  expect(records(present, excused, clear, reverse(present))).toEqual([])
})

test('a filtered roster still sees the session, with no inference outside saved active membership', () => {
  const records = projectEvents([mark(first, 'present')]).attendance
  for (const extra of [
    { ...second, active: false },
    { ...second, provisional: true },
    { ...second, courseId: crypto.randomUUID() },
  ])
    expect(effectiveAttendance(records, [first, extra], students)).toEqual(records)
  for (const student of [
    { ...students[1], active: false },
    { ...students[1], deleted: true },
  ]) {
    expect(effectiveAttendance(records, [first, second], [student])).toEqual(records)
  }
  const filtered = effectiveAttendance(records, [first, second], [students[1]])
  const focused = effectiveAttendance([], [first, second], [students[1]], { [second.id]: [date] })
  expect(focused).toEqual(filtered.filter((record) => record.inferred))
  expect(focused).toHaveLength(1)
  const historical = [{ value: { ...records[0].value, enrollmentId: undefined } }]
  expect(effectiveAttendance(historical, [first, second], students)).toEqual(historical)
})

test('focused peer sessions can have the same count but different dates from a student', () => {
  const records = projectEvents([mark(first, 'present')]).attendance
  const peerDate = '2026-12-11'
  const result = effectiveAttendance(records, [first], students, { [first.id]: [peerDate] })
  expect(result).toEqual([
    ...records,
    {
      inferred: true,
      value: {
        kind: 'attendance',
        studentId: first.studentId,
        enrollmentId: first.id,
        date: peerDate,
        status: 'absent',
      },
    },
  ])
  expect(effectiveAttendance(records, [first], students, { [first.id]: [] })).toEqual(records)
})
