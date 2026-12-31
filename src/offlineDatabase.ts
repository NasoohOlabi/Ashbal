import {
  openDatabase as openSanadDatabase,
  readSnapshot as readSanadSnapshot,
  runTransaction,
} from '@nasooholabi/sanad-core/indexeddb'
import { forgetQueueSource, legacyQueueOwner } from './offlineAccess'
import { migrateLegacyQueues, protectLegacyWriter, queueStores } from './offlineQueueOwner'

// Version 2 readers assume a login ID alone owns a queue. The version boundary
// prevents an old tab or an incompatible rollback from reopening those rows.
const database = {
  name: 'halaqa-offline-attendance',
  version: 3,
  stores: ['rosters', 'pending', 'snapshots', 'studentPending'],
  upgrade(_db: IDBDatabase, oldVersion: number, tx: IDBTransaction) {
    if (oldVersion > 0) migrateLegacyQueues(tx, oldVersion)
  },
} as const

export async function openDatabase(): Promise<IDBDatabase> {
  await prepareOfflineQueues()
  return openSanadDatabase(database)
}

async function prepareWriter(factory: IDBFactory) {
  const writer = legacyQueueOwner()
  if (factory.databases) {
    const files = await factory.databases()
    if (!files.some((file) => file.name === database.name && file.version === 2)) return
  }
  // Never create a v2 database or downgrade one that another tab just upgraded.
  const absent = new Error('No previous notebook')
  const previous = {
    name: database.name,
    factory,
    version: 2,
    stores: [],
    upgrade() {
      throw absent
    },
  }
  try {
    await runTransaction<void>(previous, queueStores, 'readwrite', (tx, done) => {
      protectLegacyWriter(tx, writer)
      done()
    })
  } catch (error) {
    if (error === absent || (error instanceof DOMException && error.name === 'VersionError')) return
    throw error
  }
}

// Never publish a replacement grant over a still-open v2 queue. Only the
// foreground thread can use localStorage to establish a pre-upgrade owner.
const preparations = new WeakMap<IDBFactory, Promise<void>>()
export function prepareOfflineQueues() {
  let factory: IDBFactory
  try {
    factory = globalThis.indexedDB
  } catch (error) {
    if (error instanceof DOMException && error.name === 'SecurityError') return Promise.resolve()
    return Promise.reject(error)
  }
  if (!factory) return Promise.resolve()
  const preparing = preparations.get(factory)
  if (preparing) return preparing
  let timer: ReturnType<typeof setTimeout>
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error('Offline storage is blocked by another tab.')), 3000)
  })
  const ready = Promise.race([
    prepareWriter(factory)
      .then(() => openSanadDatabase(database))
      .then((db) => {
        db.close()
        forgetQueueSource()
      }),
    timeout,
  ])
    .catch((error: unknown) => {
      preparations.delete(factory)
      // A browser that denies IDB entirely can still use the online workspace.
      // A new grant cannot be evidence of who wrote an older login-only queue.
      if (error instanceof DOMException && error.name === 'SecurityError') return
      throw error
    })
    .finally(() => clearTimeout(timer))
  preparations.set(factory, ready)
  return ready
}

export async function transaction<T>(
  store: 'rosters' | 'pending' | 'snapshots' | 'studentPending',
  mode: 'readonly' | 'readwrite',
  run: (object: IDBObjectStore, done: (value: T) => void) => void,
): Promise<T> {
  await prepareOfflineQueues()
  return runTransaction<T>(database, store, mode, (tx, done) => run(tx.objectStore(store), done))
}

export async function readSnapshot(key: string): Promise<unknown> {
  await prepareOfflineQueues()
  return readSanadSnapshot(database, 'snapshots', key)
}

export function readWorkerSnapshot(key: string): Promise<unknown> {
  return readSanadSnapshot(
    {
      ...database,
      upgrade() {
        throw new Error('The main thread must prepare offline storage.')
      },
    },
    'snapshots',
    key,
  )
}

// The IndexedDB layout predates the batched reader. Unpack only the container
// here so the worker can avoid copying the derived roster and attendance.
// The receiving thread validates every event, the header and the base UUID.
export function notebookDocument(raw: unknown) {
  if (!raw || typeof raw !== 'object' || !('notebook' in raw)) return null
  const { notebook } = raw
  if (!notebook || typeof notebook !== 'object' || !('events' in notebook)) return null
  const { events, ...header } = notebook
  return { header, items: events, revision: 'baseRevision' in raw ? raw.baseRevision : undefined }
}
