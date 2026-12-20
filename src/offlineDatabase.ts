// Both the UI and the notebook reader must open the same version and stores.
export function openDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open('halaqa-offline-attendance', 2)
    request.onupgradeneeded = () => {
      if (!request.result.objectStoreNames.contains('rosters'))
        request.result.createObjectStore('rosters')
      if (!request.result.objectStoreNames.contains('pending'))
        request.result.createObjectStore('pending')
      if (!request.result.objectStoreNames.contains('snapshots'))
        request.result.createObjectStore('snapshots')
      if (!request.result.objectStoreNames.contains('studentPending'))
        request.result.createObjectStore('studentPending')
    }
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
    request.onblocked = () => reject(new Error('Offline storage is blocked by another tab.'))
  })
}

export async function transaction<T>(
  store: 'rosters' | 'pending' | 'snapshots' | 'studentPending',
  mode: IDBTransactionMode,
  run: (object: IDBObjectStore, done: (value: T) => void) => void,
): Promise<T> {
  const db = await openDatabase()
  try {
    return await new Promise<T>((resolve, reject) => {
      const tx = db.transaction(store, mode)
      let result: T
      run(tx.objectStore(store), (value) => {
        result = value
      })
      tx.oncomplete = () => resolve(result)
      tx.onerror = () => reject(tx.error)
      tx.onabort = () => reject(tx.error ?? new Error('Offline storage transaction aborted.'))
    })
  } finally {
    db.close()
  }
}

export async function readSnapshot(key: string): Promise<unknown> {
  // Finish the read transaction before cloning the result. A new focused
  // page can then commit while the worker decodes a large older notebook.
  const request = await transaction<IDBRequest<unknown>>('snapshots', 'readonly', (store, done) =>
    done(store.get(key)),
  )
  return request.result
}

export const eventBatchSize = 2048
