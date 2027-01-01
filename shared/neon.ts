import { z } from 'zod'
import {
  courseIdSchema,
  enrollmentIdSchema,
  isoDateTimeSchema,
  studentIdSchema,
  teacherIdSchema,
} from './ids'
import { invitationProfileSchema } from './invitations'
import { eventSchema, statusSchema } from './ledger'

const optionalContactText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .nullable()
    .transform((value) => value || null)
    .optional()
export const studentContactPhoneSchema = z.object({
  personalPhone: optionalContactText(40),
  fatherPhone: optionalContactText(40),
  motherPhone: optionalContactText(40),
  otherPhone: optionalContactText(40),
  otherPhoneLabel: optionalContactText(60),
  unspecifiedPhone: optionalContactText(40),
})
export const studentContactPhoneFields = studentContactPhoneSchema.keyof().options
export const studentContactPhoneMask = {
  personalPhone: true,
  fatherPhone: true,
  motherPhone: true,
  otherPhone: true,
  otherPhoneLabel: true,
  unspecifiedPhone: true,
} as const

export const neonTeacherSchema = z.object({
  role: z.enum(['teacher', 'administrator']).default('teacher'),
  invitationProfile: invitationProfileSchema.optional(),
  id: z.uuid(),
  name: z.string().trim().min(1).max(100),
  canRead: z.boolean(),
  canWrite: z.boolean(),
  expiresAt: z.iso.datetime().nullable(),
})
export const neonStudentSchema = z.object({
  kind: z.literal('student'),
  studentId: z.uuid(),
  teacherId: z.uuid().nullable().optional(),
  name: z.string().trim().min(1).max(200),
  group: z.string().trim().max(100),
  groupName: z.string().optional(),
  active: z.boolean(),
  deleted: z.boolean().optional(),
  firstName: z.string().trim().min(1).max(200).optional(),
  lastName: z.string().trim().max(200).optional(),
  fatherName: z.string().nullable().optional(),
  nameQualifier: z.string().nullable().optional(),
  whatsapp: z.string().trim().max(40).nullable().optional(),
  location: z.string().nullable().optional(),
  birthYear: z.number().int().nullable().optional(),
  ...studentContactPhoneSchema.shape,
})
const teacherStudentFieldsSchema = z.strictObject({
  firstName: z.string().trim().min(1).max(200),
  lastName: z.string().trim().max(200),
  group: z.string().trim().max(100),
  whatsapp: z.string().trim().max(40).nullable(),
  location: z.string().trim().max(200).nullable(),
  birthYear: z.number().int().min(1900).max(new Date().getFullYear()).nullable(),
})
const legacyStudentProfileVersionSchema = z.strictObject({
  firstName: z.string().trim(),
  lastName: z.string().trim(),
  group: z.string().trim(),
  whatsapp: z.string().trim().nullable(),
  location: z.string().nullable(),
  birthYear: z.number().int().nullable(),
})
export const studentProfileVersionSchema = legacyStudentProfileVersionSchema.extend(
  studentContactPhoneSchema.shape,
)
const validStudentName = ({ firstName, lastName }: { firstName: string; lastName: string }) =>
  [firstName, lastName].filter(Boolean).join(' ').length <= 200
export const legacyTeacherStudentUpdateSchema = teacherStudentFieldsSchema
  .extend({
    studentId: studentIdSchema,
    expected: legacyStudentProfileVersionSchema,
  })
  .refine(validStudentName)
export const teacherStudentUpdateSchema = teacherStudentFieldsSchema
  .extend({
    ...studentContactPhoneSchema.shape,
    studentId: studentIdSchema,
    expected: studentProfileVersionSchema,
    allowDuplicate: z.boolean().optional(),
  })
  .refine(validStudentName)
  .refine((value) =>
    studentContactPhoneFields.every(
      (field) => (value[field] === undefined) === (value.expected[field] === undefined),
    ),
  )
