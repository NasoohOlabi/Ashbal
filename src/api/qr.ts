import { z } from 'zod'
import { stationLinkCodeSchema, stationSetupCodeSchema } from '../qrStationCredentials'

const payload = z.string().regex(/^ABQ1\.[A-Za-z0-9_-]{22}$/)
export const printedCard = z.strictObject({
  studentId: z.uuid(),
  revision: z.string().regex(/^[1-9]\d*$/),
})
export const card = printedCard.extend({ name: z.string(), qr: payload })
export const cardStatus = z.object({
  studentId: z.uuid(),
  displayName: z.string(),
  active: z.boolean(),
  cardPrinted: z.boolean(),
  hasQrToken: z.boolean(),
  inactiveTwinHasCard: z.boolean(),
  presentDays: z.int().nonnegative().optional(),
})
export const statusFilter = z.strictObject({
  courseId: z.uuid().nullish(),
  activeOnly: z.boolean().optional(),
  missingCardOnly: z.boolean().optional(),
  minPresentDays: z.int().nonnegative().optional(),
  language: z.enum(['en', 'ar']).optional(),
})
export const lookup = z.strictObject({ qrPayload: payload })

export const station = z.object({
  sessionId: z.uuid(),
  name: z.string(),
  enabled: z.boolean(),
  autoApprove: z.boolean(),
  ended: z.boolean(),
  paired: z.boolean(),
  expiresAt: z.string(),
})
const pairing = {
  pairingCode: stationSetupCodeSchema.optional(),
  pairingExpiresAt: z.iso.datetime({ offset: true }).optional(),
  magicCode: stationLinkCodeSchema.optional(),
}
export const stationResult = station.extend(pairing)
export const sessionQuery = z.strictObject({ courseId: z.uuid(), date: z.iso.date() })
export const sessionStatus = station
  .partial({ name: true, enabled: true, autoApprove: true, ended: true })
  .extend({
    ...sessionQuery.shape,
    ...pairing,
    courseName: z.string(),
    nextSequence: z.int().positive(),
  })
export const createSession = sessionQuery.extend({ mode: z.enum(['handheld', 'mounted']) })
export const stationAction = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('rename'), name: z.string().trim().min(1).max(60) }),
  z.strictObject({
    action: z.literal('set_enabled'),
    enabled: z.boolean(),
    date: z.iso.date().optional(),
  }),
  z.strictObject({ action: z.literal('set_auto_approve'), autoApprove: z.boolean() }),
  z.strictObject({ action: z.enum(['new_code', 'get_link', 'rotate_link']) }),
])
export const scan = z.strictObject({
  sequence: z.int().positive().lt(2147483647),
  qr: z.string().min(1).max(256),
  date: z.iso.date().optional(),
})
export const scanResult = z.object({
  outcome: z.enum([
    'saved',
    'submitted',
    'already_present',
    'already_marked',
    'unavailable',
    'ask_staff',
  ]),
  studentName: z.string().optional(),
  status: z.string().optional(),
})
export const page = z.strictObject({ before: z.string().regex(/^\d+$/) }).optional()
const entry = z.object({
  id: z.string().min(1),
  at: z.iso.datetime({ offset: true }),
  date: z.iso.date(),
  studentName: z.string().nullable(),
})
const nextBefore = z.string().nullable()
export const activity = z.object({
  entries: z.array(entry.extend({ kind: z.string(), autoApproved: z.literal(true).optional() })),
  nextBefore,
})
export const reviews = z.object({
  entries: z.array(entry),
  nextBefore,
  through: z.string().nullable(),
  pendingCount: z.int().nonnegative(),
})
export const decision = z.strictObject({
  decision: z.enum(['approve', 'reject']),
  target: z.discriminatedUnion('kind', [
    z.strictObject({ kind: z.literal('record'), id: z.string().min(1) }),
    z.strictObject({ kind: z.literal('all'), through: z.string().min(1) }),
  ]),
})
export const decisionResult = z.object({
  approved: z.int().nonnegative(),
  rejected: z.int().nonnegative(),
  skipped: z.int().nonnegative(),
})
