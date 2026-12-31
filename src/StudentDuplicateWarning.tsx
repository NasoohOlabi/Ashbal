import { useId } from 'react'
import type { StudentDuplicateCandidate } from '../shared/neon'
import { openChildView, queryHref, studentRecordView } from './queryState'
import { useLanguage } from './useLanguage'

export type StudentDuplicatePreview = Pick<
  StudentDuplicateCandidate,
  'studentId' | 'name' | 'group' | 'active' | 'fatherName' | 'birthYear'
> &
  Partial<Pick<StudentDuplicateCandidate, 'teacher' | 'enrollments' | 'recentAttendance'>>

export function StudentDuplicateWarning({
  candidates,
  confirm,
  disabled,
  rename,
}: {
  candidates: StudentDuplicatePreview[]
  confirm?: () => void
  disabled?: boolean
  rename?: boolean
}) {
  const { language, t } = useLanguage()
  const ar = language === 'ar'
  const titleId = useId()
  if (!candidates.length) return null
  const activeMatches = candidates.some((candidate) => candidate.active)
  const none = ar ? 'لا يوجد' : 'None'
  const missing = ar ? 'غير متاح' : 'Unavailable'
  return (
    <section
      className="min-w-0 space-y-3 rounded-lg border border-current p-3 break-words"
      aria-labelledby={titleId}
    >
      <h3 id={titleId} className="font-semibold" aria-live="polite">
        {activeMatches
          ? ar
            ? 'يوجد طلاب مسجلون بهذا الاسم'
            : 'Students already registered with this name'
          : ar
            ? 'سجلات غير نشطة بهذا الاسم'
            : 'Inactive records with this name'}
      </h3>
      <ul className="grid gap-3 md:grid-cols-2">
        {candidates.map((candidate) => {
          const recordId = `${titleId}-${candidate.studentId}`
          const destination = studentRecordView(candidate.studentId)
          return (
            <li key={candidate.studentId} className="min-w-0">
              <a
                className="block h-full rounded-lg bg-black/5 p-3 text-inherit focus-visible:outline-2 dark:bg-white/5"
                href={queryHref(destination)}
                aria-labelledby={recordId}
                aria-describedby={`${recordId}-status ${recordId}-group`}
                onClick={(event) => {
                  if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return
                  event.preventDefault()
                  openChildView(destination)
                }}
              >
                <bdi
                  id={recordId}
                  className="inline-flex min-h-11 items-center font-semibold underline"
                >
                  {candidate.name}
                </bdi>
                <dl className="grid grid-cols-[fit-content(43%)_minmax(0,1fr)] items-baseline gap-x-2 gap-y-1 text-sm">
                  <dt>{ar ? 'الحالة' : 'Status'}</dt>
                  <dd id={`${recordId}-status`}>
                    {candidate.active ? (ar ? 'نشط' : 'Active') : ar ? 'غير نشط' : 'Inactive'}
                  </dd>
                  <dt>{ar ? 'المجموعة' : 'Group'}</dt>
                  <dd id={`${recordId}-group`}>
                    <bdi>{candidate.group || none}</bdi>
                  </dd>
                  <dt>{ar ? 'المعلم' : 'Teacher'}</dt>
                  <dd>
                    <bdi>
                      {candidate.teacher === undefined ? missing : candidate.teacher || none}
                    </bdi>
                  </dd>
                  {candidate.fatherName && (
                    <>
                      <dt>{ar ? 'اسم الأب' : 'Father’s name'}</dt>
                      <dd>
                        <bdi>{candidate.fatherName}</bdi>
                      </dd>
                    </>
                  )}
                  {candidate.birthYear !== null && (
                    <>
                      <dt>{ar ? 'سنة الميلاد' : 'Birth year'}</dt>
                      <dd>
                        <bdi>{candidate.birthYear}</bdi>
                      </dd>
                    </>
                  )}
                  <dt>{ar ? 'الدورات' : 'Enrollments'}</dt>
                  <dd>
                    {candidate.enrollments?.length ? (
                      <ul>
                        {candidate.enrollments.map((entry) => (
                          <li key={entry.courseId}>
                            <bdi>{entry.name}</bdi>
                            {!entry.active && (ar ? ' (غير نشط)' : ' (Inactive)')}
                          </li>
                        ))}
                      </ul>
                    ) : candidate.enrollments === undefined ? (
                      missing
                    ) : (
                      none
                    )}
                  </dd>
                  <dt>{ar ? 'الحضور الأخير' : 'Recent attendance'}</dt>
                  <dd>
                    {candidate.recentAttendance?.length ? (
                      <ul>
                        {candidate.recentAttendance.map(({ date, status }, index) => (
                          <li key={`${date}-${index}`}>
                            <bdi className="whitespace-nowrap">{date}</bdi> · {t(status)}
                          </li>
                        ))}
                      </ul>
                    ) : candidate.recentAttendance === undefined ? (
                      missing
                    ) : (
                      none
                    )}
                  </dd>
                </dl>
              </a>
            </li>
          )
        })}
      </ul>
      {confirm && activeMatches && (
        <button type="button" className="secondary" disabled={disabled} onClick={confirm}>
          {rename
            ? ar
              ? 'حفظ الاسم رغم التطابق'
              : 'Save name anyway'
            : ar
              ? 'إنشاء سجل جديد رغم التطابق'
              : 'Create a new record anyway'}
        </button>
      )}
    </section>
  )
}
