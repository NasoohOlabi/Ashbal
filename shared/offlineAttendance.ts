import { z } from 'zod'
import {
  enrollmentIdSchema,
  eventIdSchema,
  isoDateSchema,
  isoDateTimeSchema,
  studentIdSchema,
  userIdSchema,
} from './ids'
import { eventSchema, statusSchema } from './ledger'

export const offlineAttendanceRecordSchema = z.object({
  event: eventSchema.extend({
    payload: z.object({
      kind: z.literal('attendance'),
      studentId: studentIdSchema,
      enrollmentId: enrollmentIdSchema,
      date: isoDateSchema,
      status: statusSchema.nullable(),
    }),
  }),
  editTime: isoDateTimeSchema.optional(),
  // Kept unbranded until `eventSchema.id` adopts `EventId`.
  expectedEventId: z.uuid().nullable(),
  expectedRevision: z.literal('unknown').optional(),
})
export const offlineAttendanceSyncSchema = z.object({
  accountId: userIdSchema,
  records: z.array(offlineAttendanceRecordSchema).min(1).max(500),
})
export const offlineAttendanceOutcomeSchema = z.object({
  id: z.uuid(),
  kind: z.enum(['saved', 'unchanged', 'conflict', 'forbidden', 'id_conflict']),
  current: z.object({ eventId: z.uuid(), status: statusSchema.nullable() }).nullable(),
})
export const brandedOfflineAttendanceOutcomeSchema = z.object({
  id: eventIdSchema,
  kind: z.enum(['saved', 'unchanged', 'conflict', 'forbidden', 'id_conflict']),
  current: z.object({ eventId: eventIdSchema, status: statusSchema.nullable() }).nullable(),
})
export const offlineAttendanceResponseSchema = z.object({
  outcomes: z.array(offlineAttendanceOutcomeSchema),
})
