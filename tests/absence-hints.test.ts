import { expect, test } from 'vitest-runner'
import { absenceHints } from '../src/absenceHints'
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
