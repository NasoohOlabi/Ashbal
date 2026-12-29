import { studentDisplayName } from '../shared/studentNames'
import { attendanceToday, openChildView, useCoursePreference, useQueryState } from './queryState'
import { TableHeader, TableToolbar } from './DataTable'
import { useDataTable, useVisibleRows } from './useDataTable'
import { StudentPoints } from './StudentPoints'
import {
  BookOpenCheck,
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
  const { data, error, loading, refresh } = useRoleReplica(
    studentAttendanceReplica,
    userId,
    accountId,
  )
  const courses = data?.courses?.filter((entry) => entry.enrolled !== false) ?? []
  const preference = useCoursePreference(
    userId,
    { loaded: !!data?.courses, defaultsReady: !loading || !!cached?.offline },
    courses,
    query,
  )
  const points = query.view === 'points'
  const homework = query.view === 'homework'
  const courseId = points ? preference.pointsCourse : query.course || preference.entryCourse
  const course = courses.find((entry) => entry.id === courseId)
  const attendance = (data?.attendance ?? [])
    .filter((item) => !data?.courses || !courseId || item.courseId === courseId)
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
  const homeworkCourses = useHomework(homeworkPath('mine'), userId, mineSchema, !cached)
  const hasHomework = homeworkCourses.data?.assignments.some(
    (assignment) => !courseId || assignment.courseId === courseId,
  )
  const due = homeworkCourses.data?.assignments.filter((assignment) => assignment.due) ?? []
  const homeworkCourse = courseId || (due.length === 1 ? due[0].courseId : '')
  const homeworkData = useHomework(
    homeworkPath('mine', {
      ...(homeworkCourse ? { course: homeworkCourse } : {}),
      through: query.homeworkDate || today,
      ...(query.homeworkAssignment ? { assignment: query.homeworkAssignment } : {}),
    }),
    userId,
    mineSchema,
    homework && !cached,
  )
  function openHomework(targetCourse: string, assignment = '') {
    openChildView({
      view: 'homework',
      homeworkView: 'day',
      homeworkDate: '',
      homeworkAssignment: assignment,
      course: targetCourse || 'all',
    })
  }
  return (
    <div className="workspace">
      <WorkspaceNavigation
        administrator={false}
        student
        homeworkAvailable={hasHomework || homework}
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
        {homework ? (
          <StudentHomework
            userId={userId}
            course={homeworkCourse}
            offline={!!cached}
            drafts={drafts}
            mine={homeworkData.data}
            retry={homeworkData.retry}
            refresh={homeworkData.retry}
          />
        ) : points ? (
          <>
            {hasHomework && (
              <button
                className="secondary min-h-11"
                type="button"
                onClick={() => openHomework(homeworkCourse)}
              >
                {ar ? 'واجباتي' : 'My homework'}
              </button>
            )}
            <StudentPoints
              userId={userId}
              course={courseId}
              offline={!!cached}
              disabled={course?.pointsEnabled === false}
            />
          </>
        ) : (
          <>
            {due.length === 0 && homeworkCourses.data && (
              <button
                type="button"
                className="secondary mb-3 inline-flex min-h-12 items-center gap-2"
                onClick={() => openHomework('')}
              >
                <BookOpenCheck size={20} aria-hidden="true" />
                {ar ? 'واجباتي' : 'My homework'}
              </button>
            )}
            {due.length > 0 && (
              <div className="mb-3 flex flex-wrap gap-2">
                {due.map(({ id, courseId, courseName, label }) => (
                  <button
                    className="primary inline-flex min-h-12 max-w-full items-center gap-2 text-start"
                    key={id}
                    type="button"
                    onClick={() => openHomework(courseId, id)}
                  >
                    <BookOpenCheck size={20} className="shrink-0" aria-hidden="true" />
                    <span className="min-w-0 wrap-anywhere">
                      {ar ? 'ابدأ واجب اليوم' : 'Start today’s homework'} · <bdi>{courseName}</bdi>
                      {due.length > 1 && (
                        <>
                          {' '}
                          · <bdi>{label[language]}</bdi>
                        </>
                      )}
                    </span>
                  </button>
                ))}
              </div>
            )}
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
                      <RefreshCw size={20} strokeWidth={1.6} aria-hidden="true" focusable="false" />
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
            {data && (
              <StudentOverview
                userId={userId}
                course={courseId}
                offline={!!cached}
                disabled={course?.pointsEnabled === false}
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
        )}
      </main>
    </div>
  )
}
