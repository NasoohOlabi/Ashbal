import { describe, expect, test } from 'vitest-runner'
import {
  attendanceScopeKeySchema,
  courseIdSchema,
  enrollmentIdSchema,
  eventIdSchema,
  formatAttendanceScopeKey,
  groupById,
  groupIdSchema,
  indexById,
  isIsoDate,
  isUuid,
  isoDateSchema,
  isoDateTimeSchema,
  isoOffsetDateTimeSchema,
  parseCourseId,
  parseEnrollmentId,
  parseEventId,
  parseGroupId,
  parseIsoDate,
  parseIsoDateTime,
  parseRevision,
  parseStudentId,
  parseTeacherId,
  parseUserId,
  revisionSchema,
  studentIdSchema,
  teacherIdSchema,
  userIdSchema,
  type AttendanceScopeKey,
  type CourseId,
  type EnrollmentId,
  type IsoDate,
  type Revision,
  type StudentId,
  type TeacherId,
  type UserId,
} from '../shared/ids'
import { attendanceScopeKey } from '../shared/ledger'
import { gradeOperationSchema } from '../shared/gradeSync'
import { offlineAttendanceRecordSchema } from '../shared/offlineAttendance'
import { brandedStudentTrashActionSchema, studentTrashSchema } from '../shared/studentTrash'
import { telegramGrantBinding, telegramTeacherGrantBinding } from '../shared/telegram-grants'
import {
  brandedGroupMembershipSchema,
  brandedMemorizationRecordSchema,
} from '../shared/workspaceEdits'

const sampleUuid = '11111111-1111-4111-8111-111111111111'
const secondUuid = '22222222-2222-4222-8222-222222222222'
const thirdUuid = '33333333-3333-4333-8333-333333333333'

