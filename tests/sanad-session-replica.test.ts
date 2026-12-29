import { IDBFactory } from 'fake-indexeddb'
import { expect, test } from 'vitest-runner'
import { authorizeLocalGrant, clearOfflineAccess, localGrant } from '../src/offlineAccess'
import { readRoleReplica, studentAttendanceReplica, writeRoleReplica } from '../src/roleReplica'

const studentId = '439a3c8c-50d4-48cf-9b47-9ecd2b6189aa'
const value = {
  student: { studentId, name: 'Student', group: '2' },
  attendance: [{ date: '2026-11-18', status: 'present' as const }],
}

test('reads old replica keys and isolates records after grant replacement', async () => {
  const previousStorage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')
  const previousIdb = Object.getOwnPropertyDescriptor(globalThis, 'indexedDB')
  const values = new Map<string, string>()
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => values.set(key, value),
      removeItem: (key: string) => values.delete(key),
      key: (index: number) => [...values.keys()][index] ?? null,
      get length() {
        return values.size
      },
    },
  })
  Object.defineProperty(globalThis, 'indexedDB', { configurable: true, value: new IDBFactory() })
  try {
    const userId = 'student-user'
    const account = {
      role: 'student',
      id: studentId,
      name: 'Student',
      canRead: true,
      canWrite: false,
      expiresAt: null,
    } as const
    authorizeLocalGrant(userId, account)
    const generation = localGrant(userId)!.generation
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const open = indexedDB.open('ashbal-role-replicas', 1)
      open.onupgradeneeded = () => open.result.createObjectStore('replicas')
      open.onerror = () => reject(open.error)
      open.onsuccess = () => resolve(open.result)
    })
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction('replicas', 'readwrite')
      tx.objectStore('replicas').put({ ...value, events: [{ note: 'private' }] }, [
        userId,
        'student-attendance',
        generation,
      ])
      tx.oncomplete = () => resolve()
      tx.onerror = () => reject(tx.error)
    })
    db.close()
    expect(await readRoleReplica(studentAttendanceReplica, userId, generation)).toEqual(value)
    await clearOfflineAccess()
    authorizeLocalGrant(userId, account)
    const replacement = localGrant(userId)!.generation
    expect(replacement).not.toBe(generation)
    expect(await readRoleReplica(studentAttendanceReplica, userId, generation)).toBeNull()
    await writeRoleReplica(studentAttendanceReplica, userId, generation, value)
    expect(await readRoleReplica(studentAttendanceReplica, userId, replacement)).toBeNull()
    await writeRoleReplica(studentAttendanceReplica, userId, replacement, value)
    expect(await readRoleReplica(studentAttendanceReplica, userId, replacement)).toEqual(value)
    await clearOfflineAccess()
  } finally {
    if (previousStorage) Object.defineProperty(globalThis, 'localStorage', previousStorage)
    else Reflect.deleteProperty(globalThis, 'localStorage')
    if (previousIdb) Object.defineProperty(globalThis, 'indexedDB', previousIdb)
    else Reflect.deleteProperty(globalThis, 'indexedDB')
  }
})
