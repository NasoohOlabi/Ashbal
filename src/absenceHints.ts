import type { Attendance } from '../shared/ledger'

export function absenceHintFormatter(today: string, language: string) {
  const reference = Date.parse(today)
  const day = 86_400_000
  const weekday = new Intl.DateTimeFormat(language, { weekday: 'long', timeZone: 'UTC' })
  const relative = new Intl.RelativeTimeFormat(language, { numeric: 'auto' })

  const list = new Intl.ListFormat(language, { type: 'conjunction' })

  return (dates: readonly string[]) => {
    const times = dates.map(Date.parse)
    if (times.length === 2 && times[0] === reference - 2 * day && times[1] === reference - day) {
      return language === 'ar' ? 'آخر يومين' : 'the last two days'
    }
    return list.format(
      times.map((time) => {
        const offset = (time - reference) / day
        if (offset === -2) return language === 'ar' ? 'أول أمس' : 'the day before yesterday'
        if (offset >= -7 && offset <= -3) return weekday.format(time)
        return relative.format(offset, 'day')
      }),
    )
  }
}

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