describe('shared/ids runtime validation', () => {
  test('parses valid UUID domain IDs and rejects invalid values', () => {
    expect(parseStudentId(sampleUuid)).toBe(sampleUuid)
    expect(parseCourseId(sampleUuid)).toBe(sampleUuid)
    expect(parseEnrollmentId(sampleUuid)).toBe(sampleUuid)
    expect(parseGroupId(sampleUuid)).toBe(sampleUuid)
    expect(parseEventId(sampleUuid)).toBe(sampleUuid)
    expect(parseTeacherId(sampleUuid)).toBe(sampleUuid)
    expect(parseUserId('auth-user-1')).toBe('auth-user-1')

    for (const invalid of ['', 'not-a-uuid', '1234', null, undefined, 42]) {
      expect(studentIdSchema.safeParse(invalid).success).toBe(false)
      expect(courseIdSchema.safeParse(invalid).success).toBe(false)
      expect(enrollmentIdSchema.safeParse(invalid).success).toBe(false)
      expect(groupIdSchema.safeParse(invalid).success).toBe(false)
      expect(eventIdSchema.safeParse(invalid).success).toBe(false)
      expect(teacherIdSchema.safeParse(invalid).success).toBe(false)
    }

    expect(userIdSchema.safeParse('').success).toBe(false)
    expect(userIdSchema.safeParse(null).success).toBe(false)
    expect(() => parseStudentId('bad-id')).toThrow()
  })

  test('validates ISO dates, datetimes, and revisions', () => {
    expect(parseIsoDate('2026-12-30')).toBe('2026-12-30')
    expect(parseIsoDateTime('2026-12-30T05:30:00.000Z')).toBe('2026-12-30T05:30:00.000Z')
    expect(isoOffsetDateTimeSchema.parse('2026-12-30T08:30:00+03:00')).toBe(
      '2026-12-30T08:30:00+03:00',
    )
    expect(parseRevision('0')).toBe('0')
    expect(parseRevision('123456')).toBe('123456')

    for (const badDate of ['2026-02-30', '2026-13-01', '30-12-2026', '2026-12-30T00:00:00Z', '']) {
      expect(isoDateSchema.safeParse(badDate).success).toBe(false)
      expect(isIsoDate(badDate)).toBe(false)
    }
    expect(isIsoDate('2026-12-30')).toBe(true)
    expect(isIsoDate(20261230)).toBe(false)

    expect(isUuid(sampleUuid)).toBe(true)
    expect(isUuid('not-a-uuid')).toBe(false)
    expect(isUuid(null)).toBe(false)

    expect(isoDateTimeSchema.safeParse('2026-12-30').success).toBe(false)
    expect(isoDateTimeSchema.safeParse('2026-12-30T08:30:00+03:00').success).toBe(false)

    for (const badRevision of ['', '-1', '1.5', 'abc', ' 1']) {
      expect(revisionSchema.safeParse(badRevision).success).toBe(false)
    }
  })

  test('formats and validates attendance scope keys matching ledger format', () => {
    const studentId = parseStudentId(sampleUuid)
    const enrollmentId = parseEnrollmentId(secondUuid)
    const date = parseIsoDate('2026-12-30')

    const withEnrollment = formatAttendanceScopeKey({ studentId, enrollmentId, date })
    const withoutEnrollment = formatAttendanceScopeKey({ studentId, date })

    expect(withEnrollment).toBe(`${sampleUuid}:${secondUuid}:2026-12-30`)
    expect(withEnrollment).toBe(attendanceScopeKey({ studentId, enrollmentId, date }))
    expect(withoutEnrollment).toBe(`${sampleUuid}::2026-12-30`)
    expect(withoutEnrollment).toBe(attendanceScopeKey({ studentId, date }))

    expect(attendanceScopeKeySchema.parse(withEnrollment)).toBe(withEnrollment)
    expect(attendanceScopeKeySchema.parse(withoutEnrollment)).toBe(withoutEnrollment)

    for (const badKey of [
      '',
      `${sampleUuid}:2026-12-30`,
      `not-a-uuid:${secondUuid}:2026-12-30`,
      `${sampleUuid}:not-a-uuid:2026-12-30`,
      `${sampleUuid}:${secondUuid}:2026-02-30`,
      `${sampleUuid}:${secondUuid}:2026-12-30:extra`,
    ]) {
      expect(attendanceScopeKeySchema.safeParse(badKey).success).toBe(false)
    }
  })

  test('indexes and groups items by branded IDs', () => {
    const s1 = parseStudentId(sampleUuid)
    const s2 = parseStudentId(secondUuid)
    const rows = [
      { studentId: s1, score: 10 },
      { studentId: s2, score: 20 },
      { studentId: s1, score: 30 },
    ]

    const byStudent = indexById(rows, (row) => row.studentId)
    expect(byStudent.get(s1)?.score).toBe(30)
    expect(byStudent.get(s2)?.score).toBe(20)

    const grouped = groupById(rows, (row) => row.studentId)
    expect(grouped.get(s1)?.map((row) => row.score)).toEqual([10, 30])
    expect(grouped.get(s2)?.map((row) => row.score)).toEqual([20])
  })

  test('shared schemas output branded primitives without altering wire shapes', () => {
    const trash = studentTrashSchema.parse({
      students: [
        {
          studentId: sampleUuid,
          name: 'Ahmad',
          deletedAt: '2026-12-30T08:00:00+03:00',
          canPurge: true,
        },
      ],
    })
    const deletedStudentId: StudentId = trash.students[0].studentId
    expect(deletedStudentId).toBe(sampleUuid)

    const action = brandedStudentTrashActionSchema.parse({
      kind: 'delete',
      studentId: sampleUuid,
      name: 'Ahmad',
    })
    const actionStudentId: StudentId = action.studentId
    expect(actionStudentId).toBe(sampleUuid)

    const gradeOp = gradeOperationSchema.parse({
      kind: 'grade-edit',
      requestId: thirdUuid,
      id: secondUuid,
      grant: { id: sampleUuid, expiresAt: null },
      fields: { practical: { previous: 70, next: 85 } },
    })
    const enrollmentId: EnrollmentId = gradeOp.id
    expect(enrollmentId).toBe(secondUuid)

    const offlineAttendance = offlineAttendanceRecordSchema.parse({
      event: {
        id: thirdUuid,
        actor: 'teacher',
        clientTime: '2026-12-30T05:00:00.000Z',
        receivedAt: '',
        payload: {
          kind: 'attendance',
          studentId: sampleUuid,
          enrollmentId: secondUuid,
          date: '2026-12-30',
          status: 'present',
        },
      },
      expectedEventId: null,
    })
    const attendanceStudentId: StudentId = offlineAttendance.event.payload.studentId
    const attendanceEnrollmentId: EnrollmentId = offlineAttendance.event.payload.enrollmentId
    const attendanceDate: IsoDate = offlineAttendance.event.payload.date
    expect([attendanceStudentId, attendanceEnrollmentId, attendanceDate]).toEqual([
      sampleUuid,
      secondUuid,
      '2026-12-30',
    ])

    const memo = brandedMemorizationRecordSchema.parse({
      id: thirdUuid,
      studentId: sampleUuid,
      fromPage: 1,
      toPage: 3,
      memorizedOn: '2026-12-30',
      enrollmentId: secondUuid,
    })
    const memoDate: IsoDate = memo.memorizedOn
    expect(memoDate).toBe('2026-12-30')

    const membership = brandedGroupMembershipSchema.parse({
      courseId: thirdUuid,
      studentIds: [sampleUuid],
      groupId: secondUuid,
    })
    const courseId: CourseId = membership.courseId
    expect(courseId).toBe(thirdUuid)
  })
})

