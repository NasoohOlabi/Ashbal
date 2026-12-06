import { z } from 'zod'

export const studentTrashPath = '/api/admin/students/trash'

const studentId = z.uuid()
const name = z.string().min(1)
const deletedAt = z.iso.datetime({ offset: true })

const deletedStudentSchema = z.object({ studentId, name, deletedAt, canPurge: z.boolean() })
export const studentTrashSchema = z.object({ students: z.array(deletedStudentSchema) })
export type DeletedStudent = z.infer<typeof deletedStudentSchema>

export const studentTrashActionSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('delete'), studentId, name }),
  z.strictObject({ kind: z.literal('restore'), studentId, deletedAt }),
  z.strictObject({ kind: z.literal('purge'), studentId, deletedAt, name }),
])
export type StudentTrashAction = z.infer<typeof studentTrashActionSchema>
export const studentTrashResultSchema = z.object({ ok: z.literal(true) })
