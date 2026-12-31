import { Button } from '@base-ui/react/button'
import { Popover } from '@base-ui/react/popover'
import { useDeferredValue, useId, useState, type ComponentProps } from 'react'
import type { AttendanceHistogramBucket } from '../shared/attendanceHistogram'
import { rankAbsenceSessions } from '../shared/attendanceInsights'
import type { AttendanceRecord } from '../shared/effectiveAttendance'
import type { NeonRosterStudent } from '../shared/neon'
import {
  atRiskRegulars,
  courseReadinessOverview,
  dailyRetentionBreakdown,
  groupAttendanceSummary,
  weekdayAttendanceAverages,
} from '../shared/summaryAnalytics'
import { AttendanceHistogram } from './AttendanceHistogram'
import { AttendanceRecordingTable } from './AttendanceRecordingTable'
import { AttendanceTrend } from './AttendanceTrend'
import { StationCompetitionChart } from './StationCompetitionChart'
import { setQuery, useQueryState } from './queryState'
import { studentDisplayName } from './studentSearch'
import { useLanguage } from './useLanguage'
import './SummaryInsights.css'

export function SummaryInsights(props: ComponentProps<typeof DetailCharts>) {
  // Put the totals, roster and export action in the first paint. Rendering
  // a long series can then yield to input without ever showing stale data.
  const ready = useDeferredValue(true, false)
  return ready ? <DetailCharts {...props} /> : <div aria-busy="true" className="min-h-64" />
}

