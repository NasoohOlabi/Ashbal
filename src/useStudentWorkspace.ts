import { homeworkPath, mineSchema, useHomework } from './homework/api'
import { useState } from 'react'
import type { CachedAccess } from './offlineAccess'
import { useCoursePreference, type useQueryState } from './queryState'
import { studentAttendanceReplica } from './roleReplica'
import { useRoleReplica } from './useRoleReplica'

export function useStudentWorkspace(
  userId: string,
  accountId: string | undefined,
  query: ReturnType<typeof useQueryState>,
  cached: CachedAccess | undefined,
) {
  const replica = useRoleReplica(studentAttendanceReplica, userId, accountId, !!accountId)
  const courses = replica.data?.courses?.filter(({ enrolled }) => enrolled !== false) ?? []
  const sideView = query.view === 'profile' || query.view === 'messages'
  const preference = useCoursePreference(
    accountId ? userId : undefined,
    {
      required: true,
      loaded: !!replica.data,
      defaultsReady: !replica.initialReadPending || !!cached?.offline,
      syncQuery: !sideView,
    },
    courses,
    query,
  )

  // Messages URLs are course-free. Carry the last explicit selection within
  // this account, and validate it against the current enrollment on every view.
  const [returnCourse, setReturnCourse] = useState('')
  if (accountId && query.courseParam !== null && query.course !== returnCourse)
    setReturnCourse(query.course)
  const requested = sideView && query.courseParam === null ? returnCourse : query.course
  const selected = courses.find(({ id }) => id === requested)
  const course =
    selected ??
    (sideView && query.courseParam !== null
      ? undefined
      : courses.find(({ id }) => id === preference.entryCourse))
  // Assignment availability only affects activation. Both tabs share the course flag.
  const courseId = course?.id ?? ''
  const pointsEnabled = !!course && course.pointsEnabled !== false
  const active = pointsEnabled && !cached
  const homeworkCourses = useHomework(
    homeworkPath('mine', { course: courseId }),
    userId,
    mineSchema,
    active,
  )
  const assignments = homeworkCourses.data?.assignments.filter(
    (assignment) => assignment.courseId === courseId,
  )
  const navigation = { id: courseId, pointsEnabled, hasHomework: !!assignments?.length }

  return { ...replica, courses, course, preference, navigation, homeworkCourses, assignments }
}

export type StudentWorkspace = ReturnType<typeof useStudentWorkspace>
export type StudentCourseNavigation = StudentWorkspace['navigation']
