import type { Enrollment, NeonRosterStudent } from '../shared/neon'
import { pageRange } from './pageRanges'
import { surahChoices } from './pointPages'
import type { readPointsQueue } from './pointsQueue'
import { studentDisplayName } from './studentSearch'
import { useLanguage } from './useLanguage'

export function PendingPointEntries({
  entries,
  kind,
  course,
  teacherId,
  roster,
  enrollments,
}: {
  entries: ReturnType<typeof readPointsQueue>
  kind: 'pages' | 'manual' | 'cst'
  course: string
  teacherId?: string
  roster: NeonRosterStudent[]
  enrollments: Enrollment[]
}) {
  const { language } = useLanguage()
  const ar = language === 'ar'
  const students = new Map(roster.map((student) => [student.studentId, student]))
  const credits = new Map(enrollments.map((entry) => [entry.id, entry.courseId]))
  const rows = entries.flatMap(({ request, rejected }) => {
    const { body } = request
    const student = students.get(body.studentId)
    if (!student || (teacherId && student.teacherId !== teacherId)) return []
    if (course && (!body.enrollmentId || credits.get(body.enrollmentId) !== course)) return []
    const tab = 'memorizedOn' in body ? 'pages' : 'reason' in body ? 'manual' : 'cst'
    if (tab !== kind) return []
    const date = 'memorizedOn' in body ? body.memorizedOn : body.date
    return [
      <li
        key={body.id}
        className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-3 py-2 [overflow-wrap:anywhere]"
      >
        <bdi>{studentDisplayName(student)}</bdi>
        <time dateTime={date} dir="ltr" className="muted tabular-nums">
          {date}
        </time>
        <div className="col-span-2 flex flex-wrap gap-2 [overflow-wrap:anywhere]">
          {'fromPage' in body ? (
            body.verses ? (
              <>
                <bdi>{surahChoices[body.verses.surah - 1].name}</bdi>
                {ar ? 'الآيات' : 'Verses'}
                <bdi dir="ltr">{pageRange(body.verses.from, body.verses.to)}</bdi>
              </>
            ) : (
              <bdi dir="ltr">{pageRange(body.fromPage, body.toPage)}</bdi>
            )
          ) : 'reason' in body ? (
            <>
              <bdi>{body.reason}</bdi>
              <bdi>{body.points}</bdi>
            </>
          ) : (
            <>
              <bdi>{body.sabr}</bdi>
              <bdi>{body.mark || '—'}</bdi>
            </>
          )}
          {rejected && <span>{ar ? 'مرفوض' : 'Rejected'}</span>}
        </div>
      </li>,
    ]
  })
  if (!rows.length) return null
  return (
    <ul
      className="panel mb-4 divide-y"
      aria-label={ar ? 'إدخالات النقاط المعلّقة' : 'Pending point entries'}
    >
      {rows}
    </ul>
  )
}
