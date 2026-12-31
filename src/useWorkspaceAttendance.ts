import { useLanguage } from './useLanguage'
import { useRef, useState } from 'react'
import { attendanceScopeKey, type projectEvents, type Payload, type Status } from '../shared/ledger'
import { enrollAndMarkPresent, type EnrollPresentRequest } from './neon'
import { useWorkspaceToast } from './useWorkspaceToast'
import type { Enrollment, NeonRosterStudent } from '../shared/neon'

export type AttendanceMarks = Partial<Record<string, { status: Status | null }>>
export type EnrollmentStatus = 'pending' | 'failed'
type EnrollPresentAttempt = { body: EnrollPresentRequest; status: EnrollmentStatus }

export function useWorkspaceAttendance({
  userId,
  courseId,
  courseScope,
  date,
  disabled,
  unenrolledStudents,
  activeEnrollments,
  attendanceVersions,
  save: saveAttendance,
  refreshAfterWrite,
}: {
  userId: string
  courseId: string
  courseScope: string
  date: string
  disabled: boolean
  unenrolledStudents?: NeonRosterStudent[]
  activeEnrollments: Enrollment[]
  attendanceVersions: ReturnType<typeof projectEvents>['attendanceVersions']
  save: (
    payloads: Payload[],
    observedMark?: string | null,
    presentAfter?: Promise<void>,
  ) => Promise<boolean>
  refreshAfterWrite: () => Promise<boolean>
}) {
  const { t } = useLanguage()
  const notify = useWorkspaceToast()
  const [sessionMarks, setSessionMarks] = useState<Record<string, AttendanceMarks>>({})
  const sessionKey = `${courseScope}:${date}`
  const attendanceSaves = useRef<Promise<void>>(Promise.resolve())
  const presentation = useRef<Promise<void> | undefined>(undefined)
  const enrollmentAttempts = useRef(new Map<string, EnrollPresentAttempt>())
  const [enrollmentStatuses, setEnrollmentStatuses] = useState(
    () => new Map<string, EnrollmentStatus>(),
  )
  const enrollmentAttemptKey = (studentId: string) => `${courseId}:${date}:${studentId}`
  async function enrollPresent(studentId: string) {
    if (
      !unenrolledStudents ||
      disabled ||
      !navigator.onLine ||
      !unenrolledStudents.some((student) => student.studentId === studentId)
    )
      return false
    const key = enrollmentAttemptKey(studentId)
    const previous = enrollmentAttempts.current.get(key)
    if (previous?.status === 'pending') return false
    const body = previous?.body ?? {
      courseId,
      studentId,
      attendance: {
        id: crypto.randomUUID(),
        clientTime: new Date().toISOString(),
        date,
      },
    }
    enrollmentAttempts.current.set(key, { body, status: 'pending' })
    setEnrollmentStatuses((current) => new Map(current).set(key, 'pending'))
    try {
      await enrollAndMarkPresent(userId, body)
      if (!(await refreshAfterWrite())) throw new Error('Attendance refresh failed')
      enrollmentAttempts.current.delete(key)
      setEnrollmentStatuses((current) => {
        const next = new Map(current)
        next.delete(key)
        return next
      })
      notify({ kind: 'success', message: t('Student enrolled and marked Present.') })
      return true
    } catch {
      enrollmentAttempts.current.set(key, { body, status: 'failed' })
      setEnrollmentStatuses((current) => new Map(current).set(key, 'failed'))
      return false
    }
  }
  async function markAttendance(studentId: string, status: Status | null) {
    const enrollment = activeEnrollments.find((entry) => entry.studentId === studentId)
    if (!enrollment) return false
    const mark = { status }
    const observed = sessionMarks[sessionKey]?.[studentId]
      ? undefined
      : (attendanceVersions.get(
          attendanceScopeKey({ studentId, enrollmentId: enrollment.id, date }),
        )?.event.id ?? null)
    setSessionMarks((previous) => ({
      ...previous,
      [sessionKey]: { ...previous[sessionKey], [studentId]: mark },
    }))
    // Keep local commits in tap order, including taps across sessions.
    const save = attendanceSaves.current.then(async () => {
      // Keep the immediate marks visible through the taps already waiting.
      // Only presentation joins this promise, never a write in the chain.
      if (!presentation.current) {
        presentation.current = attendanceSaves.current
        void presentation.current.then(() => {
          presentation.current = undefined
        })
      }
      const presentAfter = presentation.current
      const saved = await saveAttendance(
        [
          {
            kind: 'attendance',
            studentId,
            enrollmentId: enrollment.id,
            date,
            status,
          },
        ],
        observed,
        presentAfter,
      )
      void presentAfter.then(() =>
        setSessionMarks((previous) => {
          const marks = previous[sessionKey]
          if (marks?.[studentId] !== mark) return previous
          const remaining = { ...marks }
          delete remaining[studentId]
          return { ...previous, [sessionKey]: remaining }
        }),
      )
      return saved
    })
    attendanceSaves.current = save.then(() => undefined)
    return save
  }

  return {
    unsettled:
      enrollmentStatuses.size > 0 ||
      Object.values(sessionMarks).some((marks) => Object.keys(marks).length > 0),
    pendingMarks: sessionMarks[sessionKey],
    markAttendance,
    enrollPresent,
    enrollmentStatus: (studentId: string) =>
      enrollmentStatuses.get(enrollmentAttemptKey(studentId)),
  }
}
