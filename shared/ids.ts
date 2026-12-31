import { z } from 'zod'

const uuidSchema = z.uuid()

export const studentIdSchema = z.uuid().brand<'StudentId'>()
export type StudentId = z.infer<typeof studentIdSchema>

export const courseIdSchema = z.uuid().brand<'CourseId'>()
export type CourseId = z.infer<typeof courseIdSchema>

export const enrollmentIdSchema = z.uuid().brand<'EnrollmentId'>()
export type EnrollmentId = z.infer<typeof enrollmentIdSchema>

export const groupIdSchema = z.uuid().brand<'GroupId'>()
export type GroupId = z.infer<typeof groupIdSchema>

export const eventIdSchema = z.uuid().brand<'EventId'>()
export type EventId = z.infer<typeof eventIdSchema>

export const teacherIdSchema = z.uuid().brand<'TeacherId'>()
export type TeacherId = z.infer<typeof teacherIdSchema>

export const userIdSchema = z.string().min(1).brand<'UserId'>()
export type UserId = z.infer<typeof userIdSchema>

export const isoDateSchema = z.iso.date().brand<'IsoDate'>()
export type IsoDate = z.infer<typeof isoDateSchema>

export const isoDateTimeSchema = z.iso.datetime().brand<'IsoDateTime'>()
export type IsoDateTime = z.infer<typeof isoDateTimeSchema>

export const isoOffsetDateTimeSchema = z.iso.datetime({ offset: true }).brand<'IsoDateTime'>()

export const revisionSchema = z.string().regex(/^\d+$/).brand<'Revision'>()
export type Revision = z.infer<typeof revisionSchema>

export function isUuid(value: unknown): value is string {
  return uuidSchema.safeParse(value).success
}

export function isIsoDate(value: unknown): value is IsoDate {
  return isoDateSchema.safeParse(value).success
}

export function parseStudentId(value: unknown): StudentId {
  return studentIdSchema.parse(value)
}

export function parseCourseId(value: unknown): CourseId {
  return courseIdSchema.parse(value)
}

export function parseEnrollmentId(value: unknown): EnrollmentId {
  return enrollmentIdSchema.parse(value)
}

export function parseGroupId(value: unknown): GroupId {
  return groupIdSchema.parse(value)
}

export function parseEventId(value: unknown): EventId {
  return eventIdSchema.parse(value)
}

export function parseTeacherId(value: unknown): TeacherId {
  return teacherIdSchema.parse(value)
}

export function parseUserId(value: unknown): UserId {
  return userIdSchema.parse(value)
}

export function parseIsoDate(value: unknown): IsoDate {
  return isoDateSchema.parse(value)
}

export function parseIsoDateTime(value: unknown): IsoDateTime {
  return isoDateTimeSchema.parse(value)
}

export function parseRevision(value: unknown): Revision {
  return revisionSchema.parse(value)
}

export const attendanceScopeKeySchema = z
  .string()
  .refine((value) => {
    const parts = value.split(':')
    if (parts.length !== 3) return false
    const [studentId, enrollmentId, date] = parts
    return isUuid(studentId) && (enrollmentId === '' || isUuid(enrollmentId)) && isIsoDate(date)
  }, 'Invalid attendance scope key')
  .brand<'AttendanceScopeKey'>()
export type AttendanceScopeKey = z.infer<typeof attendanceScopeKeySchema>

export type AttendanceScope = {
  studentId: StudentId
  enrollmentId?: EnrollmentId
  date: IsoDate
}

export function formatAttendanceScopeKey({
  studentId,
  enrollmentId,
  date,
}: AttendanceScope): AttendanceScopeKey {
  return attendanceScopeKeySchema.parse(`${studentId}:${enrollmentId ?? ''}:${date}`)
}

export type IdMap<K extends string, V> = ReadonlyMap<K, V>
export type IdRecord<K extends string, V> = Partial<Record<K, V>>

export function indexById<K extends string, T>(
  items: readonly T[],
  keyOf: (item: T) => K,
): ReadonlyMap<K, T> {
  return new Map(items.map((item) => [keyOf(item), item]))
}

export function groupById<K extends string, T>(
  items: readonly T[],
  keyOf: (item: T) => K,
): ReadonlyMap<K, readonly T[]> {
  const grouped = new Map<K, T[]>()
  for (const item of items) {
    const key = keyOf(item)
    const list = grouped.get(key)
    if (list) list.push(item)
    else grouped.set(key, [item])
  }
  return grouped
}