export type NeonRosterStudent = z.infer<typeof neonStudentSchema>
export const courseInputSchema = z.object({
  id: z.uuid(),
  name: z.string().trim().min(1).max(200),
  requiresEnrollment: z.boolean().optional(),
  pointsEnabled: z.boolean().optional(),
  visibleToParents: z.boolean().optional(),
})
const percentage = z.number().min(0).max(100)
export const courseSettingsSchema = z.strictObject({
  id: courseIdSchema,
  attendanceMinimum: percentage,
  practicalMinimum: percentage,
  theoryMinimum: percentage,
})
export const courseSchema = courseInputSchema.extend({
  revision: z.string().regex(/^\d+$/).optional(),
  requiresEnrollment: z.boolean().default(true),
  pointsEnabled: z.boolean().default(true),
  open: z.boolean().default(true),
  globalDefault: z.boolean().optional(),
  attendanceMinimum: percentage.default(70),
  practicalMinimum: percentage.default(80),
  theoryMinimum: percentage.default(80),
})
export const courseStatusSchema = z.strictObject({ id: z.uuid(), open: z.boolean() })
export const courseDefaultSchema = z.strictObject({ courseId: courseIdSchema.nullable() })
export const gradeDecisionSchema = z.strictObject({
  requestId: z.uuid(),
  result: z.enum(['pass', 'fail', 'calculated']),
  note: z.string().trim().min(1).max(2000),
  actor: z.string().min(1),
  at: isoDateTimeSchema,
})
export const gradeDecisionInputSchema = gradeDecisionSchema
  .pick({ requestId: true, result: true, note: true })
  .extend({ id: enrollmentIdSchema })
export const enrollmentSchema = z.object({
  groupId: z.uuid().nullable().optional(),
  groupName: z.string().nullable().optional(),
  revision: z.string().regex(/^\d+$/).optional(),
  id: z.uuid(),
  courseId: z.uuid(),
  studentId: z.uuid(),
  teacherId: z.uuid().nullable().default(null),
  teacherName: z.string().nullable().default(null),
  level: z.string().trim().max(200),
  practical: z.number().min(0).max(100).nullable(),
  theory: z.number().min(0).max(100).nullable(),
  active: z.boolean().default(true),
  provisional: z.boolean().optional(),
  handbookReceived: z.boolean().default(false),
  folderReceivedOn: z.iso.date().nullable().default(null),
  quranJuzReceivedOn: z.iso.date().nullable().default(null),
  notes: z.string().default(''),
  gradeDecisions: z.array(gradeDecisionSchema).default([]),
})
export const enrollmentMaterialsSchema = z.strictObject({
  id: z.uuid(),
  studentId: z.uuid().optional(),
  item: z.enum(['folder', 'quranJuz']),
  received: z.boolean(),
})
export const enrollmentHandbookSchema = z.strictObject({
  id: enrollmentIdSchema,
  handbookReceived: z.boolean(),
})
export const enrollmentMembershipSchema = z.strictObject({
  teacherId: z.uuid().nullable().optional(),
  id: z.uuid(),
  courseId: z.uuid(),
  studentId: z.uuid(),
  // Legacy clients can still send this field.
  level: enrollmentSchema.shape.level.optional(),
  active: z.boolean(),
})
export const enrollmentAssignmentSchema = z
  .discriminatedUnion('kind', [
    enrollmentMembershipSchema
      .pick({ courseId: true, id: true, teacherId: true, level: true, active: true })
      .partial({ active: true })
      .extend({ kind: z.literal('edit') }),
    enrollmentMembershipSchema
      .pick({ courseId: true, teacherId: true, level: true })
      .extend({ kind: z.literal('group'), ids: z.array(z.uuid()).min(1) }),
  ])
  .refine(
    (value) =>
      value.level !== undefined ||
      value.teacherId !== undefined ||
      (value.kind === 'edit' && value.active !== undefined),
  )
export type EnrollmentAssignment = z.infer<typeof enrollmentAssignmentSchema>
export const enrollmentGradesSchema = z.strictObject({
  id: enrollmentIdSchema,
  notes: z.string().optional(),
  practical: z.number().min(0).max(100).nullable(),
  theory: z.number().min(0).max(100).nullable(),
})
export const courseBoardSchema = z.object({
  courses: z.array(courseSchema),
  enrollments: z.array(enrollmentSchema),
})
export type Course = z.infer<typeof courseSchema>
export type Enrollment = z.infer<typeof enrollmentSchema>
export const neonSnapshotSchema = z.object({
  teacher: neonTeacherSchema,
  students: z.array(neonStudentSchema),
  events: z.array(eventSchema),
  courses: z.array(courseSchema).default([]),
  enrollments: z.array(enrollmentSchema).default([]),
})
export const neonBatchSchema = z.object({
  returnMinimal: z.boolean().optional(),
  events: z.array(eventSchema).min(1).max(500),
})
export const neonErrorSchema = z.object({ error: z.string() })
export type NeonTeacher = z.infer<typeof neonTeacherSchema>
export type NeonSnapshot = z.infer<typeof neonSnapshotSchema>

