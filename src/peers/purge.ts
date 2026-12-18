import type { IdentityScope } from './identity'

export const identityDatabase = 'ashbal-attendance-peer-identities'
export const identityStore = 'identities'

type WorkspaceScope = Extract<IdentityScope, { userId: string }>
type StationScope = Extract<IdentityScope, { role: 'station' }>

export function identityCacheKey(scope: IdentityScope) {
  return JSON.stringify(
    scope.role === 'station'
      ? [scope.role, scope.pairingId, scope.date]
      : [scope.role, scope.userId, scope.generation, scope.canWrite],
  )
}

// Serialize station revocation with authorization, including requests already in flight.
const pending = new Map<string, Promise<unknown>>()
export async function withIdentityScope<T>(key: string, action: () => Promise<T>): Promise<T> {
  const locks = globalThis.navigator?.locks
  if (locks) return locks.request(`ashbal-peer-identity:${key}`, action)

  const run = (pending.get(key) ?? Promise.resolve()).catch(() => undefined).then(action)
  pending.set(key, run)
  try {
    return await run
  } finally {
    if (pending.get(key) === run) pending.delete(key)
  }
}

function deleteRecords(database: string, store: string, key: () => IDBValidKey | IDBKeyRange) {
  return new Promise<boolean>((resolve) => {
    let finished = false
    let db: IDBDatabase | undefined
    let absent = false
    const timer = setTimeout(() => finish(false), 500)
    function finish(deleted: boolean) {
      if (finished) return
      finished = true
      clearTimeout(timer)
      db?.close()
      resolve(deleted)
    }
    try {
      const request = indexedDB.open(database)
      request.onblocked = () => finish(false)
      request.onerror = () => finish(absent)
      request.onupgradeneeded = () => {
        // A missing database has no records to delete.
        absent = true
        request.transaction?.abort()
      }
      request.onsuccess = () => {
        db = request.result
        if (finished) {
          db.close()
          return
        }
        try {
          if (!db.objectStoreNames.contains(store)) return finish(true)
          const tx = db.transaction(store, 'readwrite')
          tx.oncomplete = () => finish(true)
          tx.onabort = () => finish(false)
          tx.objectStore(store).delete(key())
        } catch {
          finish(false)
        }
      }
    } catch {
      finish(false)
    }
  })
}

export async function purgeWorkspacePeerStorage(scope: WorkspaceScope): Promise<boolean> {
  const [identity, journal] = await Promise.all([
    deleteRecords(identityDatabase, identityStore, () => identityCacheKey(scope)),
    deleteRecords('ashbal-attendance-peer-journal', 'journals', () => {
      const prefix = [scope.userId, scope.generation]
      return IDBKeyRange.bound(prefix, [...prefix, []])
    }),
  ])
  return identity && journal
}

export function purgeStationIdentity(scope: StationScope) {
  const key = identityCacheKey(scope)
  return withIdentityScope(key, () => deleteRecords(identityDatabase, identityStore, () => key))
}
