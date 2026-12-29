import { studentDisplayName } from '../shared/studentNames'
import { attendanceToday, openChildView, useCoursePreference, useQueryState } from './queryState'
import { TableHeader, TableToolbar } from './DataTable'
import { useDataTable, useVisibleRows } from './useDataTable'
import { StudentPoints } from './StudentPoints'
import {
  CalendarDays,
  CircleCheck,
  CircleMinus,
  CircleX,
  GraduationCap,
  RefreshCw,
  Users,
} from 'lucide-react'
import { useLanguage } from './useLanguage'
import type { Profile } from './ProfileMenu'
import { WorkspaceNavigation } from './WorkspaceNavigation'
import { WorkspacePageHeader } from './WorkspacePageHeader'
import { studentAttendanceReplica } from './roleReplica'
import type { CachedAccess } from './offlineAccess'
import { useRoleReplica } from './useRoleReplica'
import { homeworkPath, mineSchema, useHomework } from './homework/api'
import { StudentHomework } from './homework/StudentHomework'
import type { Drafts } from './homework/drafts'
import { StudentOverview } from './StudentOverview'
import { useStudentOverview } from './useStudentOverview'
const statusIcons = { present: CircleCheck, absent: CircleX, excused: CircleMinus }

export function StudentAttendance({
  userId,
  accountId,
  signOut,
  cached,
  profile,
  drafts,
}: {
  userId: string
  accountId: string
  cached?: CachedAccess
  signOut: () => void
  profile: Profile
  drafts: Drafts
}) {
  const { language, t } = useLanguage()
  const ar = language === 'ar'
  const query = useQueryState()
  const { data, error, loading, initialReadPending, refresh } = useRoleReplica(
    studentAttendanceReplica,
    userId,
    accountId,
  )
  const courses = data?.courses?.filter((entry) => entry.enrolled !== false) ?? []
  const preference = useCoursePreference(
    userId,
    { required: true, loaded: !!data, defaultsReady: !initialReadPending || !!cached?.offline },
    courses,
    query,
  )
  const points = query.view === 'points'
  const homework = query.view === 'homework'
  const courseId = courses.find((entry) => entry.id === query.course)?.id || preference.entryCourse
  const course = courses.find((entry) => entry.id === courseId)
  const disabled = course?.pointsEnabled === false
  const overview = useStudentOverview(userId, courseId, !!course && !disabled && !cached)
  const attendance = (data?.attendance ?? [])
    .filter((item) => !!course && item.courseId === courseId)
    .sort((a, b) => b.date.localeCompare(a.date))
  const attendanceTable = useDataTable('portal-attendance', attendance, [
    {
      id: 'course',
      label: ar ? 'الدورة' : 'Course',
      value: (item) => item.course ?? (ar ? 'سجل سابق' : 'Previous record'),
    },
    { id: 'date', filterMode: 'literal', label: t('Date'), value: (item) => item.date },
    {
      id: 'status',
      choices: [t('present'), t('absent'), t('excused')],
      label: ar ? 'الحالة' : 'Status',
      value: (item) => t(item.status),
    },
  ])
  const visibleRows = useVisibleRows(attendanceTable.rows)
  const today = attendanceToday()
  const homeworkCourses = useHomework(
    homeworkPath('mine', { course: courseId }),
    userId,
    mineSchema,
    !!course && !cached,
  )
  const assignments = homeworkCourses.data?.assignments.filter(
    (assignment) => assignment.courseId === courseId,
  )
  const due = assignments?.filter((assignment) => assignment.due) ?? []
  const homeworkData = useHomework(
    homeworkPath('mine', {
      course: courseId,
      through: query.homeworkDate || today,
      ...(query.homeworkAssignment ? { assignment: query.homeworkAssignment } : {}),
    }),
    userId,
    mineSchema,
    homework && !!course && !cached,
  )
  function openHomework(targetCourse: string, assignment = '') {
    openChildView({
      view: 'homework',
      homeworkView: 'day',
      homeworkDate: '',
      homeworkAssignment: assignment,
      course: targetCourse || courseId,
    })
  }
  return (
    <div className="workspace">
      <WorkspaceNavigation
        administrator={false}
        student
        noCourses={!course}
        homeworkAvailable={!!assignments?.length}
        contentReady={!loading || !!cached?.offline}
        pointsEnabled={course?.pointsEnabled}
        courses={
          courses.length
            ? courses.map((entry) => ({ id: entry.id, name: entry.name, closed: !entry.open }))
            : undefined
        }
        courseName={course?.name}
        currentCourse={courseId || query.courseScope}
        personalDefault={preference.personalDefault}
        chooseDefault={preference.chooseDefault}
        offline={!!cached}
        profile={profile}
        leave={signOut}
      />
      <main id="main-content" className="workspace-main" tabIndex={-1}>
        {!course ? (
          <section className="panel">
            <p role="status">
              {!data
                ? error || cached
                  ? ar
                    ? 'أعد الاتصال لتحميل الدورات.'
                    : 'Reconnect to load courses.'
                  : t('Loading records…')
                : ar
                  ? 'لست مسجلاً في أي دورة حالياً.'
                  : 'You are not enrolled in any courses yet.'}
            </p>
            <button
              className="secondary"
              disabled={loading}
              onClick={() => {
                cached?.reconnect()
                void refresh()
              }}
            >
              {t('Refresh')}
            </button>
          </section>
        ) : homework ? (
          <StudentHomework
            userId={userId}
            course={courseId}
            offline={!!cached}
            drafts={drafts}
            mine={homeworkData.data}
            retry={homeworkData.retry}
            refresh={homeworkData.retry}
          />
        ) : (
          !points && (
            <>
              <WorkspacePageHeader
                title={ar ? 'حضوري' : 'My attendance'}
                actions={
                  <TableToolbar
                    model={attendance.length ? attendanceTable : undefined}
                    actions={
                      <button
                        className="icon-button"
                        aria-label={t('Refresh')}
                        title={t('Refresh')}
                        onClick={() => {
                          cached?.reconnect()
                          homeworkCourses.retry()
                          void refresh()
                        }}
                      >
                        <RefreshCw
                          size={20}
                          strokeWidth={1.6}
                          aria-hidden="true"
                          focusable="false"
                        />
                      </button>
                    }
                  >
                    {null}
                  </TableToolbar>
                }
              />
              {homeworkCourses.error != null && (
                <p role="alert">
                  {ar
                    ? 'تعذّر تحميل الواجبات. اضغط على زر التحديث للمحاولة مجددًا.'
                    : 'Could not load homework. Select Refresh to try again.'}
                </p>
              )}
              {data && (
                <dl className="student-identity grid grid-cols-2 gap-2 break-words">
                  <div>
                    <dt>
                      <GraduationCap size={19} aria-hidden="true" />
                      {ar ? 'الطالب' : 'Student'}
                    </dt>
                    <dd>
                      <bdi>{studentDisplayName(data.student)}</bdi>
                    </dd>
                  </div>
                  <div>
                    <dt>
                      <Users size={18} aria-hidden="true" />
                      {ar ? 'اسم المجموعة' : 'Group name'}
                    </dt>
                    <dd>
                      <bdi>{data.student.groupName || '—'}</bdi>
                    </dd>
                  </div>
                </dl>
              )}
              {(data || homeworkCourses.data) && (
                <StudentOverview
                  due={due}
                  noHomework={assignments?.length === 0}
                  openHomework={openHomework}
                  overview={overview}
                  course={courseId}
                  offline={!!cached}
                  disabled={disabled}
                />
              )}
              {cached?.offline && <p role="status">{ar ? 'غير متصل' : 'Offline'}</p>}
              {loading && !data && !cached?.offline && (
                <p role="status">{ar ? 'جارٍ التحميل…' : 'Loading…'}</p>
              )}
              {(cached?.offline || error) && !data && (
                <p role="status">
                  {ar ? 'أعد الاتصال لعرض سجل الحضور.' : 'Connect to load your attendance.'}
                </p>
              )}
              {error && data && !cached?.offline && (
                <p role="status">
                  {ar
                    ? 'نعرض سجل الحضور المحفوظ على هذا الجهاز.'
                    : 'Showing attendance saved on this device.'}
                </p>
              )}
              {data && (
                <section className="panel student-history">
                  {attendance.length > 0 && (
                    <div className="student-counts">
                      {(['present', 'absent', 'excused'] as const).map((status) => {
                        const Icon = statusIcons[status]
                        return (
                          <div key={status} data-status={status}>
                            <strong>
                              <Icon size={18} aria-hidden="true" />
                              {attendance.filter((item) => item.status === status).length}
                            </strong>
                            {t(status)}
                          </div>
                        )
                      })}
                    </div>
                  )}
                  {attendance.length > 0 && !attendance.some((item) => item.date === today) && (
                    <p className="student-today">
                      {ar
                        ? '\u0644\u0627 \u064a\u0648\u062c\u062f \u0633\u062c\u0644 \u062d\u0636\u0648\u0631 \u0644\u0644\u064a\u0648\u0645.'
                        : 'No attendance recorded today.'}
                    </p>
                  )}
                  {attendance.length ? (
                    <table
                      className="compact-record-table role-table"
                      aria-rowcount={attendanceTable.rows.length + 1}
                    >
                      <TableHeader model={attendanceTable} />
                      <tbody>
                        {visibleRows.map((item) => (
                          <tr key={`${item.enrollmentId ?? 'legacy'}:${item.date}`}>
                            <td data-label={ar ? 'الدورة' : 'Course'}>
                              {item.course ?? (ar ? 'سجل سابق' : 'Previous record')}
                            </td>
                            <td className="tabular-nums" data-label={t('Date')}>
                              <bdi>{item.date}</bdi>
                            </td>
                            <td data-label={ar ? 'الحالة' : 'Status'}>
                              <span data-status={item.status}>{t(item.status)}</span>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  ) : (
                    <p className="student-empty">
                      <CalendarDays size={26} aria-hidden="true" />
                      {course
                        ? ar
                          ? 'لا توجد سجلات حضور لهذه الدورة بعد.'
                          : 'No attendance records for this course yet.'
                        : ar
                          ? 'لا توجد سجلات حضور بعد.'
                          : 'No attendance records yet.'}
                    </p>
                  )}
                </section>
              )}
            </>
          )
        )}
        {course && (
          <StudentPoints
            key={JSON.stringify([courseId, course?.pointsEnabled === false])}
            overview={overview}
            visible={points}
            userId={userId}
            course={courseId}
            offline={!!cached}
            disabled={disabled}
          />
        )}
      </main>
    </div>
  )
}
