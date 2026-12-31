import {
  replaySyncBatches,
  type SyncOperation,
  type SyncOutcome,
} from '@nasooholabi/sanad-core/sync'
import { offlineStudentOutcomeSchema } from '../shared/offlineStudent'
import { NeonRequestError, request } from './neon'
import { metric } from './peers/metrics'
import { queueLease } from './offlineQueueOwner'
import {
  attendanceKey,
  listPendingAttendance,
  listPendingStudent,
  recordStudentOutcome,
  studentOperationId,
  recordAttendanceOutcomes,
  snapshotKey,
  syncResponseSchema,
  type AttendanceOutcome,
  type PendingAttendance,
  type StudentOutcome,
} from './offlineAttendanceStore'

// Match the record limit in ledger_writes.rs and the JSON body limit in api.rs.
const maxAttendanceRecords = 500
const maxAttendanceBodyBytes = 2 * 1024 * 1024

type AttendanceOperation = SyncOperation<PendingAttendance['event']>
type Receipt = SyncOutcome<AttendanceOutcome['current']>

function attendanceOperation(item: PendingAttendance): AttendanceOperation {
  const { event, editTime, expectedEventId, expectedRevision } = item
  const payload = { ...event }
  // Old IndexedDB records can store an absent clock as explicit undefined.
  if (payload.editTime === undefined) delete payload.editTime
  return {
    id: event.id,
    key: attendanceKey(item),
    payload,
    expectedId: expectedEventId,
    ...(expectedRevision && { expectedRevision }),
    ...(editTime && { editTime }),
  }
}

function wireRecord({ payload, expectedId, expectedRevision, editTime }: AttendanceOperation) {
  return { event: payload, expectedEventId: expectedId, expectedRevision, editTime }
}

function receipt({ id, kind, current }: AttendanceOutcome): Receipt {
  return {
    id,
    kind: kind === 'id_conflict' ? 'blocked' : kind,
    currentId: current?.eventId ?? null,
    current,
  }
}

function attendanceOutcome({ id, kind, current }: Receipt): AttendanceOutcome {
  return { id, kind: kind === 'blocked' ? 'id_conflict' : kind, current: current ?? null }
}

async function sendQueuedOperation(
  path: string,
  userId: string,
  body: unknown,
  isCurrent: () => boolean,
): Promise<unknown> {
  for (let attempt = 0; isCurrent(); attempt += 1) {
    try {
      return await request(path, userId, body, false)
    } catch (cause) {
      if (!isCurrent()) return undefined
      if (attempt === 2 || (cause instanceof NeonRequestError && cause.status < 500)) throw cause
      await new Promise((resolve) => setTimeout(resolve, 500 * 2 ** attempt))
    }
  }
  return undefined
}

export async function syncOfflineAttendance(
  userId: string,
  retryForbidden = false,
  cacheKey = snapshotKey(userId),
) {
  if (!navigator.locks)
    throw new Error('This browser cannot safely coordinate offline sync between tabs.')
  const lease = queueLease(userId)
  if (!lease) return []
  const isCurrent = () => lease.current() && snapshotKey(userId) === cacheKey
  return navigator.locks.request(`halaqa-offline-sync:${userId}`, async () => {
    if (!isCurrent()) return []
    const pending = (await listPendingAttendance(userId)).map((item) => ({
      operation: attendanceOperation(item),
      outcome: item.outcome && receipt(item.outcome),
    }))
    if (!pending.length) return []
    // Sanad counts its own id and chain key. Their ASCII overhead is fixed
    // (three UUIDs and an ISO day). Credit it once so even a single record
    // exactly at the HTTP limit fits. Larger batches stay conservatively bounded.
    const first = pending[0].operation
    const overhead = JSON.stringify(first).length - JSON.stringify(wireRecord(first)).length
    const delivered = await replaySyncBatches({
      pending,
      envelope: { accountId: userId },
      maxRecords: maxAttendanceRecords,
      maxBytes: maxAttendanceBodyBytes + overhead,
      retryForbidden,
      isCurrent,
      // Retry the same wire body only for transport failures, never a
      // malformed acknowledgement or a rejected local storage transaction.
      retryDelaysMs: [],
      send: async ({ records }) => {
        const result = await sendQueuedOperation(
          '/api/attendance/sync',
          userId,
          { accountId: userId, records: records.map(wireRecord) },
          isCurrent,
        )
        return { outcomes: syncResponseSchema.parse(result).outcomes.map(receipt) }
      },
      commit: async (_, outcomes) => {
        await recordAttendanceOutcomes(userId, outcomes.map(attendanceOutcome), cacheKey)
      },
      onBatchCommitted: ({ elapsedMs }) => {
        metric('cloudWrites')
        metric('cloudMs', elapsedMs)
      },
    })
    return delivered.map(attendanceOutcome)
  })
}

export async function syncOfflineStudent(
  userId: string,
  retryForbidden = false,
  cacheKey = snapshotKey(userId),
) {
  if (!navigator.locks)
    throw new Error('This browser cannot safely coordinate offline sync between tabs.')
  const lease = queueLease(userId)
  if (!lease) return []
  const isCurrent = () => lease.current() && snapshotKey(userId) === cacheKey
  return navigator.locks.request(`halaqa-offline-student-sync:${userId}`, async () => {
    if (!isCurrent()) return []
    const pending = await listPendingStudent(userId)
    const outcomes = []
    const blocked = new Set<string>()
    for (const item of pending) {
      if (!isCurrent()) break
      const operation = item.operation
      const key = operation.kind === 'note' ? operation.event.id : operation.studentId
      if (blocked.has(key)) continue
      if (item.outcome && !(retryForbidden && item.outcome.kind === 'forbidden')) {
        blocked.add(key)
        continue
      }
      const requestOutcome = async (): Promise<StudentOutcome | undefined> => {
        try {
          const result = await sendQueuedOperation(
            '/api/student/sync',
            userId,
            {
              accountId: userId,
              operation,
            },
            isCurrent,
          )
          if (!isCurrent()) return undefined
          return offlineStudentOutcomeSchema.parse(result)
        } catch (cause) {
          if (
            operation.kind !== 'profile-v1' ||
            !(cause instanceof NeonRequestError) ||
            !cause.studentNameIssue
          )
            throw cause
          return { id: operation.id, kind: 'duplicate', issue: cause.studentNameIssue }
        }
      }
      const outcome = await requestOutcome()
      if (!outcome || !isCurrent()) break
      if (outcome.id !== studentOperationId(operation))
        throw new Error('The student sync response did not match the queued record.')
      if (
        operation.kind === 'profile-v1' &&
        ((outcome.kind === 'saved' && !outcome.profile) ||
          (outcome.kind === 'conflict' && (!outcome.profile || !outcome.profileConflicts?.length)))
      )
        throw new Error('The profile sync response did not include the saved values.')
      await recordStudentOutcome(userId, outcome, cacheKey)
      if (!isCurrent()) break
      outcomes.push(outcome)
      if (outcome.kind !== 'saved') blocked.add(key)
    }
    return outcomes
  })
}
