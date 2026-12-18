import { offlineStudentOutcomeSchema } from '../shared/offlineStudent'
import { NeonRequestError, request } from './neon'
import { metric } from './peers/metrics'
import {
  attendanceKey,
  listPendingAttendance,
  listPendingStudent,
  recordStudentOutcome,
  studentOperationId,
  recordAttendanceOutcome,
  snapshotKey,
  syncResponseSchema,
  type AttendanceOutcome,
  type PendingAttendance,
} from './offlineAttendanceStore'

// Match the record limit in ledger_writes.rs and the JSON body limit in api.rs.
const maxAttendanceRecords = 500
const maxAttendanceBodyBytes = 2 * 1024 * 1024

type AttendanceChain = { items: PendingAttendance[]; next: number }

async function sendQueuedOperation(
  path: string,
  userId: string,
  body: unknown,
  isCurrent = () => true,
): Promise<unknown> {
  for (let attempt = 0; isCurrent(); attempt += 1) {
    try {
      return await request(path, userId, body, false)
    } catch (cause) {
      if (!isCurrent()) return
      if (attempt === 2 || (cause instanceof NeonRequestError && cause.status < 500)) throw cause
      await new Promise((resolve) => setTimeout(resolve, 500 * 2 ** attempt))
    }
  }
}

export async function syncOfflineAttendance(
  userId: string,
  retryForbidden = false,
  cacheKey = snapshotKey(userId),
) {
  if (!navigator.locks)
    throw new Error('This browser cannot safely coordinate offline sync between tabs.')
  return navigator.locks.request(`halaqa-offline-sync:${userId}`, async () => {
    const pending = await listPendingAttendance(userId)
    const ready = new Map<string, AttendanceChain>()
    for (const item of pending) {
      const key = attendanceKey(item)
      const chain = ready.get(key)
      if (chain) chain.items.push(item)
      else ready.set(key, { items: [item], next: 0 })
    }

    const isCurrent = () => snapshotKey(userId) === cacheKey
    const outcomes: AttendanceOutcome[] = []
    const accepted = new Map<string, string | null>()
    const encoder = new TextEncoder()
    const envelopeBytes = encoder.encode(JSON.stringify({ accountId: userId, records: [] })).length

    while (ready.size && isCurrent()) {
      const records: Omit<PendingAttendance, 'outcome'>[] = []
      const batch: { key: string; chain: AttendanceChain }[] = []
      let bytes = envelopeBytes
      for (const [key, chain] of ready) {
        const item = chain.items[chain.next]
        if (item.outcome && !(retryForbidden && item.outcome.kind === 'forbidden')) {
          ready.delete(key)
          continue
        }
        const { event, expectedRevision, editTime } = item
        const expectedEventId =
          item.expectedEventId && accepted.has(item.expectedEventId)
            ? (accepted.get(item.expectedEventId) ?? null)
            : item.expectedEventId
        const record = { event, expectedEventId, expectedRevision, editTime }
        // The empty envelope already includes the brackets around the records array.
        const addition = encoder.encode(JSON.stringify(record)).length + (records.length ? 1 : 0)
        if (bytes + addition > maxAttendanceBodyBytes) {
          if (!records.length)
            throw new Error('A queued attendance record exceeds the sync size limit.')
          break
        }
        bytes += addition
        records.push(record)
        batch.push({ key, chain })
        ready.delete(key)
        if (records.length === maxAttendanceRecords) break
      }
      if (!records.length) break
      const started = performance.now()
      const result = await sendQueuedOperation(
        '/api/attendance/sync',
        userId,
        { accountId: userId, records },
        isCurrent,
      )
      if (!isCurrent()) break
      const response = syncResponseSchema.parse(result)
      if (
        response.outcomes.length !== records.length ||
        response.outcomes.some(({ id }, index) => id !== records[index].event.id) ||
        new Set(response.outcomes.map(({ id }) => id)).size !== records.length
      )
        throw new Error('The attendance sync response did not match the queued records.')

      if (response.outcomes.some(({ kind }) => kind === 'saved' || kind === 'unchanged')) {
        metric('cloudWrites')
        metric('cloudMs', performance.now() - started)
      }

      for (const [index, outcome] of response.outcomes.entries()) {
        if (!isCurrent()) return outcomes
        await recordAttendanceOutcome(userId, outcome, cacheKey)
        outcomes.push(outcome)
        if (outcome.kind === 'unchanged') accepted.set(outcome.id, outcome.current?.eventId ?? null)
        if (outcome.kind === 'saved' || outcome.kind === 'unchanged') {
          const { key, chain } = batch[index]
          chain.next += 1
          if (chain.next < chain.items.length) ready.set(key, chain)
        }
      }
    }
    return outcomes
  })
}

export async function syncOfflineStudent(
  userId: string,
  retryForbidden = false,
  cacheKey = snapshotKey(userId),
) {
  if (!navigator.locks)
    throw new Error('This browser cannot safely coordinate offline sync between tabs.')
  return navigator.locks.request(`halaqa-offline-student-sync:${userId}`, async () => {
    const pending = await listPendingStudent(userId)
    const outcomes = []
    const blocked = new Set<string>()
    for (const item of pending) {
      if (snapshotKey(userId) !== cacheKey) break
      const operation = item.operation
      const key = operation.kind === 'note' ? operation.event.id : operation.studentId
      if (blocked.has(key)) continue
      if (item.outcome && !(retryForbidden && item.outcome.kind === 'forbidden')) {
        blocked.add(key)
        continue
      }
      const result = await sendQueuedOperation('/api/student/sync', userId, {
        accountId: userId,
        operation,
      })
      const outcome = offlineStudentOutcomeSchema.parse(result)
      if (outcome.id !== studentOperationId(operation))
        throw new Error('The student sync response did not match the queued record.')
      if (
        operation.kind === 'profile-v1' &&
        ((outcome.kind === 'saved' && !outcome.profile) ||
          (outcome.kind === 'conflict' && (!outcome.profile || !outcome.profileConflicts?.length)))
      )
        throw new Error('The profile sync response did not include the saved values.')
      await recordStudentOutcome(userId, outcome, cacheKey)
      outcomes.push(outcome)
      if (outcome.kind !== 'saved') blocked.add(key)
    }
    return outcomes
  })
}
