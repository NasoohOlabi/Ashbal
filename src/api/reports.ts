import { z } from 'zod'
import { studentContactPhoneSchema } from '../../shared/neon'
import { schemas, summarySchema } from '../pointsRecordSchemas'
import { studentSchema } from '../memorizationModel'

const person = z.object({ id: z.uuid(), name: z.string() })
const qualifier = z.string().nullable().optional()
export const pointsOptions = z.object({
  students: z.array(person.extend({ nameQualifier: qualifier, teacherId: z.uuid().nullable() })),
  teachers: z.array(person),
  enrollments: z.array(
    z.object({ id: z.uuid(), studentId: z.uuid(), courseId: z.uuid(), courseName: z.string() }),
  ),
})
export const pointsQuery = z.strictObject({
  kind: z.enum(['pages', 'manual', 'cst', 'homework']),
  course: z.uuid(),
  scope: z.enum(['mine', 'active', 'self']).optional(),
  before: z
    .string()
    .regex(/^[1-9]\d{0,18}$/)
    .optional(),
})
export const pointsRecords = z.object({
  summary: summarySchema.extend({ suggestedPage: z.int().min(1).max(604).nullish() }).optional(),
  records: z.array(z.union([schemas.pages, schemas.manual, schemas.cst, schemas.homework])),
  nextBefore: z.string().nullable(),
})
const count = z.number().nonnegative()
export const coursePoints = z.object({
  students: z.array(
    z.object({
      studentId: z.uuid(),
      firstName: z.string(),
      lastName: z.string(),
      nameQualifier: qualifier,
      groupName: z.string().default(''),
      pages: count,
      manualPoints: count,
      assessments: count,
      homeworkPoints: count.default(0),
    }),
  ),
})
export const memorization = z.union([
  studentSchema,
  z.object({
    students: z.array(
      person.extend({
        firstName: z.string().nullable(),
        lastName: z.string().nullable(),
        nameQualifier: qualifier,
        pages: z.array(z.int().min(1).max(604)),
      }),
    ),
  }),
])

const rank = z.object({ rank: z.int().positive(), presentDays: z.int().positive() })
export const dawnAttendance = z.object({
  attendance: z.array(rank.extend({ displayName: z.string().optional() })),
})
export const dawnReport = z.object({ attendance: z.array(rank.extend({ name: z.string() })) })
const dates = z.array(z.iso.date())
const details = z.object({ name: z.string(), group: z.string().nullable() })
const period = z.object({
  dates,
  students: z.array(z.object({ name: z.string(), days: z.int().positive() })),
})
export const journey = z.union([
  z.object({
    dates,
    students: z.array(z.object({ id: z.uuid(), pattern: z.string().regex(/^[01]{1,5}$/) })),
  }),
  z.object({ student: details.nullable() }),
  z.strictObject({ students: z.array(details).nullable() }),
  period,
  z.object({ dates, patterns: z.record(z.string().regex(/^[01]{1,30}$/), z.int().positive()) }),
])
export const journeyQuery = z
  .union([
    z.strictObject({ studentId: z.uuid() }),
    z.strictObject({ missedDate: z.iso.date() }),
    z.strictObject({ milestones: z.literal('1') }),
    z.strictObject({ exportDays: z.int().min(1).max(30) }),
  ])
  .optional()

const course = z.strictObject({ courseId: z.uuid() })
const command = course.extend({ generation: z.int() })
export const whatsappRequest = z.discriminatedUnion('action', [
  course.extend({ action: z.enum(['status', 'directory']) }),
  command.extend({ action: z.enum(['disconnect', 'pair', 'sync']) }),
  command.extend({ action: z.literal('pair-code'), phone: z.string().regex(/^[1-9]\d{6,14}$/) }),
  command.extend({ action: z.literal('invite'), group: z.string() }),
  command.extend({
    action: z.literal('map'),
    group: z.string(),
    roster: z.union([z.uuid(), z.literal('all')]),
  }),
])
const directory = z.object({
  students: z.array(
    studentContactPhoneSchema.extend({
      studentId: z.uuid(),
      name: z.string(),
      nameQualifier: qualifier,
      groupName: z.string(),
      whatsapp: z.string().nullable(),
      enrolled: z.boolean(),
      enrollmentId: z.uuid().nullable(),
      groupId: z.uuid().nullable(),
    }),
  ),
  groups: z.array(person),
  account: z.email().nullable(),
})
const state = z.object({
  phase: z.enum(['off', 'pending', 'error', 'ready', 'expired', 'other']),
  generation: z.int().optional(),
  owner: z.boolean().optional(),
  fresh: z.boolean().optional(),
  updated: z.string().nullish(),
  mapping: z.record(z.string(), z.string()).optional(),
  qr: z.string().startsWith('data:image/png;base64,').nullish(),
  pairCode: z.string().nullish(),
  snapshot: z
    .object({
      groups: z.array(
        z.object({
          id: z.string(),
          name: z.string(),
          phones: z.array(z.string()),
          hidden: z.number(),
          code: z.string().optional(),
        }),
      ),
      unavailable: z.number().optional(),
    })
    .nullish(),
})
export const whatsappResponse = z.union([directory, state])
