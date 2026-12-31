import type { Attendance } from '../shared/ledger'
import type { NeonRosterStudent as Student } from '../shared/neon'
import { useLanguage } from './useLanguage'
import './SummaryKpiStrip.css'

function arabicCount(count: number, singular: string, dual: string, plural: string, tail: string) {
  if (count === 1) return singular
  if (count === 2) return dual
  if (count >= 3 && count <= 10) return `${count} ${plural}`
  return `${count} ${tail}`
}

export function SummaryKpiStrip({
  students,
  records,
}: {
  students: Student[]
  records: { value: Attendance }[]
}) {
  const { language } = useLanguage()
  const ar = language === 'ar'
  if (!records.length) return null

  const roster = new Set(students.map((student) => student.studentId))
  const presentByDate = new Map<string, Set<string>>()
  const daysPerStudent = new Map<string, number>()
  for (const { value } of records) {
    const { date, studentId, status } = value
    if (status !== 'present' || !roster.has(studentId)) continue

    const present = presentByDate.get(date) ?? new Set<string>()
    if (present.has(studentId)) continue

    present.add(studentId)
    presentByDate.set(date, present)
    daysPerStudent.set(studentId, (daysPerStudent.get(studentId) ?? 0) + 1)
  }

  const sessions = [...presentByDate].sort(([a], [b]) => b.localeCompare(a))
  const [latest, prior] = sessions
  const delta = latest && prior ? latest[1].size - prior[1].size : null
  const sessionCount = sessions.length
  const presentMarks = sessions.reduce((sum, [, present]) => sum + present.size, 0)
  const average = sessionCount ? Math.round(presentMarks / sessionCount) : 0
  const fullAttendance = [...daysPerStudent.values()].filter((days) => days === sessionCount).length

  return (
    <dl className="mb-4 grid grid-cols-2 gap-2 sm:grid-cols-4">
      <div className="summary-kpi-card">
        <dt>{ar ? 'المشاركون' : 'Participants'}</dt>
        <dd className="summary-kpi-value">{daysPerStudent.size}</dd>
        <dd className="summary-kpi-meta">
          {ar
            ? `من ${students.length} طالب`
            : `of ${students.length} ${students.length === 1 ? 'student' : 'students'}`}
        </dd>
      </div>
      <div className="summary-kpi-card">
        <dt>{ar ? 'آخر جلسة' : 'Latest session'}</dt>
        <dd className="summary-kpi-value">
          {latest ? latest[1].size : '—'}
          {delta !== null && (
            <bdi
              className="summary-kpi-delta"
              dir="ltr"
              data-direction={delta > 0 ? 'up' : delta < 0 ? 'down' : undefined}
            >
              {delta > 0 ? `+${delta}` : delta < 0 ? `−${Math.abs(delta)}` : '0'}
            </bdi>
          )}
        </dd>
        {latest && (
          <dd className="summary-kpi-meta">
            <time dateTime={latest[0]} dir="ltr">
              {latest[0].slice(5)}
            </time>
          </dd>
        )}
      </div>
      <div className="summary-kpi-card">
        <dt>{ar ? 'المتوسط اليومي' : 'Daily average'}</dt>
        <dd className="summary-kpi-value">{average}</dd>
        <dd className="summary-kpi-meta">
          {ar
            ? arabicCount(sessionCount, 'جلسة واحدة', 'جلستان', 'جلسات', 'جلسة')
            : `${sessionCount} ${sessionCount === 1 ? 'session' : 'sessions'}`}
        </dd>
      </div>
      <div className="summary-kpi-card">
        <dt>{ar ? 'حضور كامل' : 'Full attendance'}</dt>
        <dd className="summary-kpi-value">{sessionCount ? fullAttendance : '—'}</dd>
        <dd className="summary-kpi-meta">
          {ar
            ? sessionCount
              ? `كل ${arabicCount(sessionCount, 'يوم', 'اليومين', 'أيام', 'يوم')}`
              : 'لا توجد جلسات'
            : sessionCount
              ? `all ${sessionCount} ${sessionCount === 1 ? 'day' : 'days'}`
              : 'no sessions'}
        </dd>
      </div>
    </dl>
  )
}
