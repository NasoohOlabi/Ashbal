import { useEffect } from 'react'
import { studentDisplayName } from '../shared/studentNames'
import {
  attendanceToday,
  openChildView,
  setQuery,
  useCoursePreference,
  useQueryState,
} from './queryState'
import { StudentAttendanceCalendar } from './StudentAttendanceCalendar'
import { TableHeader } from './DataTable'
import type { useAttendanceHistory } from './useAttendanceHistory'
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
  const active = !!course && !disabled && !cached
  useEffect(() => {
    if ((homework || points) && disabled) setQuery({ view: 'notebook', course: courseId })
  }, [homework, points, disabled, courseId])
  const overview = useStudentOverview(userId, courseId, active)
  const attendance = (data?.attendance ?? []).filter((item) => item.courseId === courseId)
  const today = attendanceToday()
  const homeworkCourses = useHomework(
    homeworkPath('mine', { course: courseId }),
    userId,
    mineSchema,
    active,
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
    homework && active,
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
        homeworkAvailable={disabled ? undefined : !!assignments?.length}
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
        ) : homework && !disabled ? (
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
                  <button
                    className="icon-button"
                    aria-label={t('Refresh')}
                    title={t('Refresh')}
                    onClick={() => {
                      cached?.reconnect()
                      if (active) homeworkCourses.retry()
                      void refresh()
                    }}
                  >
                    <RefreshCw size={20} strokeWidth={1.6} aria-hidden="true" focusable="false" />
                  </button>
                }
              />
              {!disabled && homeworkCourses.error != null && (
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
              {!disabled && (data || homeworkCourses.data) && (
                <StudentOverview
                  due={due}
                  noHomework={assignments?.length === 0}
                  openHomework={openHomework}
                  overview={overview}
                  course={courseId}
                  offline={!!cached}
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
                <AttendanceHistory
                  key={courseId}
                  attendance={attendance}
                  studentId={data.student.studentId}
                  courseName={course.name}
                />
              )}
            </>
          )
        )}
        {course && (
          <StudentPoints
            key={JSON.stringify([courseId, course?.pointsEnabled === false])}
            overview={overview}
            visible={points && !disabled}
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

type FamilyHistory = ReturnType<typeof useAttendanceHistory>
export function AttendanceHistory(
  props:
    | FamilyHistory
    | {
        attendance: FamilyHistory['attendance']
        studentId: string
        courseName: string
      },
) {
  const { attendance } = props
  const courseOnly = 'studentId' in props
  const { language, t } = useLanguage()
  const ar = language === 'ar'
  const excusedLabel = courseOnly && ar ? 'غياب مبرر' : undefined
  const today = attendanceToday()
  return (
    <section className="panel student-history">
      {attendance.length > 0 && (
        <div className="student-counts">
          {(['present', 'absent', 'excused'] as const).map((status) => {
            const count = attendance.filter((item) => item.status === status).length
            if (courseOnly && status === 'excused' && count === 0) return null
            const Icon = statusIcons[status]
            return (
              <div key={status} data-status={status}>
                <strong>
                  <Icon size={18} aria-hidden="true" />
                  {count}
                </strong>
                {status === 'excused' ? (excusedLabel ?? t(status)) : t(status)}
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
        courseOnly ? (
          <StudentAttendanceCalendar
            excusedLabel={excusedLabel}
            records={attendance.map((item) => ({
              value: { ...item, kind: 'attendance', studentId: props.studentId },
              courseName: item.course ?? props.courseName,
            }))}
          />
        ) : (
          <table
            className="compact-record-table role-table"
            aria-rowcount={props.attendanceTable.rows.length + 1}
          >
            <TableHeader model={props.attendanceTable} />
            <tbody>
              {props.visibleRows.map((item) => (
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
        )
      ) : (
        <p className="student-empty">
          <CalendarDays size={26} aria-hidden="true" />
          {courseOnly
            ? ar
              ? 'لا توجد سجلات حضور لهذه الدورة بعد.'
              : 'No attendance records for this course yet.'
            : ar
              ? 'لا توجد سجلات حضور بعد.'
              : 'No attendance records yet.'}
        </p>
      )}
    </section>
  )
}
