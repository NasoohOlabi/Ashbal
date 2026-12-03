import { Button } from '@base-ui/react/button'
import { ChevronDown, ChevronLeft, ChevronRight } from 'lucide-react'
import { Fragment, useId, useState } from 'react'
import { attendanceScopeKey, statuses, type Attendance } from '../shared/ledger'
import { useLanguage } from './useLanguage'
import './AttendanceRecordingTable.css'

type Status = Attendance['status']
type StatusCounts = Record<Status, number>
type RecordingEntry = { value: Attendance; receivedAtMinute?: number }
type RecordingDay = { date: string; entries: RecordingEntry[] }

const pageSize = 6

const damascusFormat = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Asia/Damascus',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
})

function emptyCounts(): StatusCounts {
  return { present: 0, absent: 0, excused: 0 }
}

function damascusStamp(minute: number) {
  const parts = damascusFormat.formatToParts(new Date(minute * 60_000))
  const part = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((item) => item.type === type)?.value ?? ''
  return {
    date: `${part('year')}-${part('month')}-${part('day')}`,
    time: `${part('hour')}:${part('minute')}`,
  }
}

function minuteRows(entries: RecordingEntry[], sessionDate: string) {
  const buckets = new Map<number, Attendance[]>()
  const totals = emptyCounts()
  let omitted = 0
  for (const entry of entries) {
    const minute = entry.receivedAtMinute
    if (minute === undefined) {
      omitted += 1
      continue
    }
    const marks = buckets.get(minute) ?? []
    marks.push(entry.value)
    buckets.set(minute, marks)
    totals[entry.value.status] += 1
  }
  const rows = [...buckets.entries()]
    .sort(([left], [right]) => left - right)
    .map(([minute, marks]) => {
      const stamp = damascusStamp(minute)
      const counts = emptyCounts()
      for (const mark of marks) counts[mark.status] += 1
      return {
        minute,
        tone: statuses.find((status) => counts[status] === marks.length),
        time: stamp.time,
        recordedOn: stamp.date,
        otherDay: stamp.date !== sessionDate,
        marks,
      }
    })
  return { rows, totals, omitted }
}