describe('shared/ids compile-time brand enforcement', () => {
  test('rejects cross-domain ID swaps and unvalidated strings at compile time', () => {
    const studentId: StudentId = parseStudentId(sampleUuid)
    const courseId: CourseId = parseCourseId(secondUuid)
    const enrollmentId: EnrollmentId = parseEnrollmentId(thirdUuid)
    const teacherId: TeacherId = parseTeacherId(sampleUuid)
    const userId: UserId = parseUserId('auth-user-1')
    const isoDate: IsoDate = parseIsoDate('2026-12-30')
    const revision: Revision = parseRevision('7')
    const plainString: string = sampleUuid
    const plainDate: string = '2026-12-30'

    const takeStudentId = (value: StudentId) => value
    const takeCourseId = (value: CourseId) => value
    const takeIsoDate = (value: IsoDate) => value
    const takeRevision = (value: Revision) => value
    const takeScopeKey = (value: AttendanceScopeKey) => value

    expect(takeStudentId(studentId)).toBe(sampleUuid)
    expect(takeCourseId(courseId)).toBe(secondUuid)
    expect(takeIsoDate(isoDate)).toBe('2026-12-30')
    expect(takeRevision(revision)).toBe('7')
    expect(takeScopeKey(formatAttendanceScopeKey({ studentId, enrollmentId, date: isoDate }))).toBe(
      `${sampleUuid}:${thirdUuid}:2026-12-30`,
    )

    // @ts-expect-error CourseId cannot be assigned to StudentId
    takeStudentId(courseId)

    // @ts-expect-error EnrollmentId cannot be assigned to StudentId
    takeStudentId(enrollmentId)

    // @ts-expect-error plain string cannot be assigned to StudentId
    takeStudentId(plainString)

    // @ts-expect-error plain string cannot be assigned to CourseId
    takeCourseId(plainString)

    // @ts-expect-error plain string cannot be assigned to IsoDate
    takeIsoDate(plainDate)

    // @ts-expect-error plain string cannot be assigned to Revision
    takeRevision(plainString)

    // @ts-expect-error formatAttendanceScopeKey rejects swapped enrollmentId/studentId
    formatAttendanceScopeKey({ studentId: enrollmentId, enrollmentId: studentId, date: isoDate })

    // @ts-expect-error formatAttendanceScopeKey rejects unvalidated date strings
    formatAttendanceScopeKey({ studentId, enrollmentId, date: plainDate })

    // @ts-expect-error formatAttendanceScopeKey rejects plain string studentId
    formatAttendanceScopeKey({ studentId: plainString, date: isoDate })

    // @ts-expect-error telegramGrantBinding rejects TeacherId where StudentId is required
    telegramGrantBinding(userId, '+963900000000', teacherId)

    // @ts-expect-error telegramTeacherGrantBinding rejects StudentId where TeacherId is required
    telegramTeacherGrantBinding(userId, '+963900000000', studentId)

    const studentIndex = indexById([{ studentId, name: 'Ahmad' }], (row) => row.studentId)
    expect(studentIndex.get(studentId)?.name).toBe('Ahmad')
    // @ts-expect-error ReadonlyMap<StudentId, ...> rejects CourseId lookups
    studentIndex.get(courseId)
  })
})
