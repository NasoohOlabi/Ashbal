import { z } from 'zod'
import { createRoleReplica } from '@nasooholabi/sanad-core/session'
import { neonAdminBoardSchema, neonStudentAttendanceSchema } from '../shared/neon'
import { localGrant } from './offlineAccess'

export const studentAttendanceReplica = {
  kind: 'student-attendance',
  role: 'student',
  path: '/api/student/attendance',
  schema: neonStudentAttendanceSchema,
  matches: (data: z.output<typeof neonStudentAttendanceSchema>, id: string) =>
    data.student.studentId === id,
} as const

export const adminBoardReplica = {
  kind: 'admin-board',
  role: 'administrator',
  path: '/api/admin',
  schema: neonAdminBoardSchema,
} as const

export type RoleReplica<T> = {
  kind: string
  role: 'administrator' | 'student' | 'staff'
  path: string
  schema: z.ZodType<T>
  matches?: (data: T, id: string) => boolean
}

export function replicaScope<T>(definition: RoleReplica<T>, userId: string) {
  const grant = localGrant(userId)
  return grant &&
    (grant.account.role === definition.role ||
      (definition.role === 'staff' && grant.account.role !== 'student'))
    ? grant
    : null
}

function sanadReplica<T>(definition: RoleReplica<T>) {
  return createRoleReplica({
    database: { name: 'ashbal-role-replicas', version: 1, stores: ['replicas'] },
    store: 'replicas',
    kind: definition.kind,
    role: definition.role === 'staff' ? (role) => role !== 'student' : definition.role,
    localGrant: (userId) => {
      const grant = localGrant(userId)
      if (!grant) return null
      return {
        userId: grant.userId,
        generation: grant.generation,
        account: grant.account,
        ...(grant.profileName !== undefined ? { profileName: grant.profileName } : {}),
        ...(grant.queuesUnverified !== undefined
          ? { queuesUnverified: grant.queuesUnverified }
          : {}),
      }
    },
    parse: (value) => definition.schema.parse(value),
    ...(definition.matches !== undefined ? { matches: definition.matches } : {}),
  })
}

export function parseRoleProjection<T>(definition: RoleReplica<T>, value: unknown, id: string): T {
  const projection = definition.schema.parse(value)
  if (definition.matches && !definition.matches(projection, id))
    throw new Error('The request failed. Please try again.')
  return projection
}

export async function readRoleReplica<T>(
  definition: RoleReplica<T>,
  userId: string,
  generation: string,
) {
  try {
    return await sanadReplica(definition).read(userId, generation)
  } catch (error) {
    if (error instanceof TypeError && error.message === 'Projection has a different owner')
      throw new Error('The request failed. Please try again.')
    throw error
  }
}

export async function writeRoleReplica<T>(
  definition: RoleReplica<T>,
  userId: string,
  generation: string,
  data: T,
) {
  const grant = replicaScope(definition, userId)
  if (grant?.generation !== generation) return false
  const projection = parseRoleProjection(definition, data, grant.account.id)
  return sanadReplica(definition).write(userId, generation, projection)
}
