import type { Attendance } from '../shared/ledger'

export function absenceHints(records: readonly { value: Attendance }[], date: string) {
  const histories = new Map<string, Attendance[]>()
  for (const { value } of records) {
    if (value.date >= date) continue
    const history = histories.get(value.studentId)
    if (history) history.push(value)
    else histories.set(value.studentId, [value])
  }
  const hints = new Map<string, string[]>()
  for (const [id, history] of histories) {
    history.sort((a, b) => b.date.localeCompare(a.date))
    const [last, previous] = history
    if (last.status !== 'absent' || history.some((mark) => mark.enrollmentId !== last.enrollmentId))
      continue
    if (previous?.status === 'absent') hints.set(id, [previous.date, last.date])
    else if (history.length >= 5 && history.slice(1, 5).every((mark) => mark.status === 'present'))
      hints.set(id, [last.date])
  }
  return hints
}