function DetailCharts({
  students,
  records,
  histogram,
  courseId,
  userId,
  course,
  enrollments,
  selectedDaysBucket,
  onSelectDaysBucket,
  onOpenStudent,
}: {
  courseId?: string
  userId?: string
  students: NeonRosterStudent[]
  records: AttendanceRecord[]
  histogram: AttendanceHistogramBucket[]
  course?: { attendanceMinimum: number; practicalMinimum: number; theoryMinimum: number }
  enrollments?: {
    studentId: string
    active: boolean
    practical: number | null
    theory: number | null
    handbookReceived: boolean
    folderReceivedOn: string | null
    quranJuzReceivedOn: string | null
  }[]
  selectedDaysBucket?: number | null
  onSelectDaysBucket?: (days: number | null) => void
  onOpenStudent?: (studentId: string, trigger: HTMLElement) => void
}) {
  const { language, t } = useLanguage()
  const insightsId = useId()
  const { recordingDay } = useQueryState()
  const [openDates, setOpenDates] = useState<string[]>([])
  const [showRemaining, setShowRemaining] = useState(false)
  const ar = language === 'ar'
  const names = new Map(students.map((student) => [student.studentId, studentDisplayName(student)]))
  const grouped = new Map<
    string,
    { date: string; entries: AttendanceRecord[]; present: number; absent: number; excused: number }
  >()
  for (const record of records) {
    const { date, status } = record.value
    const day = grouped.get(date) ?? { date, entries: [], present: 0, absent: 0, excused: 0 }
    day.entries.push(record)
    day[status] += 1
    grouped.set(date, day)
  }
  const sessionDates = [...grouped.keys()].sort().reverse()
  const activeRecordingDay = grouped.has(recordingDay) ? recordingDay : sessionDates[0]
  const selected = grouped.get(activeRecordingDay)
  const dates = rankAbsenceSessions([...grouped.values()])
  const recordings = dates
    .map(({ date, entries }) => ({
      date,
      entries: entries.filter((entry) => !entry.inferred),
    }))
    .filter((day) => day.entries.length)
  const max = Math.max(1, ...dates.map((date) => date.absent))
  const breakdown = dailyRetentionBreakdown(records)
  const weekdays = breakdown.length >= 3 ? weekdayAttendanceAverages(records) : []
  const minimum = course?.attendanceMinimum ?? 70
  const groups = breakdown.length ? groupAttendanceSummary(students, records, minimum) : []
  const regulars = atRiskRegulars(students, records)
  const recentDates = breakdown.slice(-6)
  const readiness = breakdown.length
    ? courseReadinessOverview(students, records, course, enrollments)
    : null
  const changeRecordingDay = (day: string) => setQuery({ recordingDay: day })

  function dateRow(day: (typeof dates)[number]) {
    return (
      <li key={day.date} className="border-b border-slate-300 py-3 @min-[72rem]/overview:py-1.5">
        <details
          onToggle={(event) => {
            const open = event.currentTarget.open
            setOpenDates((previous) =>
              open
                ? [...previous.filter((date) => date !== day.date), day.date]
                : previous.filter((date) => date !== day.date),
            )
          }}
        >
          <summary className="cursor-pointer min-h-11 py-2">
            <time dateTime={day.date} dir="ltr">
              {day.date}
            </time>
            {' · '}
            {ar
              ? `غائب: ${day.absent}، بعذر: ${day.excused}، مسجل: ${day.entries.length}`
              : `Absent: ${day.absent}, Excused: ${day.excused}, Recorded: ${day.entries.length}`}
          </summary>
          {openDates.includes(day.date) && (
            <ul className="space-y-1 pt-2">
              {day.entries.map(({ value }) => (
                <li
                  key={`${value.studentId}:${value.enrollmentId ?? ''}`}
                  className="flex flex-wrap justify-between gap-2"
                >
                  <span dir="auto">
                    {names.get(value.studentId) ?? (ar ? 'طالب غير معروف' : 'Unknown student')}
                  </span>
                  <span>{t(value.status)}</span>
                </li>
              ))}
            </ul>
          )}
        </details>
        <meter
          className="summary-insights-meter w-full @min-[72rem]/overview:block"
          min={0}
          max={max}
          value={day.absent}
          aria-label={
            ar ? `الغياب في ${day.date}: ${day.absent}` : `Absences on ${day.date}: ${day.absent}`
          }
        />
      </li>
    )
  }

  const absences = (
    <section
      className="summary-insight-card"
      aria-label={ar ? 'الغياب حسب الجلسة' : 'Absences by session'}
    >
      <h3 className="font-semibold">{ar ? 'الغياب حسب الجلسة' : 'Absences by session'}</h3>
      <p className="muted">
        {ar
          ? 'يُحسب الطالب المسجّل غائبًا إذا لم يُسجَّل حضوره أو عذره. افتح التاريخ لعرض الأسماء والحالات.'
          : 'Enrolled students count as absent unless present or excused. Open a date to see names and marks.'}
      </p>
      {!dates.length ? (
        <p className="muted">{ar ? 'لا توجد سجلات حضور بعد.' : 'No attendance records yet.'}</p>
      ) : (
        <>
          {dates.every((date) => date.absent === 0) && (
            <p className="muted">{ar ? 'لا توجد حالات غياب.' : 'No absences.'}</p>
          )}
          <ol>{dates.slice(0, 5).map(dateRow)}</ol>
          {dates.length > 5 && (
            <details
              className="mt-3"
              onToggle={(event) => {
                const open = event.currentTarget.open
                setShowRemaining(open)
                if (!open) {
                  const remaining = new Set(dates.slice(5).map((day) => day.date))
                  setOpenDates((previous) => previous.filter((date) => !remaining.has(date)))
                }
              }}
            >
              <summary className="cursor-pointer min-h-11 py-2">
                {ar ? 'عرض بقية التواريخ' : 'Show remaining dates'}
              </summary>
              {showRemaining && <ol>{dates.slice(5).map(dateRow)}</ol>}
            </details>
          )}
        </>
      )}
    </section>
  )

  return (
    <div className="summary-insights">
      {breakdown.length > 0 && (
        <div className="summary-insight-card">
          <AttendanceTrend
            days={breakdown.map(({ date, total }) => ({ date, present: total }))}
            breakdown={breakdown}
            selectedDate={activeRecordingDay}
            onSelectDate={changeRecordingDay}
          />
          {selected && (
            <div className="mt-3 flex flex-wrap items-center gap-3 text-sm">
              <select
                aria-label={ar ? 'تاريخ الحضور' : 'Attendance date'}
                className="min-h-11 rounded-lg border border-slate-300 px-2"
                dir="ltr"
                value={selected.date}
                onChange={(event) => changeRecordingDay(event.target.value)}
              >
                {sessionDates.map((date) => (
                  <option key={date} value={date}>
                    {date}
                  </option>
                ))}
              </select>
              <div aria-live="polite" className="flex flex-wrap gap-x-3 gap-y-1">
                <span>
                  {ar ? 'حاضر' : 'Present'} <strong>{selected.present}</strong>
                </span>
                <span>
                  {ar ? 'غائب' : 'Absent'} <strong>{selected.absent}</strong>
                </span>
                <span>
                  {ar ? 'بعذر' : 'Excused'} <strong>{selected.excused}</strong>
                </span>
              </div>
            </div>
          )}
        </div>
      )}
      {histogram.length > 0 && (
        <div className="summary-insight-card">
          <AttendanceHistogram
            buckets={histogram}
            selectedDays={selectedDaysBucket}
            onSelectDays={onSelectDaysBucket}
          />
        </div>
      )}
      {recordings.length > 0 && (
        <div className="summary-insight-card">
          <AttendanceRecordingTable
            days={recordings}
            selectedDay={recordingDay}
            onDayChange={changeRecordingDay}
            names={names}
          />
        </div>
      )}
      {courseId && userId && (
        <StationCompetitionChart
          courseId={courseId}
          userId={userId}
          ar={ar}
          defaultMode="auto"
          framed
        />
      )}
      {weekdays.length > 0 && (
        <WeekdayPattern id={`${insightsId}-weekdays`} weekdays={weekdays} ar={ar} />
      )}
      {groups.length >= 2 && (
        <GroupComparison id={`${insightsId}-groups`} groups={groups} minimum={minimum} ar={ar} />
      )}
      {regulars.length > 0 && (
        <section className="summary-insight-card" aria-labelledby={`${insightsId}-regulars`}>
          <h3 id={`${insightsId}-regulars`} className="font-semibold">
            {ar ? 'منتظمون غابوا مؤخرًا' : 'Regulars to follow up'}
          </h3>
          <ol className="summary-follow-up mt-2" role="list">
            {regulars.map(({ studentId, priorPresent, recentMarks }) => {
              const name = names.get(studentId)
              return (
                <li key={studentId} className="flex flex-wrap items-center justify-between gap-x-3">
                  {onOpenStudent ? (
                    <Button
                      type="button"
                      dir="auto"
                      className="summary-follow-up-name"
                      onClick={(event) => onOpenStudent(studentId, event.currentTarget)}
                    >
                      {name}
                    </Button>
                  ) : (
                    <span dir="auto" className="summary-follow-up-name">
                      {name}
                    </span>
                  )}
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                    <span className="muted text-xs">
                      {ar ? `حضر ${priorPresent} سابقًا` : `${priorPresent} present earlier`}
                    </span>
                    <span className="summary-follow-up-marks">
                      {recentMarks.map((mark, index) => {
                        const { date } = recentDates[index]
                        const label = `${date} · ${mark === 'unmarked' ? (ar ? 'غير مسجل' : 'Unmarked') : t(mark)}`
                        return (
                          <span
                            key={date}
                            role="img"
                            aria-label={label}
                            title={label}
                            data-mark={mark}
                          />
                        )
                      })}
                    </span>
                  </div>
                </li>
              )
            })}
          </ol>
        </section>
      )}
      {readiness && readiness.totalActive > 0 && (
        <ReadinessCard id={`${insightsId}-readiness`} readiness={readiness} ar={ar} />
      )}
      {absences}
    </div>
  )
}

