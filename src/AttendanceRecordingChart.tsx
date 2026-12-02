import { useId } from 'react'
import { statuses, type Attendance } from '../shared/ledger'
import { useLanguage } from './useLanguage'
import './AttendanceRecordingChart.css'

type Status = Attendance['status']
type RecordingEntry = { value: Pick<Attendance, 'status'>; receivedAtMinute?: number }
type RecordingDay = { date: string; entries: RecordingEntry[] }
type StatusCounts = Record<Status, number>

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

function minuteBars(entries: RecordingEntry[], sessionDate: string) {
  const buckets = new Map<number, StatusCounts>()
  let omitted = 0
  for (const entry of entries) {
    const minute = entry.receivedAtMinute
    if (minute === undefined) {
      omitted += 1
      continue
    }
    const bucket = buckets.get(minute) ?? emptyCounts()
    bucket[entry.value.status] += 1
    buckets.set(minute, bucket)
  }
  const bars = [...buckets.entries()]
    .sort(([left], [right]) => left - right)
    .map(([minute, counts]) => {
      const stamp = damascusStamp(minute)
      return {
        minute,
        ...counts,
        total: counts.present + counts.absent + counts.excused,
        time: stamp.time,
        recordedOn: stamp.date,
        otherDay: stamp.date !== sessionDate,
      }
    })
  return { bars, omitted }
}

export function AttendanceRecordingChart({
  days,
  selectedDay,
  onDayChange,
}: {
  days: RecordingDay[]
  selectedDay: string
  onDayChange: (day: string) => void
}) {
  const { language, t } = useLanguage()
  const titleId = useId()
  const ar = language === 'ar'
  const listed = [...days].sort((a, b) => b.date.localeCompare(a.date))
  const selected = listed.find((day) => day.date === selectedDay) ?? listed[0]
  if (!selected) return null
  const { bars, omitted } = minuteBars(selected.entries, selected.date)
  const totals = emptyCounts()
  for (const bar of bars) {
    for (const status of statuses) totals[status] += bar[status]
  }
  const maxTotal = bars.reduce((highest, bar) => Math.max(highest, bar.total), 1)
  const statusText = (counts: StatusCounts) =>
    statuses.map((status) => `${t(status)} ${counts[status]}`).join(ar ? '، ' : ', ')

  return (
    <section aria-labelledby={titleId} className="recording-chart min-w-0" dir={ar ? 'rtl' : 'ltr'}>
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
        <h3 id={titleId} className="min-w-0 font-semibold">
          {ar ? 'الحضور حسب وقت التسجيل' : 'Attendance by recording time'}
        </h3>
        <label className="recording-chart-day">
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
      {bars.length > 0 ? (
        <>
          <ul className="recording-chart-legend">
            {statuses.map((status) => (
              <li key={status}>
                <span className={`recording-chart-swatch recording-chart-${status}`} />
                <span>{t(status)}</span>
                <span className="tabular-nums">{totals[status]}</span>
              </li>
            ))}
          </ul>
          <div
            className="overflow-x-auto pt-6 pb-2"
            tabIndex={0}
            role="group"
            aria-label={ar ? 'دقائق التسجيل' : 'Recording minutes'}
          >
            <ol className="flex w-max min-w-full" role="list">
              {bars.map((bar) => (
                <li
                  key={bar.minute}
                  title={statusText(bar)}
                  className={
                    bar.otherDay
                      ? 'recording-chart-other-day min-w-24 flex-1 text-center'
                      : 'min-w-24 flex-1 text-center'
                  }
                >
                  <div className="summary-trend-plot box-content flex h-24 items-end justify-center">
                    <div
                      className="relative min-h-px w-8"
                      style={{ height: `${(bar.total / maxTotal) * 100}%` }}
                    >
                      <span className="summary-trend-count absolute inset-x-0 bottom-full z-10 flex justify-center pb-1 text-sm leading-5 font-semibold tabular-nums">
                        <span className="sr-only">{statusText(bar)} </span>
                        <span>{bar.total}</span>
                      </span>
                      <div
                        className="flex h-full min-h-px flex-col-reverse overflow-hidden rounded-t-sm"
                        aria-hidden="true"
                      >
                        {statuses.map((status) =>
                          bar[status] > 0 ? (
                            <span
                              key={status}
                              className={`recording-chart-segment recording-chart-${status}`}
                              style={{ flexGrow: bar[status] }}
                            />
                          ) : null,
                        )}
                      </div>
                    </div>
                  </div>
                  <div className="recording-chart-stamp mx-auto mt-2 w-fit">
                    <time
                      dateTime={bar.time}
                      dir="ltr"
                      className="summary-trend-label block text-xs tabular-nums whitespace-nowrap"
                    >
                      {bar.time}
                    </time>
                    {bar.otherDay && (
                      <time
                        dateTime={bar.recordedOn}
                        dir="ltr"
                        className="summary-trend-label block text-xs tabular-nums whitespace-nowrap"
                      >
                        {bar.recordedOn}
                      </time>
                    )}
                  </div>
                </li>
              ))}
            </ol>
          </div>
          <p className="summary-trend-label text-xs">{ar ? 'بتوقيت دمشق' : 'Damascus time'}</p>
          {omitted > 0 && (
            <p className="muted">
              {ar ? `${omitted} بلا وقت تسجيل.` : `${omitted} without a recording time.`}
            </p>
          )}
        </>
      ) : (
        <p className="muted">
          {ar ? 'لا توجد أوقات تسجيل لهذه الجلسة.' : 'No recording times for this session.'}
        </p>
      )}
    </section>
  )
}
