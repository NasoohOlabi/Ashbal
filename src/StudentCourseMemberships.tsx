import { useState, type ReactNode } from 'react'
import type { Course, Enrollment } from '../shared/neon'
import { openChildView, queryHref } from './queryState'
import { saveEnrollmentGroups, type RosterGroup } from './rosterGroupCatalog'
import { useCourseGroups, groupEditOptions } from './useCourseGroups'
import { useWorkspaceEdits } from './useWorkspaceEdits'
import { useLanguage } from './useLanguage'
import { useWorkspaceToast } from './useWorkspaceToast'

type GroupEditor = {
  canWrite: boolean
  busy: boolean
  refresh: () => Promise<boolean>
}

export function StudentCourseMemberships({
  studentId,
  courses,
  enrollments,
  administrator,
  userId,
  editor,
}: {
  studentId: string
  courses: Course[]
  enrollments: Enrollment[]
  administrator: boolean
  userId?: string
  editor?: GroupEditor
}) {
  const { language, t } = useLanguage()
  const ar = language === 'ar'
  const byCourse = new Map(
    enrollments
      .filter((entry) => entry.studentId === studentId && entry.active && !entry.provisional)
      .map((entry) => [entry.courseId, entry]),
  )
  const memberships = courses.flatMap((course) => {
    const entry = byCourse.get(course.id)
    return entry ? [{ course, entry }] : []
  })
  const source = userId && editor?.canWrite && memberships.length ? 'all' : undefined
  const { groups, error, refresh } = useCourseGroups(userId ?? '', source)
  const unassigned = ar ? 'بلا مجموعة' : 'Unassigned'
  const groupUnavailable = ar ? 'المجموعة غير متاحة' : 'Group unavailable'
  const loadingGroups = ar ? 'جارٍ تحميل المجموعات…' : 'Loading groups…'

  return (
    <div className={editor ? 'min-w-0' : 'student-detail-courses'}>
      <div className={editor ? 'mb-2 flex flex-wrap items-center justify-between gap-x-3' : ''}>
        <h2 className={editor ? 'title' : 'sr-only'}>{ar ? 'الدورات' : 'Courses'}</h2>
        {editor && userId && (
          <MembershipLink className="course-name-link inline-flex min-h-11 items-center">
            {ar ? 'إدارة الدورات' : 'Manage courses'}
          </MembershipLink>
        )}
      </div>
      {memberships.length ? (
        <ul className={editor ? 'grid gap-2' : undefined}>
          {memberships.map(({ course, entry }) => {
            const options = groups?.filter((group) => group.courseId === course.id)
            const groupName = entry.groupId ? (entry.groupName ?? groupUnavailable) : unassigned
            return (
              <li
                className={`flex min-w-0 flex-wrap items-center [overflow-wrap:anywhere] ${
                  editor ? 'gap-x-5 gap-y-1' : 'gap-x-2'
                }`}
                key={entry.id}
              >
                {administrator && (!editor || userId) ? (
                  <MembershipLink
                    className="course-name-link inline-flex min-h-11 min-w-0 items-center"
                    courseId={course.id}
                  >
                    <bdi>{course.name}</bdi>
                  </MembershipLink>
                ) : (
                  <bdi>{course.name}</bdi>
                )}
                {editor?.canWrite && userId && options ? (
                  <EnrollmentGroupSelect
                    course={course}
                    entry={entry}
                    groups={options}
                    userId={userId}
                    disabled={editor.busy}
                    refresh={editor.refresh}
                    unassigned={unassigned}
                    groupUnavailable={groupUnavailable}
                  />
                ) : (
                  (entry.groupId || editor) && (
                    <bdi className="min-w-0 rounded-lg bg-[var(--student-divider)] px-2 py-1 text-xs">
                      {groupName}
                    </bdi>
                  )
                )}
              </li>
            )
          })}
        </ul>
      ) : (
        <p className="muted">{ar ? 'لا يوجد' : 'None'}</p>
      )}
      {editor?.canWrite && userId && memberships.length > 0 && !groups && (
        <div className="flex flex-wrap items-center gap-x-2">
          <p role="status" className="muted">
            {error ? (ar ? 'تعذّر تحميل المجموعات.' : 'Could not load groups.') : loadingGroups}
          </p>
          {error && (
            <button type="button" className="secondary" onClick={() => void refresh()}>
              {t('Try again')}
            </button>
          )}
        </div>
      )}
    </div>
  )
}

