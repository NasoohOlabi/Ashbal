import { z } from 'zod'
import { isoDateSchema, isoDateTimeSchema, studentIdSchema, userIdSchema } from './ids'
import { eventSchema } from './ledger'
import {
  studentNameIssueSchema,
  studentContactPhoneFields,
  studentContactPhoneMask,
  studentProfileVersionSchema,
} from './neon'

const whatsapp = z
  .string()
  .trim()
  .max(40)
  .nullable()
  .transform((value) => value || null)
export const editableProfileSchema = studentProfileVersionSchema
  .omit({ group: true })
  .extend({ whatsapp })
export const profileFieldSchema = editableProfileSchema.keyof()
export const profileFields = profileFieldSchema.options
export type ProfileField = z.infer<typeof profileFieldSchema>
export type EditableProfile = z.infer<typeof editableProfileSchema>

// A switch to a saved number depends on that number still being current.
// Include it in the existing compare-and-set even when only the primary changed.
export function changedProfileFields(input: EditableProfile, expected: EditableProfile) {
  const changed = profileFields.filter(
    (field) => (input[field] ?? null) !== (expected[field] ?? null),
  )
  if (changed.includes('whatsapp') && input.whatsapp) {
    const source = studentContactPhoneFields.find(
      (field) => field !== 'otherPhoneLabel' && input[field] === input.whatsapp,
    )
    if (source && !changed.includes(source)) changed.push(source)
  }
  return changed
}
const profilePatchSchema = editableProfileSchema
  .extend({
    firstName: z.string().trim().min(1).max(200),
    lastName: z.string().trim().max(200),
    whatsapp,
    location: z
      .string()
      .trim()
      .max(200)
      .nullable()
      .transform((value) => value || null),
    birthYear: z.number().int().min(1900).max(new Date().getFullYear()).nullable(),
  })
  .partial()
const profileOperation = z.strictObject({
  kind: z.literal('profile-v1'),
  editTime: isoDateTimeSchema.optional(),
  id: z.uuid(),
  studentId: studentIdSchema,
  clientTime: isoDateTimeSchema,
  expected: editableProfileSchema.partial(),
  changes: profilePatchSchema,
  allowDuplicate: z.boolean().optional(),
})
type EditableProfilePatch = { [K in keyof EditableProfile]?: EditableProfile[K] | undefined }
const hasMatchingProfileFields = ({
  expected,
  changes,
}: {
  expected: EditableProfilePatch
  changes: EditableProfilePatch
}) =>
  profileFields.some((field) => changes[field] !== undefined) &&
  profileFields.every((field) => (changes[field] === undefined) === (expected[field] === undefined))
export const offlineProfileOperationSchema = profileOperation.refine(hasMatchingProfileFields)
export const legacyOfflineProfileOperationSchema = profileOperation
  .extend({
    expected: profileOperation.shape.expected.omit(studentContactPhoneMask),
    changes: profilePatchSchema.omit(studentContactPhoneMask),
  })
  .refine(hasMatchingProfileFields)
export type OfflineProfileOperation = z.infer<typeof offlineProfileOperationSchema>

export function profileConflicts(current: EditableProfile, operation: OfflineProfileOperation) {
  return profileFields.filter(
    (field) =>
      operation.changes[field] !== undefined &&
      (current[field] ?? null) !== operation.expected[field] &&
      (current[field] ?? null) !== operation.changes[field],
  )
}

export const offlineStudentOperationSchema = z.discriminatedUnion('kind', [
  z
    .object({
      kind: z.literal('note'),
      event: eventSchema.extend({
        payload: z.object({
          kind: z.literal('note'),
          studentId: studentIdSchema,
          date: isoDateSchema,
          tags: z.array(z.string().trim().min(1).max(60)).min(1).max(20),
          text: z.string().trim().min(1).max(10000),
        }),
      }),
    })
    .strict(),
  offlineProfileOperationSchema,
  z
    .object({
      kind: z.literal('contact'),
      id: z.uuid(),
      studentId: z.uuid(),
      clientTime: z.iso.datetime(),
      expectedWhatsapp: whatsapp,
      whatsapp,
    })
    .strict(),
])
export const offlineStudentSyncSchema = z
  .object({
    accountId: userIdSchema,
    operation: offlineStudentOperationSchema,
  })
  .strict()
const studentSyncOutcomeSchema = z.object({
  id: z.uuid(),
  kind: z.enum(['saved', 'conflict', 'forbidden', 'id_conflict']),
  currentWhatsapp: whatsapp,
  profile: editableProfileSchema.optional(),
  profileConflicts: z.array(profileFieldSchema).optional(),
})
export const offlineStudentOutcomeSchema = z.union([
  studentSyncOutcomeSchema,
  z.object({ id: z.uuid(), kind: z.literal('duplicate'), issue: studentNameIssueSchema }),
])
