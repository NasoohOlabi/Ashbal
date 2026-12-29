import { expect, test } from 'vitest-runner'
import { absenceHintDayFormatter, absenceHints } from '../src/absenceHints'
import type { Status } from '../shared/ledger'

function hint(...statuses: Status[]) {
  const records = statuses.map((status, i) => ({
    value: { kind: 'attendance' as const, studentId: 'a', date: '2026-01-0' + (i + 1), status },
  }))
  return absenceHints(records.reverse(), '2026-01-06').get('a')
}

test('asks about the last two absences, ignoring the selected date and future marks', () => {
  expect(hint('present', 'excused', 'present', 'absent', 'absent', 'present', 'present')).toEqual([
    '2026-01-04',
    '2026-01-05',
  ])
})
test('flags a single absence only after four consecutive check-ins', () => {
  expect(hint('present', 'present', 'present', 'present', 'absent')).toEqual(['2026-01-05'])
  expect(hint('present', 'present', 'present', 'absent')).toBeUndefined()
  expect(hint('absent', 'excused', 'absent')).toBeUndefined()
  expect(hint('absent', 'absent', 'present')).toBeUndefined()
})

test('switches from relative days to weekdays and back across a month boundary', () => {
  const dates = ['2026-03-01', '2026-02-28', '2026-02-27', '2026-02-22']
  expect(dates.map(absenceHintDayFormatter('2026-03-02', 'en'))).toEqual([
    'yesterday',
    'the day before yesterday',
    'Friday',
    '8 days ago',
  ])
  expect(dates.map(absenceHintDayFormatter('2026-03-02', 'ar'))).toEqual([
    'أمس',
    'أول أمس',
    'الجمعة',
    'قبل 8 أيام',
  ])
})
