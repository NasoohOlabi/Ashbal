import { z } from 'zod'
import { isoOffsetDateTimeSchema, studentIdSchema } from './ids'

export const studentTrashPath = '/api/admin/students/trash'

const studentId = studentIdSchema
const name = z.string().min(1)
const deletedAt = isoOffsetDateTimeSchema

const deletedStudentSchema = z.object({ studentId, name, deletedAt, canPurge: z.boolean() })
export const studentTrashSchema = z.object({ students: z.array(deletedStudentSchema) })
export type DeletedStudent = z.infer<typeof deletedStudentSchema>

// Keep the `delete` variant's studentId unbranded until `.tsx` callers
// migrate `neonAdminBoardSchema.students[].studentId` to `StudentId`.
export const studentTrashActionSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('delete'), studentId: z.uuid(), name }),
  z.strictObject({ kind: z.literal('restore'), studentId, deletedAt }),
  z.strictObject({ kind: z.literal('purge'), studentId, deletedAt, name }),
])
export type StudentTrashAction = z.infer<typeof studentTrashActionSchema>

export const brandedStudentTrashActionSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('delete'), studentId, name }),
  z.strictObject({ kind: z.literal('restore'), studentId, deletedAt }),
  z.strictObject({ kind: z.literal('purge'), studentId, deletedAt, name }),
])
export type BrandedStudentTrashAction = z.infer<typeof brandedStudentTrashActionSchema>
export const studentTrashResultSchema = z.object({ ok: z.literal(true) })