export function AttendanceRecordingTable({
  days,
  selectedDay,
  onDayChange,
  names,
}: {
  days: RecordingDay[]
  selectedDay: string
  onDayChange: (day: string) => void
  names: ReadonlyMap<string, string>
}) {
  const { language, t } = useLanguage()
  const titleId = useId()
  const ar = language === 'ar'
  const listed = [...days].sort((a, b) => b.date.localeCompare(a.date))
  const selected = listed.find((day) => day.date === selectedDay) ?? listed[0]
  const selectedDate = selected?.date ?? ''
  const [session, setSession] = useState<{
    date: string
    page: number
    openMinute: number | null
  }>({ date: '', page: 0, openMinute: null })
  if (session.date !== selectedDate) {
    setSession({ date: selectedDate, page: 0, openMinute: null })
  }
  const openMinute = session.date === selectedDate ? session.openMinute : null
  if (!selected) return null

  const unknown = ar ? 'طالب غير معروف' : 'Unknown student'
  const { rows, totals, omitted } = minuteRows(selected.entries, selected.date)
  const pageCount = Math.max(1, Math.ceil(rows.length / pageSize))
  const storedPage = session.date === selectedDate ? session.page : 0
  const currentPage = Math.min(storedPage, pageCount - 1)
  if (session.date === selectedDate && session.page !== currentPage) {
    setSession({ date: selectedDate, page: currentPage, openMinute })
  }
  const visible = rows.slice(currentPage * pageSize, (currentPage + 1) * pageSize)
  const rangeStart = currentPage * pageSize + 1
  const rangeEnd = currentPage * pageSize + visible.length

  function showPage(nextPage: number) {
    setSession({ date: selectedDate, page: nextPage, openMinute: null })
  }

  return (
    <section aria-labelledby={titleId} className="recording-table min-w-0" dir={ar ? 'rtl' : 'ltr'}>
      <div className="recording-table-heading">
        <div className="recording-table-title">
          <h3 id={titleId} className="font-semibold">
            {ar ? 'الحضور حسب وقت التسجيل' : 'Attendance by recording time'}
          </h3>
          <p className="recording-table-zone">{ar ? 'بتوقيت دمشق' : 'Damascus time'}</p>
        </div>
        <label className="recording-table-day">
          {ar ? 'يوم الجلسة' : 'Session day'}
          <select value={selected.date} onChange={(event) => onDayChange(event.target.value)}>
            {listed.map((day) => (
              <option key={day.date} value={day.date}>
                {day.date}
              </option>
            ))}
          </select>
        </label>
      </div>
      {rows.length > 0 ? (
        <>
          <ul className="recording-table-legend">
            {statuses.map((status) => (
              <li key={status}>
                <span className={`recording-table-swatch recording-table-${status}`} />
                <span>{t(status)}</span>
                <span className="tabular-nums">{totals[status]}</span>
              </li>
            ))}
          </ul>
          <div className="recording-table-frame">
            <table aria-labelledby={titleId}>
              <colgroup>
                <col />
                <col className="recording-count-col" />
              </colgroup>
              <thead>
                <tr>
                  <th scope="col">{ar ? 'وقت التسجيل' : 'Recording time'}</th>
                  <th scope="col">{ar ? 'الطلاب' : 'Students'}</th>
                </tr>
              </thead>
              <tbody>
                {visible.map((row) => {
                  const open = openMinute === row.minute
                  const panelId = `${titleId}-${row.minute}`
                  const countId = `${panelId}-count`
                  const toggle = () =>
                    setSession({
                      date: selectedDate,
                      page: currentPage,
                      openMinute: open ? null : row.minute,
                    })
                  return (
                    <Fragment key={row.minute}>
                      <tr className="recording-minute-row" data-expanded={open}>
                        <th scope="row">
                          <Button
                            type="button"
                            className="recording-minute-toggle"
                            aria-expanded={open}
                            aria-controls={open ? panelId : undefined}
                            aria-describedby={countId}
                            onClick={toggle}
                          >
                            <span className="recording-minute-time">
                              <span
                                className={
                                  row.otherDay
                                    ? 'recording-minute-stamp recording-minute-other'
                                    : 'recording-minute-stamp'
                                }
                              >
                                <time dateTime={row.time} dir="ltr">
                                  {row.time}
                                </time>
                                {row.otherDay && (
                                  <time dateTime={row.recordedOn} dir="ltr">
                                    {row.recordedOn}
                                  </time>
                                )}
                              </span>
                              {open ? (
                                <ChevronDown size={20} aria-hidden="true" focusable="false" />
                              ) : (
                                <ChevronRight
                                  className="icon-directional"
                                  size={20}
                                  aria-hidden="true"
                                  focusable="false"
                                />
                              )}
                            </span>
                          </Button>
                        </th>
                        <td
                          id={countId}
                          onClick={toggle}
                          className={
                            row.tone
                              ? `recording-minute-count recording-table-${row.tone}`
                              : 'recording-minute-count'
                          }
                        >
                          {row.marks.length}
                        </td>
                      </tr>
                      {open && (
                        <tr>
                          <td colSpan={2}>
                            <ul id={panelId} className="recording-minute-people" role="list">
                              {row.marks.map((mark) => (
                                <li key={attendanceScopeKey(mark)}>
                                  <span dir="auto">{names.get(mark.studentId) ?? unknown}</span>
                                  <span className={`recording-table-${mark.status}`}>
                                    {t(mark.status)}
                                  </span>
                                </li>
                              ))}
                            </ul>
                          </td>
                        </tr>
                      )}
                    </Fragment>
                  )
                })}
              </tbody>
            </table>
          </div>
          {rows.length > pageSize && (
            <nav
              className="recording-pager"
              aria-label={ar ? 'صفحات وقت التسجيل' : 'Recording time pages'}
            >
              <Button
                type="button"
                className="icon-button shrink-0"
                aria-label={ar ? 'الأوقات السابقة' : 'Previous times'}
                title={ar ? 'الأوقات السابقة' : 'Previous times'}
                disabled={currentPage === 0}
                onClick={() => showPage(currentPage - 1)}
              >
                <ChevronLeft
                  className="icon-directional"
                  size={20}
                  aria-hidden="true"
                  focusable="false"
                />
              </Button>
              <span dir="ltr" className="recording-table-range" aria-live="polite">
                {rangeStart}–{rangeEnd} / {rows.length}
              </span>
              <Button
                type="button"
                className="icon-button shrink-0"
                aria-label={ar ? 'الأوقات التالية' : 'Next times'}
                title={ar ? 'الأوقات التالية' : 'Next times'}
                disabled={currentPage >= pageCount - 1}
                onClick={() => showPage(currentPage + 1)}
              >
                <ChevronRight
                  className="icon-directional"
                  size={20}
                  aria-hidden="true"
                  focusable="false"
                />
              </Button>
            </nav>
          )}
        </>
      ) : (
        <p className="muted">
          {ar ? 'لا توجد أوقات تسجيل لهذه الجلسة.' : 'No recording times for this session.'}
        </p>
      )}
      {omitted > 0 && (
        <p className="muted">
          {ar ? `${omitted} بلا وقت تسجيل.` : `${omitted} without a recording time.`}
        </p>
      )}
    </section>
  )
}