const authUserId = z.string().min(1).max(256)
const accountRole = z.enum(['administrator', 'teacher', 'student'])
const expiry = z.iso.datetime().nullable()
export const neonStudentAccountSchema = z.object({
  guardian: z.literal(true).optional(),
  role: z.literal('student'),
  invitationProfile: invitationProfileSchema.optional(),
  id: z.uuid(),
  name: z.string(),
  canRead: z.literal(true),
  canWrite: z.literal(false),
  expiresAt: expiry,
})
export const neonAccountSchema = z.union([neonTeacherSchema, neonStudentAccountSchema])
export type NeonAccount = z.infer<typeof neonAccountSchema>
export const neonStudentAttendanceSchema = z.object({
  student: z.object({
    studentId: z.uuid(),
    name: z.string(),
    group: z.string(),
    groupName: z.string().optional(),
  }),
  courses: z
    .array(
      courseSchema
        .pick({
          id: true,
          name: true,
          open: true,
          globalDefault: true,
        })
        .extend({
          groupName: z.string().optional(),
          pointsEnabled: z.boolean().optional(),
          enrolled: z.boolean().optional(),
        }),
    )
    .optional(),
  attendance: z.array(
    z.object({
      date: z.iso.date(),
      status: statusSchema,
      course: z.string().nullable().optional(),
      courseId: z.uuid().nullable().optional(),
      enrollmentId: z.uuid().optional(),
    }),
  ),
})
export const neonAdminGrantSchema = z.discriminatedUnion('role', [
  z.strictObject({
    role: z.literal('administrator'),
    authUserId,
    name: z.string().trim().min(1).max(100),
  }),
  z.strictObject({
    role: z.literal('teacher'),
    authUserId,
    name: z.string().trim().min(1).max(100),
    expiresAt: expiry,
  }),
  z.strictObject({
    role: z.literal('student'),
    authUserId,
    studentId: studentIdSchema,
    expiresAt: expiry,
  }),
])
export const neonAdminRosterGrantSchema = z.strictObject({
  authUserId,
  role: accountRole,
  active: z.literal(true).optional(),
  expiresAt: expiry.optional(),
})
export const neonAdminDisableSchema = z.strictObject({ authUserId })
export const neonAdminGeneratedPasswordResetSchema = z.strictObject({ authUserId })
export const neonAdminGeneratedPasswordResetResponseSchema = z.object({
  loginIdentifier: z.string().min(1),
  loginMethod: z.enum(['username', 'email', 'phone']),
  temporaryPassword: z.string().min(8),
})
export const neonAdminPasswordResetSchema = z
  .strictObject({
    authUserId,
    password: z.string().min(8).max(128),
    passwordConfirmation: z.string(),
  })
  .refine((value) => value.password === value.passwordConfirmation)
const studentFields = {
  studentId: z.uuid(),
  teacherId: z.uuid().nullable(),
  group: z.string().trim().max(100),
  active: z.boolean(),
  allowDuplicate: z.boolean().optional(),
  whatsapp: z.string().trim().max(40).nullable().optional(),
  location: z.string().trim().max(200).nullable().optional(),
  birthYear: z.number().int().min(1900).max(new Date().getFullYear()).nullable().optional(),
}
export const studentNameErrorSchema = z.enum([
  'student_last_name_required',
  'student_father_name_required',
  'student_birth_year_required',
  'student_name_duplicate',
])
export type StudentNameError = z.infer<typeof studentNameErrorSchema>
export const studentDuplicateCandidateSchema = z.object({
  studentId: z.uuid(),
  name: z.string(),
  group: z.string().nullable(),
  teacher: z.string().nullable(),
  active: z.boolean(),
  fatherName: z.string().nullable(),
  birthYear: z.number().int().nullable(),
  enrollments: z.array(z.object({ courseId: z.uuid(), name: z.string(), active: z.boolean() })),
  recentAttendance: z.array(z.object({ date: z.iso.date(), status: statusSchema })),
})
export type StudentDuplicateCandidate = z.infer<typeof studentDuplicateCandidateSchema>
export const studentNameIssueSchema = z.object({
  error: studentNameErrorSchema,
  duplicateCandidates: z.array(studentDuplicateCandidateSchema).optional(),
})
export type StudentNameIssue = z.infer<typeof studentNameIssueSchema>
export const studentNameSuggestionsPath = '/api/student/name-suggestions'
export const studentNameSuggestionsRequest = z
  .strictObject({
    studentId: z.uuid().optional(),
    firstName: z.string().trim().min(1).max(200),
    lastName: z.string().trim().max(200),
    fatherName: z.string().trim().max(200).nullable().optional(),
  })
  .refine(validStudentName)
