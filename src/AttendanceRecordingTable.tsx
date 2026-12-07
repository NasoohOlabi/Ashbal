import { Button } from '@base-ui/react/button'
import { ChevronDown, ChevronLeft, ChevronRight } from 'lucide-react'
import { Fragment, useId, useState } from 'react'
import { attendanceScopeKey, statuses, type Attendance } from '../shared/ledger'
import { medianRecordingMinute } from '../shared/summaryAnalytics'
import { useLanguage } from './useLanguage'
import './AttendanceRecordingTable.css'

type Status = Attendance['status']
type StatusCounts = Record<Status, number>
type RecordingEntry = { value: Attendance; receivedAtMinute?: number }
type RecordingDay = { date: string; entries: RecordingEntry[] }
type RecordingWindow = {
  startMinute: number
  timeRange: string
  recordedOn: string
  count: number
  counts: StatusCounts
  minutes: { minute: number; time: string; marks: Attendance[] }[]
}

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

function recordingWindows(entries: RecordingEntry[]) {
  const marksByMinute = new Map<number, Attendance[]>()
  const totals = emptyCounts()
  let omitted = 0
  for (const entry of entries) {
    const minute = entry.receivedAtMinute
    if (minute === undefined) {
      omitted += 1
      continue
    }
    const marks = marksByMinute.get(minute) ?? []
    marks.push(entry.value)
    marksByMinute.set(minute, marks)
    totals[entry.value.status] += 1
  }
  const windows = new Map<number, RecordingWindow>()
  for (const [minute, marks] of [...marksByMinute].sort(([left], [right]) => left - right)) {
    const { date, time } = damascusStamp(minute)
    const hourAndTens = time.slice(0, -1)
    const startMinute = minute - Number(time.slice(-1))
    const row: RecordingWindow = windows.get(startMinute) ?? {
      startMinute,
      timeRange: `${hourAndTens}0–${hourAndTens}9`,
      recordedOn: date,
      count: 0,
      counts: emptyCounts(),
      minutes: [],
    }
    row.minutes.push({ minute, time, marks })
    row.count += marks.length
    for (const mark of marks) row.counts[mark.status] += 1
    windows.set(startMinute, row)
  }
  return { rows: [...windows.values()], totals, omitted }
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
    openWindow: number | null
  }>({ date: '', page: 0, openWindow: null })
  if (session.date !== selectedDate) {
    setSession({ date: selectedDate, page: 0, openWindow: null })
  }
  const openWindow = session.date === selectedDate ? session.openWindow : null
  if (!selected) return null

  const unknown = ar ? 'طالب غير معروف' : 'Unknown student'
  const { rows, totals, omitted } = recordingWindows(selected.entries)
  const maxWindowCount = rows.reduce((max, row) => Math.max(max, row.count), 1)
  const median = medianRecordingMinute(selected.entries)
  const medianTime = median === null ? null : damascusStamp(median).time
  const pageCount = Math.max(1, Math.ceil(rows.length / pageSize))
  const storedPage = session.date === selectedDate ? session.page : 0
  const currentPage = Math.min(storedPage, pageCount - 1)
  if (session.date === selectedDate && session.page !== currentPage) {
    setSession({ date: selectedDate, page: currentPage, openWindow })
  }
  const visible = rows.slice(currentPage * pageSize, (currentPage + 1) * pageSize)
  const rangeStart = currentPage * pageSize + 1
  const rangeEnd = currentPage * pageSize + visible.length

  function showPage(nextPage: number) {
    setSession({ date: selectedDate, page: nextPage, openWindow: null })
  }

  return (
    <section aria-labelledby={titleId} className="recording-table min-w-0" dir={ar ? 'rtl' : 'ltr'}>
      <div className="recording-table-heading">
        <div className="recording-table-title">
          <h3 id={titleId} className="font-semibold">
            {ar ? 'الحضور حسب وقت التسجيل' : 'Attendance by recording time'}
          </h3>
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <p className="recording-table-zone">{ar ? 'بتوقيت دمشق' : 'Damascus time'}</p>
            {medianTime && (
              <span className="recording-table-median">
                {ar ? 'الوسيط' : 'Median'}{' '}
                <time dateTime={medianTime} dir="ltr">
                  {medianTime}
                </time>
              </span>
            )}
          </div>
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
              <li key={status} className={totals[status] === 0 ? 'opacity-45' : undefined}>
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
                  const open = openWindow === row.startMinute
                  const otherDay = row.recordedOn !== selectedDate
                  const tone = statuses.find((status) => row.counts[status] === row.count)
                  const panelId = `${titleId}-${row.startMinute}`
                  const countId = `${panelId}-count`
                  const toggle = () =>
                    setSession({
                      date: selectedDate,
                      page: currentPage,
                      openWindow: open ? null : row.startMinute,
                    })
                  return (
                    <Fragment key={row.startMinute}>
                      <tr className="recording-window-row" data-expanded={open}>
                        <th scope="row">
                          <Button
                            type="button"
                            className="recording-window-toggle"
                            aria-expanded={open}
                            aria-controls={open ? panelId : undefined}
                            aria-describedby={countId}
                            onClick={toggle}
                          >
                            <span className="recording-window-time">
                              <span
                                className={
                                  otherDay
                                    ? 'recording-window-stamp recording-window-other'
                                    : 'recording-window-stamp'
                                }
                              >
                                <span dir="ltr">{row.timeRange}</span>
                                {otherDay && (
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
                            tone
                              ? `recording-window-count recording-table-${tone}`
                              : 'recording-window-count'
                          }
                        >
                          <span className="recording-window-arrival">
                            <span
                              className="recording-window-arrival-fill"
                              aria-hidden="true"
                              style={{ inlineSize: `${(row.count / maxWindowCount) * 100}%` }}
                            />
                            <span className="relative">{row.count}</span>
                          </span>
                        </td>
                      </tr>
                      {open && (
                        <tr>
                          <td colSpan={2}>
                            <div id={panelId} className="recording-window-breakdown">
                              {row.minutes.map(({ minute, time, marks }) => (
                                <div key={minute} className="recording-minute-detail">
                                  <h4 className="recording-minute-heading">
                                    <time dateTime={time} dir="ltr">
                                      {time}
                                    </time>
                                  </h4>
                                  <ul className="recording-minute-people" role="list">
                                    {marks.map((mark) => (
                                      <li key={attendanceScopeKey(mark)}>
                                        <span dir="auto">
                                          {names.get(mark.studentId) ?? unknown}
                                        </span>
                                        <span className={`recording-table-${mark.status}`}>
                                          {t(mark.status)}
                                        </span>
                                      </li>
                                    ))}
                                  </ul>
                                </div>
                              ))}
                            </div>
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
