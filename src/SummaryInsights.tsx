import { useId, useState } from 'react'
import { rankAbsenceSessions } from '../shared/attendanceInsights'
import type { Attendance } from '../shared/ledger'
import type { NeonRosterStudent } from '../shared/neon'
import { studentDisplayName } from './studentSearch'
import { useLanguage } from './useLanguage'
import './SummaryInsights.css'

type Record = { value: Attendance }

export function SummaryInsights({
  students,
  records,
}: {
  students: NeonRosterStudent[]
  records: Record[]
}) {
  const { language, t } = useLanguage()
  const [openDates, setOpenDates] = useState<string[]>([])
  const [showRemaining, setShowRemaining] = useState(false)
  const trendTitleId = useId()
  const ar = language === 'ar'
  const presentLabel = ar ? 'عدد الحاضرين' : 'Present count'
  const names = new Map(students.map((student) => [student.studentId, studentDisplayName(student)]))
  const grouped = new Map<
    string,
    { date: string; entries: Record[]; present: number; absent: number; excused: number }
  >()
  for (const record of records) {
    const { date, status } = record.value
    const day = grouped.get(date) ?? { date, entries: [], present: 0, absent: 0, excused: 0 }
    day.entries.push(record)
    day[status] += 1
    grouped.set(date, day)
  }
  const dates = rankAbsenceSessions([...grouped.values()])
  const max = Math.max(1, ...dates.map((date) => date.absent))
  const presentDates = dates
    .filter((day) => day.present > 0)
    .sort((a, b) => a.date.localeCompare(b.date))
  const maxPresent = presentDates.reduce((highest, day) => Math.max(highest, day.present), 1)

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
      className="mb-8 @min-[72rem]/overview:mb-0"
      aria-label={ar ? 'الغياب حسب الجلسة' : 'Absences by session'}
    >
      <h3 className="font-semibold">{ar ? 'الغياب حسب الجلسة' : 'Absences by session'}</h3>
      <p className="muted">
        {ar
          ? 'الجلسات مرتبة حسب عدد حالات الغياب المسجلة. العذر منفصل. افتح التاريخ لعرض الأسماء والحالات.'
          : 'Sessions are ranked by explicit absences. Excused marks are separate. Open a date to see names and marks.'}
      </p>
      {!dates.length ? (
        <p className="muted">{ar ? 'لا توجد سجلات حضور بعد.' : 'No attendance records yet.'}</p>
      ) : (
        <>
          {dates.every((date) => date.absent === 0) && (
            <p className="muted">
              {ar ? 'لا توجد حالات غياب مسجلة.' : 'No explicit absences recorded.'}
            </p>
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
    <>
      {presentDates.length > 0 && (
        <section className="mb-6" aria-labelledby={trendTitleId}>
          <div className="flex flex-wrap items-baseline justify-between gap-x-3">
            <h3 id={trendTitleId} className="font-semibold">
              {ar ? 'الحضور حسب التاريخ' : 'Attendance by date'}
            </h3>
            <p className="muted text-sm">{presentLabel}</p>
          </div>
          <ol className="flex overflow-x-auto pt-6 pb-2" role="list" tabIndex={0}>
            {presentDates.map((day) => (
              <li key={day.date} className="min-w-20 flex-1 text-center">
                <div className="summary-trend-plot flex h-24 items-end justify-center">
                  <div
                    className="summary-trend-bar relative min-h-px w-8 rounded-t-sm"
                    style={{ height: `${(day.present / maxPresent) * 100}%` }}
                  >
                    <span className="absolute inset-x-0 bottom-full flex justify-center pb-1 text-sm leading-5 font-semibold tabular-nums">
                      <span className="sr-only">{presentLabel} </span>
                      <span>{day.present}</span>
                    </span>
                  </div>
                </div>
                <time
                  dateTime={day.date}
                  dir="ltr"
                  className="muted mt-2 block text-xs tabular-nums"
                >
                  {day.date}
                </time>
              </li>
            ))}
          </ol>
        </section>
      )}
      {absences}
    </>
  )
}