const shortWeekdayAr = ['أحد', 'اثن', 'ثلا', 'أرب', 'خمي', 'جمع', 'سبت']

function WeekdayPattern({
  id,
  weekdays,
  ar,
}: {
  id: string
  weekdays: ReturnType<typeof weekdayAttendanceAverages>
  ar: boolean
}) {
  const locale = ar ? 'ar' : 'en'
  const weekdayLong = new Intl.DateTimeFormat(locale, { weekday: 'long', timeZone: 'UTC' })
  const weekdayShort = new Intl.DateTimeFormat(locale, { weekday: 'short', timeZone: 'UTC' })
  const counts = new Intl.NumberFormat(locale, { maximumFractionDigits: 1 })
  const maximum = Math.max(1, ...weekdays.map(({ averagePresent }) => averagePresent))
  return (
    <section className="summary-insight-card" aria-labelledby={id}>
      <h3 id={id} className="font-semibold">
        {ar ? 'الحضور حسب أيام الأسبوع' : 'Attendance by weekday'}
      </h3>
      <ol className="summary-weekdays mt-2" role="list">
        {weekdays.map(({ dayOfWeek, sessions, averagePresent }) => {
          const date = new Date(Date.UTC(2026, 0, 4 + dayOfWeek))
          const average = counts.format(averagePresent)
          const label = sessions
            ? ar
              ? `متوسط الحضور ${average}، الجلسات ${sessions}`
              : `Average present: ${average}, sessions: ${sessions}`
            : ar
              ? 'لا توجد جلسات'
              : 'No sessions'
          const fullName = weekdayLong.format(date)
          return (
            <li key={dayOfWeek} className="min-w-0">
              <Popover.Root>
                <Popover.Trigger
                  className="summary-weekday-trigger"
                  aria-label={`${fullName} · ${label}`}
                  openOnHover
                >
                  <span className="font-semibold tabular-nums">{sessions ? average : '—'}</span>
                  <span className="summary-weekday-plot" aria-hidden="true">
                    <span style={{ height: `${(averagePresent / maximum) * 100}%` }} />
                  </span>
                  <span className="muted">
                    {ar ? shortWeekdayAr[dayOfWeek] : weekdayShort.format(date)}
                  </span>
                </Popover.Trigger>
                <Popover.Portal>
                  <Popover.Positioner side="top" sideOffset={6} className="z-50">
                    <Popover.Popup className="summary-weekday-popup" dir={ar ? 'rtl' : 'ltr'}>
                      <Popover.Title className="font-semibold">{fullName}</Popover.Title>
                      <Popover.Description className="muted">{label}</Popover.Description>
                    </Popover.Popup>
                  </Popover.Positioner>
                </Popover.Portal>
              </Popover.Root>
            </li>
          )
        })}
      </ol>
    </section>
  )
}

