import { appendUnconfirmed, projectEdits, replaceRow } from '@nasooholabi/sanad-core/projection'
import type { z } from 'zod'
import type { LedgerEvent } from '../shared/ledger'
import {
  courseSchema,
  enrollmentSchema,
  type neonAdminBoardSchema,
  type rosterStudentInputSchema,
  type NeonRosterStudent,
  type Course,
  type Enrollment,
} from '../shared/neon'
import type { WorkspaceEntry } from './workspaceJournal'

type Board = z.infer<typeof neonAdminBoardSchema>
type StudentInput = z.infer<typeof rosterStudentInputSchema>

export function visibleEdit(entry: WorkspaceEntry, key: string) {
  return entry.state !== 'review' && entry.remaining.includes(key)
}

function studentFields(value: StudentInput) {
  return { ...value, name: [value.firstName, value.lastName].filter(Boolean).join(' ') }
}

export function projectBoard(board: Board | null, entries: WorkspaceEntry[]) {
  if (!board) return board
  let { students, teacherDirectory, teachers } = board
  for (const entry of entries) {
    if (!visibleEdit(entry, 'board')) continue
    const { change } = entry
    if (change.path === '/api/admin/teachers/save') {
      const { id, ...value } = change.body
      const previous = teacherDirectory.find((row) => row.teacherId === id)
      teacherDirectory = replaceRow(teacherDirectory, (row) => row.teacherId === id, {
        teacherId: id,
        groups: [],
        approvedAccess: false,
        rosterOnly: true,
        ...previous,
        ...value,
        revision: entry.revision ?? previous?.revision,
      })
      teachers = teachers.map((row) => (row.teacherId === id ? { ...row, name: value.name } : row))
    } else if (
      change.path === '/api/admin/students' ||
      change.path === '/api/admin/students/enroll' ||
      change.path === '/api/admin/students/attendance'
    ) {
      const input = change.path === '/api/admin/students' ? change.body : change.body.student
      const previous = students.find((row) => row.studentId === input.studentId)
      students = replaceRow(students, (row) => row.studentId === input.studentId, {
        ...previous,
        ...studentFields(input),
        whatsapp: input.whatsapp ?? previous?.whatsapp ?? null,
        location: input.location ?? previous?.location ?? null,
        birthYear: input.birthYear ?? previous?.birthYear ?? null,
        revision: entry.revision ?? previous?.revision,
      })
    }
  }
  return students === board.students && teacherDirectory === board.teacherDirectory
    ? board
    : { ...board, students, teacherDirectory, teachers }
}

type Catalog = { roster: NeonRosterStudent[]; courses: Course[]; enrollments: Enrollment[] }

export function projectCatalog(input: Catalog, entries: WorkspaceEntry[]) {
  let { roster, courses, enrollments } = input
  function enroll(
    values: Pick<Enrollment, 'id' | 'courseId' | 'studentId'> & {
      [K in keyof Enrollment]?: Enrollment[K] | undefined
    },
    revision?: string,
  ) {
    const row = enrollments.find((e) => e.id === values.id)
    const enrollment = enrollmentSchema.parse({
      level: '',
      practical: null,
      theory: null,
      ...row,
      ...values,
      provisional: false,
      revision: revision ?? row?.revision,
    })
    enrollments = replaceRow(
      enrollments,
      (e) =>
        e.id === enrollment.id ||
        (e.courseId === values.courseId && e.studentId === values.studentId),
      enrollment,
    )
  }
  for (const entry of entries) {
    if (!visibleEdit(entry, 'catalog')) continue
    const { change, revision } = entry
    switch (change.path) {
      case '/api/admin/students':
      case '/api/admin/students/enroll':
      case '/api/admin/students/attendance': {
        const input = change.path === '/api/admin/students' ? change.body : change.body.student
        const student = roster.find((row) => row.studentId === input.studentId)
        roster = replaceRow(roster, (row) => row.studentId === input.studentId, {
          kind: 'student',
          ...student,
          ...studentFields(input),
        })
        if (change.path !== '/api/admin/students')
          enroll({ ...change.body.enrollment, studentId: input.studentId, active: true }, revision)
        break
      }
      case '/api/admin/courses':
      case '/api/admin/courses/status': {
        const previous = courses.find((row) => row.id === change.body.id)
        if (!previous && change.path === '/api/admin/courses/status') break
        const course = courseSchema.parse({
          ...previous,
          ...change.body,
          revision: revision ?? previous?.revision,
        })
        courses = replaceRow(courses, (row) => row.id === course.id, course)
        break
      }
      case '/api/admin/enrollments/membership':
        enroll(change.body, revision)
        break
      case '/api/admin/enrollments/assignment': {
        const { body } = change
        const ids = new Set(body.kind === 'edit' ? [body.id] : body.ids)
        enrollments = enrollments.map((row) =>
          ids.has(row.id)
            ? {
                ...row,
                revision: revision ?? row.revision,
                level: body.level ?? row.level,
                ...(body.teacherId !== undefined
                  ? { teacherId: body.teacherId, teacherName: null }
                  : {}),
                ...(body.kind === 'edit' && body.active !== undefined
                  ? { active: body.active }
                  : {}),
              }
            : row,
        )
        break
      }
      case '/api/admin/enrollments/materials': {
        const key = change.body.item === 'folder' ? 'folderReceivedOn' : 'quranJuzReceivedOn'
        enrollments = enrollments.map((row) =>
          row.id === change.body.id
            ? {
                ...row,
                revision: revision ?? row.revision,
                [key]: entry.receivedOn ?? null,
              }
            : row,
        )
        break
      }
      case '/api/groups/enrollments': {
        const { courseId, groupId, studentIds } = change.body
        const ids = new Set(studentIds)
        enrollments = enrollments.map((row) =>
          row.courseId === courseId && ids.has(row.studentId)
            ? {
                ...row,
                groupId,
                groupName: entry.groupName ?? null,
                revision: revision ?? row.revision,
              }
            : row,
        )
        break
      }
      case '/api/groups/save':
        enrollments = enrollments.map((row) =>
          row.groupId === change.body.id ? { ...row, groupName: change.body.name } : row,
        )
        break
    }
  }
  return { roster, courses, enrollments }
}

// Preserve confirmed database order. Append only provisional events with
// their original identity, never replace/reorder a confirmed event by time.
export function projectWorkspaceEvents(
  events: LedgerEvent[],
  entries: WorkspaceEntry[],
  actor: string,
) {
  const extra = projectEdits<LedgerEvent[], WorkspaceEntry>(
    [],
    entries,
    'events',
    (extra, entry) => {
      const { change } = entry
      if (change.path === '/api/events/correct') extra.push(...change.body.events)
      if (change.path === '/api/admin/students/attendance') {
        const { student, enrollment, attendance } = change.body
        extra.push({
          id: attendance.id,
          actor,
          clientTime: attendance.clientTime,
          receivedAt: '',
          payload: {
            kind: 'attendance',
            studentId: student.studentId,
            enrollmentId: enrollment.id,
            date: attendance.date,
            status: 'present',
          },
        })
      }
      return extra
    },
  )
  if (!extra.length) return events
  const combined = appendUnconfirmed(events, extra, (event) => event.id)
  return combined === events ? events : [...combined]
}
