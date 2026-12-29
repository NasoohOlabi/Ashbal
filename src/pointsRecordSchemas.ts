import { z } from 'zod'
import { verseRangeSchema } from './pointsQueue'

const base = {
  id: z.string(),
  studentId: z.string(),
  studentName: z.string(),
  firstName: z.string().nullable().optional(),
  lastName: z.string().nullable().optional(),
  nameQualifier: z.string().nullable().optional(),
  date: z.iso.date(),
  teacherName: z.string().nullable(),
}
export const schemas = {
  pages: z.union([
    z.object({ ...base, pageNumber: z.number() }),
    z.object({ ...base, verses: verseRangeSchema }),
  ]),
  manual: z.object({ ...base, points: z.number(), reason: z.string() }),
  cst: z.object({ ...base, sabr: z.string(), mark: z.string().nullable() }),
  homework: z.object({
    ...base,
    points: z.number(),
    label: z.object({ ar: z.string(), en: z.string() }),
  }),
}
export const summarySchema = z.object({
  pages: z.number(),
  assessments: z.number(),
  manual: z.number(),
  homework: z.number().optional(),
})
export type PointsSummary = z.infer<typeof summarySchema>
