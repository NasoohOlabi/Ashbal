import { z } from 'zod'
import {
  courseInputSchema,
  courseStatusSchema,
  enrollmentAssignmentSchema,
  enrollmentMaterialsSchema,
  enrollmentMembershipSchema,
  neonAdminStudentEnrollSchema,
  neonBatchSchema,
  rosterStudentInputSchema,
} from './neon'

export const memorizationRecordSchema = z
  .strictObject({
    id: z.uuid(),
    studentId: z.uuid(),
    surah: z.number().int().min(1).max(114).optional(),
    fromPage: z.number().int().min(1).max(604),
    toPage: z.number().int().min(1).max(604),
    memorizedOn: z.iso.date(),
    enrollmentId: z.uuid().nullable(),
  })
  .refine(({ fromPage, toPage }) => fromPage <= toPage)

const studentEnrollment = neonAdminStudentEnrollSchema.extend({ student: rosterStudentInputSchema })
export const teacherProfile = z.strictObject({
  id: z.uuid(),
  name: z.string().trim().min(1).max(100),
  phone: z.string().max(40).nullable(),
  email: z.string().max(320).nullable(),
  notes: z.string().max(2000).nullable(),
})
export const courseGroup = z.strictObject({
  id: z.uuid(),
  name: z.string().trim().min(1).max(100),
  teacherId: z.uuid().nullable(),
  courseId: z.uuid(),
})
export const groupMembership = z.strictObject({
  courseId: z.uuid(),
  studentIds: z.array(z.uuid()).min(1),
  groupId: z.uuid().nullable(),
})
export const profileName = z.strictObject({
  previousName: z.string(),
  name: z.string().trim().min(1).max(120),
})
export const correctionBatchSchema = neonBatchSchema.refine(({ events }) =>
  events.every((event) => event.payload.kind === 'reversal'),
)

function edit<const P extends string, T extends z.ZodType>(path: P, body: T) {
  return z.strictObject({ path: z.literal(path), body })
}

// Persist only explicitly supported domain operations. Never replay arbitrary URLs,
// access grants, account actions, credentials or uploaded images.
export const workspaceChangeSchema = z.discriminatedUnion('path', [
  edit('/api/admin/courses', courseInputSchema.strict()),
  edit('/api/admin/courses/status', courseStatusSchema),
  edit('/api/admin/enrollments/membership', enrollmentMembershipSchema),
  edit('/api/admin/enrollments/assignment', enrollmentAssignmentSchema),
  edit('/api/admin/enrollments/materials', enrollmentMaterialsSchema),
  edit(
    '/api/admin/students',
    rosterStudentInputSchema.safeExtend({ updateOnly: z.literal(true).optional() }),
  ),
  edit('/api/admin/students/enroll', studentEnrollment),
  edit(
    '/api/admin/students/attendance',
    studentEnrollment.extend({
      attendance: z.strictObject({
        id: z.uuid(),
        clientTime: z.iso.datetime(),
        date: z.iso.date(),
      }),
    }),
  ),
  edit('/api/admin/teachers/save', teacherProfile),
  edit('/api/groups/save', courseGroup),
  edit('/api/groups/enrollments', groupMembership),
  edit('/api/me/profile', profileName),
  edit('/api/events/correct', correctionBatchSchema),
  edit('/api/memorization/record', memorizationRecordSchema),
])
export type WorkspaceChange = z.infer<typeof workspaceChangeSchema>