function MembershipLink({
  courseId = '',
  className,
  children,
}: {
  courseId?: string
  className: string
  children: ReactNode
}) {
  const destination = {
    view: 'courses',
    course: courseId,
    courseView: courseId ? 'students' : '',
    student: '',
    studentMode: '',
    q: '',
    group: '',
  }
  return (
    <a
      className={className}
      href={queryHref(destination)}
      onClick={(event) => {
        if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return
        event.preventDefault()
        openChildView(destination)
      }}
    >
      {children}
    </a>
  )
}

function EnrollmentGroupSelect({
  course,
  entry,
  groups,
  userId,
  disabled,
  refresh,
  unassigned,
  groupUnavailable,
}: {
  course: Course
  entry: Enrollment
  groups: RosterGroup[]
  userId: string
  disabled: boolean
  refresh: GroupEditor['refresh']
  unassigned: string
  groupUnavailable: string
}) {
  const { language, t } = useLanguage()
  const notify = useWorkspaceToast()
  const { delivery } = useWorkspaceEdits()
  const ar = language === 'ar'
  const [saving, setSaving] = useState(false)
  const [failure, setFailure] = useState<{ groupId: string | null; saved: boolean }>()
  const groupId = entry.groupId ?? ''

  async function save(nextGroupId: string | null, saved = false) {
    setSaving(true)
    setFailure(undefined)
    try {
      if (delivery) {
        const queued = await delivery.save(
          {
            path: '/api/groups/enrollments',
            body: { courseId: course.id, studentIds: [entry.studentId], groupId: nextGroupId },
          },
          groupEditOptions(
            [entry],
            groups.find((group) => group.id === nextGroupId),
          ),
        )
        if (queued) {
          notify({
            kind: 'success',
            message: ar
              ? 'حُفظت على جهازك. المزامنة قيد الانتظار.'
              : 'Saved on this device. Waiting to sync.',
          })
          return
        }
      } else if (!saved)
        await saveEnrollmentGroups(userId, course.id, [entry.studentId], nextGroupId)
      saved = true
      if (!delivery && !(await refresh())) throw new Error('Group refresh failed')
      notify({ kind: 'success', message: ar ? 'حُفظت مجموعة الدورة.' : 'Course group saved.' })
    } catch {
      setFailure({ groupId: nextGroupId, saved })
    } finally {
      setSaving(false)
    }
  }

  return (
    <>
      <select
        className="min-h-11 min-w-0 max-w-full"
        dir="auto"
        aria-label={ar ? `مجموعة ${course.name}` : `Group for ${course.name}`}
        disabled={disabled || saving || failure?.saved}
        value={groupId}
        onChange={(event) => void save(event.target.value || null)}
      >
        <option value="">{unassigned}</option>
        {groupId && !groups.some((group) => group.id === groupId) && (
          <option value={groupId} disabled>
            {groupUnavailable}
          </option>
        )}
        {groups.map((group) => (
          <option key={group.id} value={group.id}>
            {group.name}
          </option>
        ))}
      </select>
      {failure && (
        <div className="flex basis-full flex-wrap items-center gap-x-2">
          <p role="alert">
            {failure.saved
              ? ar
                ? 'حُفظت المجموعة وتعذّر تحديث عرضها.'
                : 'The group was saved. Its display could not be refreshed.'
              : ar
                ? 'تعذّر حفظ مجموعة الدورة.'
                : 'Could not save the course group.'}
          </p>
          <button
            type="button"
            className="secondary"
            disabled={disabled || saving}
            onClick={() => void save(failure.groupId, failure.saved)}
          >
            {t('Try again')}
          </button>
        </div>
      )}
    </>
  )
}
