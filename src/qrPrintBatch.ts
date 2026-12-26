import { z } from 'zod'

export const statusResponseSchema = z.object({
  students: z.array(
    z.object({
      studentId: z.uuid(),
      displayName: z.string(),
      active: z.boolean(),
      presentDays: z.number().int().nonnegative(),
      cardPrinted: z.boolean(),
      inactiveTwinHasCard: z.boolean(),
    }),
  ),
})

const batchSchema = z.object({
  created: z.number().int().positive().max(8640000000000000),
  cards: z
    .array(
      z.object({
        studentId: z.uuid(),
        revision: z.string().regex(/^\d+$/),
        copies: z.number().int().min(1).max(99),
      }),
    )
    .min(1),
})
export type PrintBatch = z.infer<typeof batchSchema>
const prefix = (userId: string) => `ashbal:qr-print:${encodeURIComponent(userId)}:`
export function pendingBatches(userId: string) {
  const batches: PrintBatch[] = []
  try {
    for (const key of Object.keys(localStorage)) {
      if (!key.startsWith(prefix(userId))) continue
      try {
        const batch = batchSchema.safeParse(JSON.parse(localStorage.getItem(key) ?? 'null'))
        if (batch.success && key === prefix(userId) + batch.data.created) batches.push(batch.data)
      } catch {
        // A damaged reminder should not hide the other PDFs.
      }
    }
  } catch {
    // The print flow also works in memory when storage is disabled.
  }
  return batches.sort((a, b) => b.created - a.created)
}

export function storeBatch(userId: string, batch: PrintBatch, remove = false) {
  const key = prefix(userId) + batch.created
  try {
    if (remove) localStorage.removeItem(key)
    else localStorage.setItem(key, JSON.stringify(batchSchema.parse(batch)))
    return true
  } catch {
    return false
  }
}
