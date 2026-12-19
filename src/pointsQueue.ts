import { z } from 'zod'
import { accountFetch } from './accountRequest'
import { localGrant } from './offlineAccess'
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
  const generation = localGrant(userId)?.generation
  return queueLock(userId, () => {
    if (generation !== localGrant(userId)?.generation) throw new Error('Changed account')
    const queue = readPointsQueue(userId)
    if (queue.some((entry) => entry.request.body.id === parsed.body.id)) return
    writeQueue(userId, [...queue, { request: parsed, rejected: false }])
  })
}

const deliveryLock = (userId: string) => `ashbal-points-delivery:${userId}`

async function postPoints(userId: string, request: PointWrite, signal?: AbortSignal) {
  const response = await accountFetch(
    request.path,
    userId,
    request.body,
    undefined,
    undefined,
    signal,
  )
  if (response.ok) receiptSchema.parse(await response.json())
  return response
}

async function settlePointWrite(userId: string, id: string, response: Response, inForm = false) {
  const denied = [401, 403].includes(response.status)
  if (denied && !inForm) return 'access'
  if (!response.ok && !denied && ![400, 404, 409, 422].includes(response.status)) return 'uncertain'
  // Re-read under the short storage lock so another tab's writes survive.
  await queueLock(userId, () => {
    const current = readPointsQueue(userId)
    if (!current.some((entry) => entry.request.body.id === id)) return
    const updated =
      response.ok || inForm
        ? current.filter((entry) => entry.request.body.id !== id)
        : current.map((entry) =>
            entry.request.body.id === id ? { ...entry, rejected: true } : entry,
          )
    writeQueue(userId, updated)
  })
}

// Persist before sending so even closing a stalled tab preserves the operation.
// Briefly keep the form open for immediate validation errors. The delivery
// lock lets a late receipt settle before another tab can replay the entry.
export async function sendOrQueuePointWrite(
  userId: string,
  item: PointWrite,
  onQueued: () => void,
) {
  const post = () => postPoints(userId, item)
  const generation = localGrant(userId)?.generation
  if (!navigator.locks || !generation) return post()
  return navigator.locks.request(deliveryLock(userId), { ifAvailable: true }, async (lock) => {
    if (generation !== localGrant(userId)?.generation) throw new Error('Changed account')
    try {
      await enqueuePointWrite(userId, item)
    } catch (error) {
      if (!lock || generation !== localGrant(userId)?.generation) throw error
      // Storage is unavailable. The form still holds a session retry record.
      return post()
    }
    if (!lock) {
      onQueued()
      return
    }
    let inForm = true
    const savedOnDevice = () => {
      if (!inForm || generation !== localGrant(userId)?.generation) return
      inForm = false
      onQueued()
    }
    const timer = setTimeout(savedOnDevice, 350)
    let response: Response
    try {
      response = await post()
    } catch (error) {
      // Fetch can report a lost connection before the browser goes offline.
      // The queue already owns this write, even if the server saw the POST.
      if (!(error instanceof TypeError)) throw error
      savedOnDevice()
      return
    } finally {
      clearTimeout(timer)
    }
    if (generation === localGrant(userId)?.generation)
      await settlePointWrite(userId, item.body.id, response, inForm)
    return response
  })
}

export async function replayPointWrites(
  userId: string,
  retryRejected: boolean,
  signal: AbortSignal,
  onSaved: () => void,
): Promise<'uncertain' | 'access' | undefined> {
  return navigator.locks.request(deliveryLock(userId), { signal }, async () => {
    const queue = readPointsQueue(userId)
    for (const { request, rejected } of queue) {
      if (signal.aborted) return
      if (rejected && !retryRejected) continue
      const id = request.body.id
      if (!readPointsQueue(userId).some((entry) => entry.request.body.id === id)) return
      let response: Response
      try {
        response = await postPoints(userId, request, signal)
      } catch {
        return 'uncertain'
      }
      const result = await settlePointWrite(userId, id, response)
      if (result) return result
      if (response.ok) onSaved()
    }
  })
}
