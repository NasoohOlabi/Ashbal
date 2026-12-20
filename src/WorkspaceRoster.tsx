import { WorkspaceSectionLinks } from './WorkspaceSections'
import { GroupedRoster } from './GroupedRoster'
import { PhoneNumber } from './PhoneNumber'
import { courseContacts, downloadContacts } from './courseContacts'
import { downloadRosterCsv, downloadRosterExcel, rosterRows } from './rosterExport'
import { TableHeader, TableToolbar } from './DataTable'
import { useDataTable } from './useDataTable'
import { studentDisplayName, withNameQualifier } from './studentSearch'
import { createStudentSearch } from './rankedStudentSearch'
import { useStudentSearchLearning } from './useStudentSearchLearning'
import {
  ArrowRightLeft,
  BookOpen,
  ChevronRight,
  CircleCheck,
  CircleMinus,
  ClipboardCheck,
  Download,
  Phone,
  UserRound,
  UsersRound,
} from 'lucide-react'
import { useLanguage } from './useLanguage'
import {
  useDeferredValue,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react'
import type { Attendance } from '../shared/ledger'
import { queryHref, setQuery, useQueryState } from './queryState'
import type { Course, Enrollment, NeonRosterStudent } from '../shared/neon'
import { attendancePrior, countAttendance, studentGroup } from './workspaceStudentSearch'
import { Empty } from './WorkspaceEmpty'
import { RosterPhotoThumbnail } from './RosterPhoto'

function RosterStudentStatus({
  active,
  ar,
  compact,
}: {
  active: boolean
  ar: boolean
  compact?: boolean
}) {
  const label = active ? (ar ? 'نشط' : 'Active') : ar ? 'غير نشط' : 'Inactive'
  const Icon = active ? CircleCheck : CircleMinus
  return (
    <span
      className={compact ? 'roster-mobile-status' : 'block'}
      role="img"
      aria-label={label}
      title={label}
    >
      <Icon className="mx-auto" size={20} aria-hidden="true" />
    </span>
  )
}

const compactRows = '(max-width: 64rem)'
function subscribeToWidth(update: () => void) {
  const media = window.matchMedia(compactRows)
  media.addEventListener('change', update)
  return () => media.removeEventListener('change', update)
}

export function RosterView({
  searchScope,
  searchReady,
  students,
  studentCount,
  exportStudents,
  selectedCourse,
  courseSelected,
  courses,
  allEnrollments,
  attendance,
  onOpenStudent,
  userId,
  photoUserId,
  photoIds,
  administrator,
  disabled,
  refresh,
}: {
  searchScope: string
  searchReady: boolean
  userId: string
  photoUserId?: string
  photoIds?: Set<string>
  administrator: boolean
  disabled: boolean
  refresh: () => Promise<boolean>
  onOpenStudent: (studentId: string, element: HTMLElement) => void
  students: NeonRosterStudent[]
  studentCount: number
  exportStudents: NeonRosterStudent[]
  selectedCourse: Course | undefined
  courseSelected: boolean
  courses: Course[]
  allEnrollments: Enrollment[]
  attendance: { value: Attendance }[]
}) {
  const { t, language } = useLanguage()
  const ar = language === 'ar'
  const query = useQueryState()
  const compact = useSyncExternalStore(
    subscribeToWidth,
    () => window.matchMedia(compactRows).matches,
  )
  const showStatus = courseSelected || query.rosterStudentStatus === 'all'
  const candidates = useMemo(
    () =>
      !administrator || courseSelected || query.rosterStudentStatus === 'all'
        ? students
        : students.filter((student) => student.active === (query.rosterStudentStatus === 'active')),
    [students, administrator, courseSelected, query.rosterStudentStatus],
  )
  const rank = useMemo(() => createStudentSearch(candidates, { roster: true }), [candidates])
  const contacts = useMemo(
    () => (selectedCourse ? courseContacts(exportStudents) : []),
    [selectedCourse, exportStudents],
  )
  const omitted = exportStudents.length - contacts.length
  const exportLabel = ar ? 'تصدير الطلاب' : 'Export students'
  const exportId = useId()
  const exportPopup = useRef<HTMLDivElement>(null)
  const exportTrigger = useRef<HTMLButtonElement>(null)
  const [exportErrorCourse, setExportErrorCourse] = useState<string | null>(null)
  const attendanceCounts = useMemo(() => countAttendance(attendance), [attendance])
  const coursesByStudent = useMemo(() => {
    const memberships = new Map<string, Set<string>>()
    for (const { active, studentId, courseId } of allEnrollments) {
      if (!active) continue
      const ids = memberships.get(studentId) ?? new Set<string>()
      ids.add(courseId)
      memberships.set(studentId, ids)
    }
    return new Map(
      Array.from(memberships, ([id, ids]) => [id, courses.filter((course) => ids.has(course.id))]),
    )
  }, [allEnrollments, courses])
  const movableStudents = useMemo(
    () =>
      new Map(
        allEnrollments
          .filter(
            (entry) => entry.courseId === selectedCourse?.id && entry.active && !entry.provisional,
          )
          .map((entry) => [entry.studentId, entry] as const),
      ),
    [allEnrollments, selectedCourse?.id],
  )
  const learning = useStudentSearchLearning(
    searchScope,
    searchReady && query.rosterView !== 'groups' ? query.q : '',
  )
  const { preference } = learning
  const visibleStudents = useMemo(
    () =>
      rank(query.q, {
        preference,
        attendance: (studentId) => attendancePrior(attendanceCounts, studentId),
      }),
    [rank, query.q, preference, attendanceCounts],
  )
  const exportRoster = async (download: () => void | Promise<void>) => {
    if (!selectedCourse) return
    exportPopup.current?.hidePopover()
    exportTrigger.current?.focus()
    setExportErrorCourse(null)
    try {
      await download()
    } catch {
      setExportErrorCourse(selectedCourse.id)
    }
  }
  const groupNameLabel = ar ? 'اسم المجموعة' : 'Group name'
  const rosterTable = useDataTable('roster', visibleStudents, [
    {
      id: 'first',
      label: ar ? 'الاسم الأول' : 'First name',
      value: (s) => s.firstName ?? s.name,
    },
    {
      id: 'last',
      label: ar ? 'اسم العائلة' : 'Last name',
      value: (s) => withNameQualifier(s.lastName ?? '', s.nameQualifier),
    },
    {
      id: 'phone',
      filterMode: 'literal',
      label: ar ? 'رقم الهاتف' : 'Phone',
      value: (s) => s.whatsapp,
    },
    {
      id: 'attendance',
      label: ar ? 'الحضور' : 'Attendance',
      value: (s) => {
        const count = attendanceCounts.get(s.studentId)
        return count ? (count.present / count.total) * 100 : null
      },
      filterText: (s) => {
        const count = attendanceCounts.get(s.studentId)
        return count
          ? `${((count.present / count.total) * 100).toFixed(1)}%`
          : ar
            ? 'غير مسجل'
            : 'Not recorded'
      },
    },
    {
      id: 'groupName',
      label: groupNameLabel,
      value: studentGroup,
    },
    {
      id: 'courses',
      label: ar ? 'الدورات' : 'Courses',
      value: (s) =>
        coursesByStudent
          .get(s.studentId)
          ?.map((course) => course.name)
          .join(', ') || (ar ? 'لا يوجد' : 'None'),
    },
    ...(showStatus
      ? [
          {
            id: 'active',
            choices: ar ? ['نشط', 'غير نشط'] : ['Active', 'Inactive'],
            label: ar ? 'الحالة' : courseSelected ? 'Active' : 'Status',
            value: (s: (typeof students)[number]) =>
              s.active ? (ar ? 'نشط' : 'Active') : ar ? 'غير نشط' : 'Inactive',
          },
        ]
      : []),
  ])
  // Paint the first screen before mounting hundreds of offscreen rows. Only
  // defer the initial mount, never filtering, exports or an in-place return.
  const showAllRows = useDeferredValue(true, rosterTable.rows.length <= 64)
  useLayoutEffect(() => {
    if (searchReady && query.q.trim() && query.rosterView !== 'groups')
      learning.observe(rosterTable.rows.map((student) => student.studentId))
  })
  const openResult = (id: string, element: HTMLElement) => {
    learning.select(id)
    onOpenStudent(id, element)
  }
  const count = (
    <p className="roster-count whitespace-nowrap text-sm">
      <strong>{studentCount}</strong> {t('Students')}
    </p>
  )
  return (
    <section className="panel max-[1024px]:py-3">
      {selectedCourse && (
        <div className="roster-sections flex flex-wrap items-center gap-x-3">
          <WorkspaceSectionLinks
            className="grow"
            label={ar ? 'عرض الطلاب' : 'Student view'}
            ar={ar}
            current={query.rosterView}
            sections={[
              {
                id: 'list',
                label: ar ? 'الكل' : 'All',
                href: queryHref({ rosterView: '' }),
                navigate: () => setQuery({ rosterView: '' }),
              },
              {
                id: 'groups',
                label: ar ? 'حسب المجموعة' : 'By group',
                href: queryHref({ rosterView: 'groups' }),
                navigate: () => setQuery({ rosterView: 'groups' }),
              },
            ]}
          />
          {count}
        </div>
      )}
      <TableToolbar
        model={rosterTable}
        className={`mb-1 min-[1025px]:mb-3 ${selectedCourse ? 'flex-wrap' : ''}`}
        actions={
          selectedCourse ? (
            <>
              <button
                ref={exportTrigger}
                type="button"
                className="icon-button"
                aria-label={exportLabel}
                title={exportLabel}
                popoverTarget={exportId}
              >
                <Download size={20} aria-hidden="true" />
              </button>
              <div
                ref={exportPopup}
                id={exportId}
                popover="auto"
                role="group"
                aria-label={exportLabel}
                className="table-control-popup row-actions-popup"
              >
                <button
                  type="button"
                  onClick={() =>
                    void exportRoster(() =>
                      downloadRosterCsv(selectedCourse.name, rosterRows(exportStudents, ar)),
                    )
                  }
                >
                  CSV
                </button>
                <button
                  type="button"
                  onClick={() =>
                    void exportRoster(() =>
                      downloadRosterExcel(selectedCourse.name, rosterRows(exportStudents, ar)),
                    )
                  }
                >
                  Excel
                </button>
                <button
                  type="button"
                  disabled={!contacts.length}
                  onClick={() =>
                    void exportRoster(() => downloadContacts(selectedCourse.name, contacts))
                  }
                >
                  {ar ? 'جهات الاتصال' : 'Contacts'}
                </button>
                <p role="status" className="px-3 pb-2 text-sm">
                  {ar
                    ? `${contacts.length} جهة اتصال للتصدير، ${omitted} بدون رقم صالح`
                    : `${contacts.length} ready to export, ${omitted} without a usable number`}
                </p>
              </div>
            </>
          ) : (
            count
          )
        }
      >
        <h1 className="title">{t('Your students')}</h1>
      </TableToolbar>
      {selectedCourse?.id === exportErrorCourse && (
        <p role="alert" className="mb-3">
          {ar ? 'تعذر تصدير الطلاب' : 'Could not export students'}
        </p>
      )}
      {(() => {
        const table = (
          rows: typeof rosterTable.rows,
          move?: (student: (typeof rows)[number]) => void,
          moveDisabled = false,
        ) => (
          <div
            className="role-table-scroll"
            role="region"
            aria-label={ar ? 'قائمة الطلاب' : 'Student list'}
            tabIndex={0}
          >
            <table className="mobile-record-table role-table roster-table roster-students-table">
              <colgroup>
                <col className="roster-name-column" />
                <col className="roster-name-column" />
                <col className="roster-phone-column" />
                <col className="roster-summary-column" />
                <col className="roster-group-column" />
                <col className="roster-courses-column" />
                {showStatus && <col className="roster-active-column" />}
                <col className="roster-actions-column" />
              </colgroup>
              <TableHeader model={rosterTable} actions />
              <tbody>
                {rows.map((student) => (
                  <tr key={student.studentId} data-student-id={student.studentId}>
                    <td
                      className="roster-student-name"
                      data-label={ar ? 'الاسم الأول' : 'First name'}
                    >
                      {photoUserId && photoIds?.has(student.studentId) && (
                        <RosterPhotoThumbnail
                          userId={photoUserId}
                          kind="student"
                          id={student.studentId}
                        />
                      )}
                      {showStatus && (
                        <RosterStudentStatus active={student.active} ar={ar} compact />
                      )}
                      {move && movableStudents.has(student.studentId) && (
                        <button
                          type="button"
                          className="icon-button"
                          aria-haspopup="dialog"
                          disabled={moveDisabled}
                          aria-label={
                            ar
                              ? `نقل ${studentDisplayName(student)} إلى مجموعة`
                              : `Move ${studentDisplayName(student)} to group`
                          }
                          title={
                            ar
                              ? `نقل ${studentDisplayName(student)} إلى مجموعة`
                              : `Move ${studentDisplayName(student)} to group`
                          }
                          onClick={(event) => {
                            // A tap on WebKit does not focus a button by default.
                            // Give the dialog a return target before it opens.
                            event.currentTarget.focus({ preventScroll: true })
                            move(student)
                          }}
                        >
                          <ArrowRightLeft size={20} aria-hidden="true" />
                        </button>
                      )}
                      <button
                        type="button"
                        className={
                          compact
                            ? 'icon-button roster-mobile-open'
                            : 'roster-first-name student-name-link'
                        }
                        aria-label={
                          compact
                            ? `${t('Open student')}: ${studentDisplayName(student)}`
                            : student.nameQualifier
                              ? studentDisplayName(student)
                              : undefined
                        }
                        title={compact ? t('Open student') : undefined}
                        onClick={(event) => openResult(student.studentId, event.currentTarget)}
                      >
                        <bdi>
                          <span>{student.firstName ?? student.name}</span>
                          {compact && student.firstName && student.lastName
                            ? ' ' + student.lastName
                            : ''}
                          {compact && student.nameQualifier ? ` (${student.nameQualifier})` : ''}
                        </bdi>
                        {compact && (
                          <ChevronRight
                            className="icon-directional shrink-0"
                            size={20}
                            aria-hidden="true"
                          />
                        )}
                      </button>
                    </td>
                    <td className="roster-last-name" data-label={ar ? 'اسم العائلة' : 'Last name'}>
                      <bdi>{withNameQualifier(student.lastName || '—', student.nameQualifier)}</bdi>
                    </td>
                    <td
                      className="roster-field roster-student-phone"
                      data-label={ar ? 'رقم الهاتف' : 'Phone'}
                    >
                      <Phone
                        className="roster-field-icon"
                        role="img"
                        aria-label={ar ? 'رقم الهاتف' : 'Phone'}
                      />
                      {student.whatsapp ? (
                        <PhoneNumber value={student.whatsapp} />
                      ) : ar ? (
                        'غير متوفر'
                      ) : (
                        'Not provided'
                      )}
                    </td>
                    <td className="roster-field" data-label={ar ? 'الحضور' : 'Attendance'}>
                      <ClipboardCheck
                        className="roster-field-icon"
                        role="img"
                        aria-label={ar ? 'الحضور' : 'Attendance'}
                      />
                      {(() => {
                        const count = attendanceCounts.get(student.studentId)
                        if (!count) return ar ? 'غير مسجل' : 'Not recorded'
                        return (
                          <span>
                            <strong className="tabular-nums">
                              <bdi>{((count.present / count.total) * 100).toFixed(1)}%</bdi>
                            </strong>
                            <small className="roster-session-count">
                              <span>{ar ? 'الجلسات المسجلة' : 'Recorded sessions'}: </span>
                              {count.total}
                            </small>
                          </span>
                        )
                      })()}
                    </td>
                    <td className="roster-field" data-label={groupNameLabel}>
                      <UsersRound
                        className="roster-field-icon"
                        role="img"
                        aria-label={groupNameLabel}
                      />
                      {studentGroup(student) ? (
                        <bdi className="table-pill">{studentGroup(student)}</bdi>
                      ) : (
                        <span className="muted">—</span>
                      )}
                    </td>
                    <td className="roster-field" data-label={ar ? 'الدورات' : 'Courses'}>
                      <BookOpen
                        className="roster-field-icon"
                        role="img"
                        aria-label={ar ? 'الدورات' : 'Courses'}
                      />
                      {(() => {
                        const names = coursesByStudent.get(student.studentId)
                        return names?.length ? (
                          <>
                            <div className="roster-courses-desktop">
                              {names.map((course) => (
                                <span key={course.id} className="roster-course-badge" dir="auto">
                                  {course.name}
                                </span>
                              ))}
                            </div>
                            <details className="roster-courses-mobile">
                              <summary
                                aria-label={
                                  ar ? `الدورات (${names.length})` : `Courses (${names.length})`
                                }
                              >
                                {names.length}
                              </summary>
                              <div>
                                {names.map((course) => (
                                  <span key={course.id} className="roster-course-badge" dir="auto">
                                    {course.name}
                                  </span>
                                ))}
                              </div>
                            </details>
                          </>
                        ) : ar ? (
                          'لا يوجد'
                        ) : (
                          'None'
                        )
                      })()}
                    </td>
                    {showStatus && (
                      <td
                        className="roster-student-status"
                        data-label={ar ? 'الحالة' : courseSelected ? 'Active' : 'Status'}
                      >
                        <RosterStudentStatus active={student.active} ar={ar} />
                      </td>
                    )}
                    <td className="roster-desktop-action" data-label={ar ? 'الإجراءات' : 'Actions'}>
                      <button
                        type="button"
                        className="icon-button"
                        aria-label={t('Open student')}
                        title={t('Open student')}
                        onClick={(event) => openResult(student.studentId, event.currentTarget)}
                      >
                        <UserRound
                          size={20}
                          strokeWidth={1.6}
                          aria-hidden="true"
                          focusable="false"
                        />
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )
        return selectedCourse && query.rosterView === 'groups' ? (
          <GroupedRoster
            key={`${userId}:${selectedCourse.id}`}
            courseId={selectedCourse.id}
            userId={userId}
            administrator={administrator}
            disabled={disabled}
            refresh={refresh}
            enrollments={movableStudents}
            rows={rosterTable.rows}
            renderTable={table}
            ar={ar}
          />
        ) : (
          table(showAllRows ? rosterTable.rows : rosterTable.rows.slice(0, 32))
        )
      })()}
      {!visibleStudents.length && <Empty text={t('No assigned students match this view.')} />}
    </section>
  )
}
