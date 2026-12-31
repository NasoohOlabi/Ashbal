import { afterEach, expect, test, vi } from 'vitest-runner'
import { authorizeLocalGrant, clearOfflineAccess, grantStorageKey } from '../src/offlineAccess'
import { readPointsCache, writePointsCache } from '../src/pointsCache'

afterEach(() => vi.unstubAllGlobals())

test('Points snapshots and unsent entries are private to a current writable staff grant', async () => {
  const values = new Map<string, string>()
  vi.stubGlobal('window', new EventTarget())
  vi.stubGlobal('localStorage', {
    get length() {
      return values.size
    },
    key: (index: number) => [...values.keys()][index] ?? null,
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
    removeItem: (key: string) => values.delete(key),
  })
  const account = {
    id: crypto.randomUUID(),
    name: 'Synthetic Teacher',
    role: 'teacher',
    canRead: true,
    canWrite: true,
    expiresAt: null,
  } as const
  const path = '/api/points/records?kind=manual'
  expect(writePointsCache('one', path, [])).toBe(false)
  authorizeLocalGrant('one', account)
  expect(writePointsCache('one', path, [1])).toBe(true)
  expect(writePointsCache('one', 'pending', [2])).toBe(true)
  expect(readPointsCache('two', path)).toBeNull()
  expect(readPointsCache('one', path + '&scope=mine')).toBeNull()
  authorizeLocalGrant('one', account)
  expect(readPointsCache('one', path)).toEqual([1])
  expect(readPointsCache('one', 'pending')).toEqual([2])
  authorizeLocalGrant('one', { ...account, canWrite: false })
  expect([...values.keys()]).toEqual([grantStorageKey])
  expect(writePointsCache('one', 'pending', [3])).toBe(false)
  authorizeLocalGrant('two', { ...account, role: 'student', canWrite: false })
  expect(writePointsCache('two', path, [4])).toBe(false)
  await clearOfflineAccess()
  expect(values.size).toBe(0)
})
