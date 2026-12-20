import { z } from 'zod'
import { accountFetch } from './accountRequest'

export const rosterGroupCatalogSchema = z.object({
  courses: z.array(z.object({ id: z.uuid(), name: z.string() })).default([]),
  groups: z.array(
    z.object({
      id: z.uuid(),
      name: z.string(),
      revision: z.string().regex(/^\d+$/).optional(),
      teacherId: z.uuid().nullable(),
      teacherName: z.string().nullable(),
      studentIds: z.array(z.uuid()),
      courseId: z.uuid(),
      courseName: z.string(),
    }),
  ),
})

export type RosterGroup = z.infer<typeof rosterGroupCatalogSchema>['groups'][number]

export async function saveEnrollmentGroups(
  userId: string,
  courseId: string,
  studentIds: string[],
  groupId: string | null,
) {
  const response = await accountFetch('/api/groups/enrollments', userId, {
    courseId,
    studentIds,
    groupId,
  })
  if (!response.ok) throw new Error('Could not save course groups')
}

export async function readRosterGroupCatalog(userId: string, courseId?: string) {
  const query = courseId ? `?${new URLSearchParams({ courseId })}` : ''
  const response = await accountFetch(`/api/groups${query}`, userId)
  if (!response.ok) throw new Error('Groups request failed')
  return rosterGroupCatalogSchema.parse(await response.json())
}