function GroupComparison({
  id,
  groups,
  minimum,
  ar,
}: {
  id: string
  groups: ReturnType<typeof groupAttendanceSummary>
  minimum: number
  ar: boolean
}) {
  const percentage = new Intl.NumberFormat(ar ? 'ar' : 'en', {
    style: 'percent',
    maximumFractionDigits: 2,
  })
  const formatRate = (rate: number) => percentage.format(rate / 100)
  return (
    <section className="summary-insight-card" aria-labelledby={id}>
      <div className="flex flex-wrap items-baseline justify-between gap-x-2">
        <h3 id={id} className="font-semibold">
          {ar ? 'مقارنة المجموعات' : 'Group comparison'}
        </h3>
        <p className="summary-group-minimum muted text-xs">
          {ar ? `الحد الأدنى ${formatRate(minimum)}` : `Minimum ${formatRate(minimum)}`}
        </p>
      </div>
      <ol className="mt-2 space-y-3" role="list">
        {groups.map(
          ({
            group,
            totalStudents,
            activePresentStudents,
            averageAttendanceRate,
            meetsMinimum,
          }) => (
            <li key={group}>
              <div className="flex flex-wrap items-baseline justify-between gap-x-2 text-sm">
                <span dir="auto" className="min-w-0 wrap-anywhere">
                  {group}
                </span>
                <span className="font-semibold tabular-nums">
                  {formatRate(averageAttendanceRate)}
                </span>
              </div>
              <div className="summary-group-bullet my-1" aria-hidden="true">
                <span
                  className="summary-group-fill"
                  data-meets-minimum={meetsMinimum}
                  style={{ inlineSize: `${averageAttendanceRate}%` }}
                />
                <span
                  className="summary-group-marker"
                  style={{ insetInlineStart: `calc(${minimum}% - ${minimum / 100}px)` }}
                />
              </div>
              <p className="muted text-xs">
                {ar
                  ? `حضر ${activePresentStudents} من ${totalStudents} مرة واحدة على الأقل`
                  : `${activePresentStudents} of ${totalStudents} attended at least once`}
              </p>
            </li>
          ),
        )}
      </ol>
    </section>
  )
}

function ReadinessCard({
  id,
  readiness,
  ar,
}: {
  id: string
  readiness: NonNullable<ReturnType<typeof courseReadinessOverview>>
  ar: boolean
}) {
  const categories = [
    { key: 'onTrack', count: readiness.onTrack, label: ar ? 'بلغ الحد الأدنى' : 'On track' },
    { key: 'atRisk', count: readiness.atRisk, label: ar ? 'قريب من الحد الأدنى' : 'At risk' },
    {
      key: 'belowMinimum',
      count: readiness.belowMinimum,
      label: ar ? 'دون الحد الأدنى' : 'Below minimum',
    },
  ]
  const materials = [
    { label: ar ? 'الكتيب' : 'Handbook', count: readiness.handbook },
    { label: ar ? 'الملف' : 'Folder', count: readiness.folder },
    { label: ar ? 'الجزء القرآني' : "Quran Juz'", count: readiness.quranJuz },
  ]
  return (
    <section className="summary-insight-card" aria-labelledby={id}>
      <h3 id={id} className="font-semibold">
        {ar ? 'التقدم نحو الحد الأدنى' : 'Threshold & materials'}
      </h3>
      <div className="summary-readiness-track mt-2" aria-hidden="true">
        {categories
          .filter(({ count }) => count > 0)
          .map(({ key, count }) => (
            <span key={key} data-readiness={key} style={{ flexGrow: count }} />
          ))}
      </div>
      <ul className="summary-readiness-legend mt-2" role="list">
        {categories.map(({ key, count, label }) => (
          <li key={key}>
            <span data-readiness={key} aria-hidden="true" />
            {label} <strong className="tabular-nums">{count}</strong>
          </li>
        ))}
      </ul>
      {materials.some(({ count }) => count > 0) && (
        <dl className="summary-materials mt-3">
          {materials.map(({ count, label }) => (
            <div key={label}>
              <dt className="muted">{label}</dt>
              <dd className="font-semibold tabular-nums" dir="ltr">
                {count}/{readiness.totalActive}
              </dd>
            </div>
          ))}
        </dl>
      )}
    </section>
  )
}
