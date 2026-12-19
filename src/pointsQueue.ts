import { z } from 'zod'
import { accountFetch } from './accountRequest'
import { readPointsCache, writePointsCache } from './pointsCache'

import verseCounts from '../shared/verseCounts.json'
export const verseRangeSchema = z
  .strictObject({
    surah: z.int().min(1).max(114),
    from: z.int().positive(),
    to: z.int().positive(),
  })
  .refine(({ surah, from, to }) => from <= to && to <= verseCounts[surah - 1])
const entryId = { id: z.uuid(), studentId: z.uuid() }
export const positivePoints = z.number().int().min(1).max(2147483647)
const pageNumber = z.number().int().min(1).max(604)
export const pointWriteSchema = z.discriminatedUnion('path', [
  z.strictObject({
    path: z.literal('/api/memorization/record'),
    body: z
      .strictObject({
        ...entryId,
        teacherId: z.uuid().optional(),
        verses: verseRangeSchema.optional(),
        surah: z.number().int().min(1).max(114).optional(),
        fromPage: pageNumber,
        toPage: pageNumber,
        memorizedOn: z.iso.date(),
        enrollmentId: z.uuid().nullable(),
      })
      .refine(({ fromPage, toPage }) => fromPage <= toPage),
  }),
  z.strictObject({
    path: z.literal('/api/points/manual'),
    body: z.strictObject({
      ...entryId,
      teacherId: z.uuid(),
      date: z.iso.date(),
      points: positivePoints,
      reason: z.string().min(1).max(1000),
      enrollmentId: z.uuid().optional(),
    }),
  }),
  z.strictObject({
    path: z.literal('/api/points/cst'),
    body: z.strictObject({
      ...entryId,
      date: z.iso.date(),
      sabr: z.string().min(1).max(1000),
      mark: z.string().max(1000),
      enrollmentId: z.uuid().optional(),
    }),
  }),
])
export type PointWrite = z.infer<typeof pointWriteSchema>
const queueSchema = z.array(z.strictObject({ request: pointWriteSchema, rejected: z.boolean() }))
const receiptSchema = z.object({ ok: z.literal(true) })
const cacheKey = 'pending'
export const pointsQueueChange = 'ashbal-points-queue-change'

export function readPointsQueue(userId: string) {
  return queueSchema.parse(readPointsCache(userId, cacheKey) ?? [])
}

function writeQueue(userId: string, queue: z.infer<typeof queueSchema>) {
  if (!writePointsCache(userId, cacheKey, queue)) throw new Error('Points queue storage failed')
  window.dispatchEvent(new Event(pointsQueueChange))
}

function queueLock<T>(userId: string, action: () => T) {
  return navigator.locks.request(`ashbal-points-queue:${userId}`, action)
}

export function enqueuePointWrite(userId: string, request: PointWrite) {
  const parsed = pointWriteSchema.parse(request)
  return queueLock(userId, () => {
    const queue = readPointsQueue(userId)
    writeQueue(userId, [...queue, { request: parsed, rejected: false }])
  })
}

export async function replayPointWrites(
  userId: string,
  retryRejected: boolean,
  signal: AbortSignal,
  onSaved: () => void,
): Promise<'uncertain' | 'access' | undefined> {
  return navigator.locks.request(`ashbal-points-delivery:${userId}`, { signal }, async () => {
    const queue = readPointsQueue(userId)
    for (const { request, rejected } of queue) {
      if (signal.aborted) return
      if (rejected && !retryRejected) continue
      const id = request.body.id
      if (!readPointsQueue(userId).some((entry) => entry.request.body.id === id)) return
      let response: Response
      try {
        response = await accountFetch(
          request.path,
          userId,
          request.body,
          undefined,
          undefined,
          signal,
        )
        if (response.ok) receiptSchema.parse(await response.json())
      } catch {
        return 'uncertain'
      }
      if ([401, 403].includes(response.status)) return 'access'
      if (!response.ok && ![400, 404, 409, 422].includes(response.status)) return 'uncertain'
      // Re-read under the short storage lock so an offline save in another tab survives.
      await queueLock(userId, () => {
        const current = readPointsQueue(userId)
        if (!current.some((entry) => entry.request.body.id === id)) return
        const updated = response.ok
          ? current.filter((entry) => entry.request.body.id !== id)
          : current.map((entry) =>
              entry.request.body.id === id ? { ...entry, rejected: true } : entry,
            )
        writeQueue(userId, updated)
      })
      if (response.ok) onSaved()
    }
  })
}
