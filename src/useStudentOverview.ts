import { z } from 'zod'
import { schemas, summarySchema } from './pointsRecordSchemas'
import { useHomework } from './homework/api'

const overviewSchema = z.object({
  records: z.array(schemas.pages),
  nextBefore: z.string().nullable(),
  summary: summarySchema.extend({
    suggestedPage: z.number().int().min(1).max(604).nullable().optional(),
  }),
})

export function useStudentOverview(userId: string, course: string, active: boolean) {
  const params = new URLSearchParams({ kind: 'pages', scope: 'self' })
  if (course) params.set('course', course)
  return useHomework(`/api/points/records?${params}`, userId, overviewSchema, active)
}
