import { grantStorageKey, legacyQueueOwner, localGrant, offlineAccess } from './offlineAccess'

// Login IDs can be reassigned to another member of staff. A fresh grant for
// the same writer may recover unsent work after a new session.
export function staffQueueKey(userId: string, account: { id: string; role: string }) {
  return ['writer', userId, account.id, account.role]
}

function currentWriter(userId: string) {
  const grant = localGrant()
  if (grant) {
    if (grant.userId !== userId || grant.account.role === 'student' || !grant.account.canWrite)
      return null
    return { slot: staffQueueKey(userId, grant.account), generation: grant.generation }
  }
  try {
    // A malformed or expired modern grant must not fall through to an old lease.
    if (localStorage.getItem(grantStorageKey) !== null) return null
    const lease = offlineAccess()
    if (!lease || lease.userId !== userId || !lease.teacher) return null
    const { teacher, expires } = lease
    if (
      !teacher.canRead ||
      !teacher.canWrite ||
      (teacher.expiresAt !== null && Date.parse(teacher.expiresAt) <= Date.now())
    )
      return null
    return { slot: staffQueueKey(userId, teacher), expires, expiresAt: teacher.expiresAt }
  } catch {
    return null
  }
}

// Old snapshot keys contain only the login ID. A lock, backoff or IDB
// callback may outlive that login's permission to read and deliver edits.
export function queueLease(userId: string) {
  const writer = currentWriter(userId)
  if (!writer) return null
  const stamp = JSON.stringify(writer)
  return { slot: writer.slot, current: () => JSON.stringify(currentWriter(userId)) === stamp }
}

export const queueStores = ['pending', 'studentPending'] as const
const protectedQueues = ['v3-queues-checked']

// A switch can sign the old writer out while another tab blocks versionchange.
// Put only existing edits under their final key before losing that authority.
// Opening the v2 database requires no version change and can coexist with that tab.
export function protectLegacyWriter(
  tx: IDBTransaction,
  writer: ReturnType<typeof legacyQueueOwner>,
) {
  const pending = tx.objectStore('pending')
  const checked = pending.getKey(protectedQueues)
  checked.onsuccess = () => {
    if (checked.result !== undefined) return
    // Both stores were examined in this transaction, even if neither had a
    // row. No subsequent v2 append can inherit this writer after a reload.
    pending.add(true, protectedQueues)
    if (!writer) return
    const key = staffQueueKey(writer.userId, writer)
    for (const name of queueStores) {
      const store = tx.objectStore(name)
      const existing = store.getKey(key)
      const raw = store.get(writer.userId)
      raw.onsuccess = () => {
        if (existing.result !== undefined || raw.result === undefined) return
        store.add(raw.result, key)
        store.delete(writer.userId)
      }
    }
  }
}

export function migrateLegacyQueues(tx: IDBTransaction, oldVersion: number) {
  // All v2 writer rows have already moved. A login-only row left over or
  // created by a still-open tab cannot be claimed during versionchange.
  const writer = oldVersion === 1 ? legacyQueueOwner() : undefined
  tx.objectStore('pending').delete(protectedQueues)
  for (const name of queueStores) {
    const store = tx.objectStore(name)
    const request = store.openCursor()
    request.onsuccess = () => {
      const cursor = request.result
      if (!cursor) return
      if (typeof cursor.key === 'string') {
        const userId = cursor.key
        const destination =
          writer?.userId === userId ? staffQueueKey(userId, writer) : ['unassigned', userId]
        // add() intentionally aborts the whole upgrade on a collision. Never
        // overwrite another queue or partially move a login's two stores.
        store.add(cursor.value, destination)
        cursor.delete()
      }
      cursor.continue()
    }
  }
}
