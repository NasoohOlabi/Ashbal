import {
  createReceiptTransport,
  replaySyncBatches,
  SyncAccessChanged,
  SyncRequestError,
} from '@nasooholabi/sanad-core/sync'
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
export const pointWrites = {
  memorization: z.strictObject({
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
  manual: z.strictObject({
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
  cst: z.strictObject({
    path: z.literal('/api/points/cst'),
    body: z.strictObject({
      ...entryId,
      date: z.iso.date(),
      sabr: z.string().min(1).max(1000),
      mark: z.string().max(1000),
      enrollmentId: z.uuid().optional(),
    }),
  }),
}
export const pointWriteSchema = z.discriminatedUnion('path', [
  pointWrites.memorization,
  pointWrites.manual,
  pointWrites.cst,
])
export type PointWrite = z.infer<typeof pointWriteSchema>
const queueSchema = z.array(z.strictObject({ request: pointWriteSchema, rejected: z.boolean() }))
const rejectedStatuses = [400, 404, 409, 422]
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

function sendPointWrite(userId: string, request: PointWrite, signal?: AbortSignal) {
  return accountFetch(request.path, userId, request.body, undefined, undefined, signal)
}

async function postPoints(userId: string, request: PointWrite) {
  const response = await sendPointWrite(userId, request)
  if (response.ok) receiptSchema.parse(await response.json())
  return response
}

function recordPointOutcome(userId: string, generation: string, id: string, remove: boolean) {
  // Re-read under the short storage lock so another tab's writes survive.
  return queueLock(userId, () => {
    if (generation !== localGrant(userId)?.generation) return false
    const current = readPointsQueue(userId)
    if (!current.some((entry) => entry.request.body.id === id)) return false
    const updated = remove
      ? current.filter((entry) => entry.request.body.id !== id)
      : current.map((entry) =>
          entry.request.body.id === id ? { ...entry, rejected: true } : entry,
        )
    writeQueue(userId, updated)
    return true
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
    if (
      response.ok ||
      rejectedStatuses.includes(response.status) ||
      (inForm && [401, 403].includes(response.status))
    )
      await recordPointOutcome(userId, generation, item.body.id, response.ok || inForm)
    return response
  })
}

export async function replayPointWrites(
  userId: string,
  retryRejected: boolean,
  signal: AbortSignal,
  onSaved: () => void,
): Promise<'uncertain' | 'access' | undefined> {
  const generation = localGrant(userId)?.generation
  if (!generation) return
  const isCurrent = () => generation === localGrant(userId)?.generation
  return navigator.locks.request(deliveryLock(userId), { signal }, async () => {
    if (signal.aborted || !isCurrent()) return
    const queue = readPointsQueue(userId)
    const send = createReceiptTransport<PointWrite>(
      async ({ id, payload }) => {
        // Cancellation stops the next POST. An already observed receipt must
        // still settle under the original grant, even if a screen unmounted.
        if (
          signal.aborted ||
          !readPointsQueue(userId).some((entry) => entry.request.body.id === id)
        )
          throw new SyncAccessChanged()
        try {
          return await sendPointWrite(userId, payload, signal)
        } catch {
          throw new SyncRequestError(0, 'uncertain')
        }
      },
      { rejectedStatuses, validateReceipt: (value) => receiptSchema.safeParse(value).success },
    )
    try {
      await replaySyncBatches({
        pending: queue.map(({ request, rejected }) => {
          const id = request.body.id
          return {
            operation: { id, key: id, payload: request },
            outcome: rejected ? { id, kind: 'blocked' as const } : null,
          }
        }),
        isCurrent,
        maxRecords: 1,
        retryDelaysMs: [],
        retryBlocked: retryRejected,
        send,
        commit: async (_, [outcome]) => {
          const saved = outcome.kind === 'saved'
          const changed = await recordPointOutcome(userId, generation, outcome.id, saved)
          if (changed && saved && !signal.aborted && isCurrent()) onSaved()
          return changed
        },
      })
    } catch (error) {
      if (error instanceof SyncAccessChanged) return
      if (error instanceof SyncRequestError) return error.reason
      throw error
    }
    return undefined
  })
}
