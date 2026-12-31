import { useEffect, useState } from 'react'
import { z } from 'zod'
import { Download } from 'lucide-react'
import { useLanguage } from './useLanguage'
import { TableControls, TableHeader } from './DataTable'
import { useDataTable } from './useDataTable'
import { accountFetch } from './accountRequest'
import { pointDigits } from './pointPages'
import { studentNameColumns } from './studentSearch'
import { courseNameAr, courseNameEn } from './brand/names'
import { readPointsCache, writePointsCache } from './pointsCache'

const tallySchema = z.object({
  students: z.array(
    z.object({
      studentId: z.uuid(),
      firstName: z.string(),
      lastName: z.string(),
      nameQualifier: z.string().nullable().optional(),
      groupName: z.string().optional().default(''),
      pages: z.number().nonnegative(),
      manualPoints: z.number().nonnegative(),
      assessments: z.number().nonnegative(),
      homeworkPoints: z.number().nonnegative().optional().default(0),
    }),
  ),
})
type Tally = z.infer<typeof tallySchema>['students']

export function CoursePoints({
  courseId,
  userId,
  offline,
  onStudent,
}: {
  courseId: string
  userId: string
  offline: boolean
  onStudent: (studentId: string) => void
}) {
  const { language } = useLanguage()
  const ar = language === 'ar'
  const path = `/api/admin/courses/points?${new URLSearchParams({ courseId })}`
  const [students, setStudents] = useState<Tally | null>(
    () => tallySchema.safeParse(readPointsCache(userId, path)).data?.students ?? null,
  )
  const [error, setError] = useState(false)
  const [retry, setRetry] = useState(0)
  const [exportError, setExportError] = useState(false)
  const [pageFactor, setPageFactor] = useState('10')
  const [assessmentFactor, setAssessmentFactor] = useState('300')
  useEffect(() => {
    // oxlint-disable-next-line react/set-state-in-effect
    setError(false)
    if (offline) {
      setStudents(
        (current) =>
          current ?? tallySchema.safeParse(readPointsCache(userId, path)).data?.students ?? null,
      )
      return
    }
    const controller = new AbortController()
    accountFetch(path, userId, undefined, undefined, undefined, controller.signal)
      .then((response) => {
        if (!response.ok) throw new Error('Request failed')
        return response.json()
      })
      .then((value: unknown) => {
        if (!controller.signal.aborted) {
          const tally = tallySchema.parse(value)
          writePointsCache(userId, path, tally)
          setStudents(tally.students)
        }
      })
      .catch(() => {
        if (!controller.signal.aborted) setError(true)
      })
    return () => controller.abort()
  }, [path, userId, offline, retry])
  const validFactor = (value: string) =>
    /^\d+(\.\d+)?$/.test(value) && Number.isFinite(Number(value))
  const total = (student: Tally[number]) =>
    student.pages * Number(pageFactor) +
    student.assessments * Number(assessmentFactor) +
    student.manualPoints +
    student.homeworkPoints
  const valid =
    validFactor(pageFactor) &&
    validFactor(assessmentFactor) &&
    (students ?? []).every((student) => Number.isFinite(total(student)))
  const rows = (students ?? [])
    .map((student) => ({
      ...student,
      display: studentNameColumns({
        ...student,
        name: [student.firstName, student.lastName].filter(Boolean).join(' '),
      }),
    }))
    .sort(
      (a, b) =>
        (valid ? total(b) - total(a) : 0) ||
        a.firstName.localeCompare(b.firstName) ||
        a.lastName.localeCompare(b.lastName) ||
        a.studentId.localeCompare(b.studentId),
    )
  const labels = ar
    ? [
        'الاسم الأول',
        'اسم العائلة',
        'اسم المجموعة',
        'الصفحات',
        'الأوقاف',
        'النقاط اليدوية',
        'نقاط الواجبات',
        'المجموع',
      ]
    : [
        'First name',
        'Last name',
        'Group name',
        'Pages',
        'Awqaf',
        'Manual points',
        'Homework points',
        'Total',
      ]
  const table = useDataTable(
    'coursePoints',
    rows,
    [
      { id: 'first', label: labels[0], value: (row) => row.display.first },
      {
        id: 'last',
        label: labels[1],
        value: (row) => row.display.last,
      },
      { id: 'groupName', label: labels[2], value: (row) => row.groupName },
      { id: 'pages', label: labels[3], value: (row) => row.pages },
      { id: 'awqaf', label: labels[4], value: (row) => row.assessments },
      { id: 'manual', label: labels[5], value: (row) => row.manualPoints },
      { id: 'homework', label: labels[6], value: (row) => row.homeworkPoints },
      { id: 'total', label: labels[7], value: (row) => (valid ? total(row) : null) },
    ],
    false,
  )
  async function exportExcel() {
    const { default: writeExcelFile } = await import('write-excel-file/universal')
    const data = [
      labels,
      ...table.rows.map((row) => [
        row.firstName,
        row.lastName,
        row.groupName,
        row.pages,
        row.assessments,
        row.manualPoints,
        row.homeworkPoints,
        total(row),
      ]),
    ]
    const blob = await writeExcelFile(data).toBlob()
    const url = URL.createObjectURL(blob)
    const link = document.createElement('a')
    link.href = url
    link.download = 'course-points.xlsx'
    link.click()
    setTimeout(() => URL.revokeObjectURL(url), 1000)
  }
  const exportLabel = ar ? 'تصدير Excel' : 'Export Excel'
  const formatTotal = new Intl.NumberFormat(language, { maximumFractionDigits: 2 })
  return (
    <section className="space-y-4" aria-label={ar ? 'جدول نقاط الدورة' : 'Course points tally'}>
      <div className="table-toolbar flex flex-wrap items-end gap-4">
        <label>
          {ar ? 'نقاط الصفحة' : 'Points per page'}{' '}
          <input
            placeholder="10"
            className="block w-28"
            inputMode="decimal"
            value={pageFactor}
            onChange={(event) => setPageFactor(pointDigits(event.target.value))}
            aria-invalid={!validFactor(pageFactor)}
          />
        </label>
        <label>
          {ar ? 'نقاط لكل سبر أوقاف' : 'Points per Awqaf assessment'}{' '}
          <input
            placeholder="300"
            className="block w-28"
            inputMode="decimal"
            value={assessmentFactor}
            onChange={(event) => setAssessmentFactor(pointDigits(event.target.value))}
            aria-invalid={!validFactor(assessmentFactor)}
          />
        </label>
        <div className="table-toolbar-actions">
          <TableControls model={table} />
          <button
            type="button"
            className="secondary icon-button"
            aria-label={exportLabel}
            title={exportLabel}
            disabled={!students?.length || !valid}
            onClick={() => {
              setExportError(false)
              void exportExcel().catch(() => setExportError(true))
            }}
          >
            <Download size={18} aria-hidden="true" />
          </button>
        </div>
      </div>
      {!valid && <p role="alert">{ar ? 'أدخل أرقاماً غير سالبة.' : 'Enter nonnegative numbers.'}</p>}
      {exportError && <p role="alert">{ar ? 'تعذر تصدير النقاط.' : 'Could not export points.'}</p>}
      {!offline && error && (
        <div role="alert">
          {ar ? 'تعذر تحميل النقاط.' : 'Could not load points.'}{' '}
          <button type="button" className="secondary" onClick={() => setRetry((n) => n + 1)}>
            {ar ? 'إعادة المحاولة' : 'Retry'}
          </button>
        </div>
      )}
      {offline && !students ? (
        <p role="status">
          {ar
            ? `اتصل ب${courseNameAr} لفتح هذه الصفحة.`
            : `Connect to the ${courseNameEn} to open this page.`}
        </p>
      ) : !students && error ? null : !students ? (
        <p role="status">{ar ? 'جارٍ التحميل…' : 'Loading…'}</p>
      ) : students.length === 0 ? (
        <p>{ar ? 'لا يوجد طلاب في هذه الدورة.' : 'No students in this course.'}</p>
      ) : (
        <table className="mobile-record-table role-table course-points-table">
          <TableHeader model={table} />
          <tbody>
            {table.rows.map((row) => (
              <tr key={row.studentId}>
                <td data-label={labels[0]} dir="auto">
                  <button
                    type="button"
                    className="course-name-link"
                    onClick={() => onStudent(row.studentId)}
                  >
                    {row.display.first}
                  </button>
                </td>
                <td data-label={labels[1]} dir="auto">
                  {row.display.last || '—'}
                </td>
                <td data-label={labels[2]}>
                  <bdi className={row.groupName ? 'table-pill' : undefined}>
                    {row.groupName || '—'}
                  </bdi>
                </td>
                <td data-label={labels[3]}>{row.pages}</td>
                <td data-label={labels[4]}>{row.assessments}</td>
                <td data-label={labels[5]}>{row.manualPoints}</td>
                <td data-label={labels[6]}>{row.homeworkPoints}</td>
                <td data-label={labels[7]}>{valid ? formatTotal.format(total(row)) : '—'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  )
}
