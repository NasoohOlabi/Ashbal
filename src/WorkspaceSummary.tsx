import { DawnReport } from './DawnReport'
import { effectiveAttendance } from '../shared/effectiveAttendance'
import { Button } from '@base-ui/react/button'
import { TableHeader, TableToolbar } from './DataTable'
import { useDataTable } from './useDataTable'
import { studentDisplayName } from './studentSearch'
import { X } from 'lucide-react'
import { useLanguage } from './useLanguage'
import { useState } from 'react'
import { attendanceScopeKey, statuses, type projectEvents, type Status } from '../shared/ledger'
import { AttendanceChartExport } from './AttendanceChartExport'
import { SummaryInsights } from './SummaryInsights'
import { SummaryKpiStrip } from './SummaryKpiStrip'
import { attendanceHistogram } from '../shared/attendanceHistogram'
import type { NotebookSummary } from './notebookSummary'
import type { Course, Enrollment, NeonRosterStudent } from '../shared/neon'

export function Summary({
  students,
  projected,
  summary,
  course,
  enrollments,
  onOpenStudent,
  scope,
  userId,
  dawn,
}: {
  students: NeonRosterStudent[]
  projected: Pick<ReturnType<typeof projectEvents>, 'attendanceVersions' | 'notes'>
  summary?: NotebookSummary
  course: Course | undefined
  enrollments: Enrollment[]
  onOpenStudent: (studentId: string, trigger: HTMLElement) => void
  scope: string
  userId: string
  dawn: boolean
}) {
  const { t, language } = useLanguage()
  const ar = language === 'ar'
  const [presentOnly, setPresentOnly] = useState(false)
  const [selectedDaysBucket, setSelectedDaysBucket] = useState<number | null>(null)
  const totals = new Map(
    students.map((student) => [student.studentId, { present: 0, absent: 0, excused: 0, notes: 0 }]),
  )
  const attendance = new Map(
    summary?.attendance.map((record) => [attendanceScopeKey(record.value), record]),
  )
  for (const [key, { value, event }] of projected.attendanceVersions) {
    if (value) {
      const receivedTime = Date.parse(event.receivedAt)
      attendance.set(key, {
        value,
        receivedAtMinute: Number.isFinite(receivedTime)
          ? Math.floor(receivedTime / 60_000)
          : undefined,
      })
    } else attendance.delete(key)
  }
  const records = effectiveAttendance([...attendance.values()], enrollments, students).filter(
    ({ value }) => totals.has(value.studentId),
  )
  for (const { value } of records) {
    const counts = totals.get(value.studentId)
    if (counts) counts[value.status]++
  }
  if (summary) {
    for (const [studentId, count] of summary.noteCounts) {
      const counts = totals.get(studentId)
      if (counts) counts.notes = count
    }
  }
  for (const { value } of projected.notes) {
    const counts = totals.get(value.studentId)
    if (counts) counts.notes++
  }
  const count = (student: NeonRosterStudent, column: Status | 'notes') =>
    totals.get(student.studentId)?.[column] ?? 0
  const orderedStudents = [...students].sort(
    (a, b) =>
      count(b, 'present') - count(a, 'present') ||
      count(b, 'absent') - count(a, 'absent') ||
      count(b, 'excused') - count(a, 'excused') ||
      count(b, 'notes') - count(a, 'notes') ||
      studentDisplayName(a).localeCompare(studentDisplayName(b), language),
  )
  const showPresenceFilter =
    students.some((student) => count(student, 'present') > 0) &&
    students.some((student) => count(student, 'present') === 0)
  const summaryTable = useDataTable('summary', orderedStudents, [
    { id: 'student', label: t('Student'), value: studentDisplayName },
    ...statuses.map((status) => ({
      id: status,
      label: t(status),
      value: (student: NeonRosterStudent) => count(student, status),
    })),
    {
      id: 'notes',
      label: t('Notes'),
      value: (student) => count(student, 'notes'),
    },
  ])
  const visibleRows = summaryTable.rows.filter((student) => {
    const present = count(student, 'present')
    return (
      (!showPresenceFilter || !presentOnly || present > 0) &&
      (selectedDaysBucket === null || present === selectedDaysBucket)
    )
  })
  return (
    <section className="panel @container/overview">
      <TableToolbar
        model={summaryTable}
        actions={dawn ? <DawnReport userId={userId} ar={ar} /> : undefined}
        className="mb-6 @min-[72rem]/overview:mb-4"
      >
        <h1 className="title">{t('Attendance overview')}</h1>
      </TableToolbar>
      <SummaryKpiStrip students={students} records={records} />

      <div className="@min-[72rem]/overview:grid @min-[72rem]/overview:grid-cols-[28rem_minmax(0,1fr)] @min-[72rem]/overview:items-start @min-[72rem]/overview:gap-6">
        <div className="min-w-0">
          <AttendanceChartExport students={students} attendance={records} scope={scope} />
          <SummaryInsights
            courseId={course?.id}
            userId={userId}
            students={students}
            records={records}
            histogram={attendanceHistogram(Array.from(totals.values(), ({ present }) => present))}
            course={course}
            enrollments={enrollments}
            selectedDaysBucket={selectedDaysBucket}
            onSelectDaysBucket={setSelectedDaysBucket}
            onOpenStudent={onOpenStudent}
          />
        </div>
        <div
          className="mt-3 min-w-0 overflow-x-auto @min-[72rem]/overview:mt-0"
          role="region"
          aria-label={t('Attendance overview')}
          tabIndex={0}
        >
          {(showPresenceFilter || selectedDaysBucket !== null) && (
            <div className="mb-2 flex flex-wrap items-center gap-2">
              {showPresenceFilter && (
                <>
                  <Button
                    className="summary-filter-chip"
                    aria-pressed={!presentOnly}
                    onClick={() => setPresentOnly(false)}
                  >
                    {ar ? 'الكل' : 'All'}
                  </Button>
                  <Button
                    className="summary-filter-chip"
                    aria-pressed={presentOnly}
                    onClick={() => setPresentOnly(true)}
                  >
                    {ar ? 'الحاضرون فقط' : 'Present only'}
                  </Button>
                </>
              )}
              {selectedDaysBucket !== null && (
                <Button
                  className="summary-filter-chip summary-filter-chip-active"
                  onClick={() => setSelectedDaysBucket(null)}
                  title={ar ? 'إزالة تصفية أيام الحضور' : 'Remove days present filter'}
                >
                  {ar
                    ? `أيام الحضور: ${selectedDaysBucket}`
                    : `Days present: ${selectedDaysBucket}`}
                  <X size={16} aria-hidden="true" />
                </Button>
              )}
            </div>
          )}
          <table className="mobile-record-table role-table summary-table table-fixed text-sm">
            <TableHeader model={summaryTable} />
            <tbody>
              {visibleRows.map((student) => {
                const group = student.groupName || student.group
                const notes = count(student, 'notes')
                return (
                  <tr key={student.studentId}>
                    <th scope="row" className="record-title font-medium">
                      <bdi>{studentDisplayName(student)}</bdi>
                      {group && <bdi className="summary-student-group table-pill">{group}</bdi>}
                    </th>
                    {statuses.map((status) => {
                      const value = count(student, status)
                      return (
                        <td
                          data-label={t(status)}
                          key={status}
                          className={value ? `summary-cell-${status}` : 'summary-cell-zero'}
                        >
                          {value}
                        </td>
                      )
                    })}
                    <td data-label={t('Notes')} className={notes ? undefined : 'summary-cell-zero'}>
                      {notes}
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
          {visibleRows.length === 0 &&
            ((showPresenceFilter && presentOnly) || selectedDaysBucket !== null) && (
              <p className="muted mt-2">{ar ? 'لا يوجد طلاب مطابقون.' : 'No matching students.'}</p>
            )}
        </div>
      </div>
    </section>
  )
}
