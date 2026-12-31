import { z } from 'zod'

export const achievements = z.object({
  pages: z.array(z.int().min(1).max(604)),
  assessments: z.array(z.object({ date: z.iso.date(), sabr: z.string(), mark: z.string() })),
})