export const studentNameSuggestionsResponse = z.object({
  suggestions: z.array(
    studentDuplicateCandidateSchema.pick({ studentId: true, name: true, group: true }),
  ),
})
const fullNameField = { name: z.string().trim().min(1).max(200) }
const splitNameFields = {
  firstName: z.string().trim().min(1).max(200),
  lastName: z.string().trim().max(200),
  fatherName: z.string().trim().max(200).nullable().optional(),
}
export const legacyNeonAdminStudentSchema = z.union([
  z.strictObject({ ...studentFields, ...fullNameField }),
  z.strictObject({ ...studentFields, ...splitNameFields }).refine(validStudentName),
])
export const rosterStudentInputSchema = z
  .strictObject({ ...studentFields, ...studentContactPhoneSchema.shape, ...splitNameFields })
  .refine(validStudentName)
export const neonAdminStudentSchema = z.union([
  z.strictObject({ ...studentFields, ...studentContactPhoneSchema.shape, ...fullNameField }),
  rosterStudentInputSchema,
])
export const legacyNeonAdminStudentEnrollSchema = z.strictObject({
  student: legacyNeonAdminStudentSchema,
  enrollment: enrollmentMembershipSchema.omit({ studentId: true, active: true }),
})
export const neonAdminStudentEnrollSchema = legacyNeonAdminStudentEnrollSchema.extend({
  student: neonAdminStudentSchema,
})
export const neonAdminBoardSchema = z.object({
  accounts: z.array(
    z.object({
      authUserId,
      name: z.string(),
      profileName: z.string().optional(),
      verifiedPhone: z.string().nullable().optional(),
      invited: z.boolean().optional(),
      role: accountRole.nullable(),
      active: z.boolean(),
      expiresAt: expiry,
      teacherId: teacherIdSchema.nullable(),
      studentId: studentIdSchema.nullable(),
      rosterProvisioned: z.boolean().optional(),
      accessActive: z.boolean().optional(),
    }),
  ),
  teachers: z.array(
    z.object({ teacherId: teacherIdSchema, name: z.string(), active: z.boolean() }),
  ),
  teacherDirectory: z
    .array(
      z.object({
        teacherId: teacherIdSchema,
        revision: z.string().regex(/^\d+$/).optional(),
        authUserId: authUserId.nullish(),
        role: accountRole.nullish(),
        rosterProvisioned: z.boolean().optional(),
        name: z.string(),
        phone: z.string().nullable().default(null),
        email: z.string().nullable().default(null),
        notes: z.string().nullable().default(null),
        groups: z.array(z.string()),
        approvedAccess: z.boolean(),
        rosterOnly: z.boolean().default(false),
      }),
    )
    .default([]),
  students: z.array(
    z.object({
      studentId: z.uuid(),
      authUserId: authUserId.nullish(),
      role: accountRole.nullish(),
      rosterProvisioned: z.boolean().optional(),
      name: z.string(),
      firstName: z.string(),
      revision: z.string().regex(/^\d+$/).optional(),
      lastName: z.string(),
      fatherName: z.string().nullable().optional(),
      nameQualifier: z.string().nullable().optional(),
      group: z.string(),
      groupName: z.string().optional(),
      active: z.boolean(),
      teacherId: z.uuid().nullable(),
      whatsapp: z.string().nullable().default(null),
      location: z.string().nullable().default(null),
      birthYear: z.number().int().nullable().default(null),
      ...studentContactPhoneSchema.shape,
    }),
  ),
})

export function accountProfileLabel(
  account: z.infer<typeof neonAdminBoardSchema>['accounts'][number],
) {
  return (account.profileName ?? account.name).trim() || account.verifiedPhone || ''
}
