import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest-runner'
import {
  authorizeLocalGrant,
  clearOfflineAccess,
  grantStorageKey,
  peerGrantKey,
  rememberPeerGrant,
} from '../src/offlineAccess'
import { identityCacheKey, purgeStationIdentity, withIdentityScope } from '../src/peers/purge'

const teacher = {
  userId: 'test-teacher',
  generation: 'fdb19978-d546-47bf-9071-8c43c815b112',
  role: 'teacher',
  canWrite: true,
} as const
const account = {
  id: 'c6653d9d-3019-42d2-8cf9-884f77beeeac',
  name: 'Test Teacher',
  role: teacher.role,
  canRead: true,
  canWrite: teacher.canWrite,
  expiresAt: null,
}
const station = { role: 'station', pairingId: 'station-one', date: '2026-12-15' } as const
const marker = `${peerGrantKey}:${teacher.generation}`
const identityDb = 'ashbal-attendance-peer-identities'
const journalDb = 'ashbal-attendance-peer-journal'

function storage() {
  const items = new Map<string, string>([
    [grantStorageKey, JSON.stringify({ ...teacher, account })],
    ['unrelated-setting', 'preserve'],
  ])
  vi.stubGlobal('localStorage', {
    get length() {
      return items.size
    },
    key: (index: number) => [...items.keys()][index] ?? null,
    getItem: (key: string) => items.get(key) ?? null,
    setItem: (key: string, value: string) => items.set(key, value),
    removeItem: (key: string) => items.delete(key),
  })
  vi.stubGlobal('window', new EventTarget())
  return items
}

function databases() {
  const otherTeacher = { ...teacher, generation: '55a6a729-3c72-4f4a-9c46-9d6d012db8a8' }
  const secondStation = { ...station, date: '2026-12-16' }
  const oldJournal = [teacher.userId, teacher.generation, 'issuer', 'author']
  const otherJournal = [otherTeacher.userId, otherTeacher.generation, 'issuer', 'author']
  const identities = new Set([teacher, otherTeacher, station, secondStation].map(identityCacheKey))
  const journals = new Set([oldJournal, otherJournal])
  const files = new Map([
    [identityDb, 'identities'],
    [journalDb, 'journals'],
    ['ashbal-qr-station', 'station'],
  ])
  const blocked = new Set<string>()
  const open = vi.fn((name: string) => {
    const request = {
      onblocked: () => {},
      onsuccess: () => {},
      onerror: () => {},
      onupgradeneeded: () => {},
      transaction: { abort: () => request.onerror() },
      result: {
        objectStoreNames: { contains: (store: string) => files.get(name) === store },
        transaction(store: string) {
          const tx = {
            oncomplete: () => {},
            objectStore: () => ({
              delete: (key: string | { lower: string[]; upper: (string | [])[] }) => {
                if (store === 'identities' && typeof key === 'string') identities.delete(key)
                if (store === 'journals' && typeof key !== 'string') {
                  for (const row of journals) {
                    if (key.lower.every((part, i) => row[i] === part)) journals.delete(row)
                  }
                }
                queueMicrotask(() => tx.oncomplete())
              },
            }),
          }
          return tx
        },
        close() {},
      },
    }
    queueMicrotask(() => {
      if (blocked.has(name)) request.onblocked()
      else if (!files.has(name)) request.onupgradeneeded()
      else request.onsuccess()
    })
    return request
  })
  vi.stubGlobal('indexedDB', { open })
  vi.stubGlobal('IDBKeyRange', {
    bound: vi.fn((lower: string[], upper: (string | [])[]) => ({ lower, upper })),
  })
  return {
    identities,
    journals,
    oldJournal,
    otherJournal,
    otherTeacher,
    secondStation,
    files,
    blocked,
    open,
  }
}

describe('scoped peer storage cleanup', () => {
  beforeEach(() => vi.stubGlobal('navigator', {}))
  afterEach(() => vi.unstubAllGlobals())

  it('purges only the cleared grant and skips IndexedDB without a marker', async () => {
    const items = storage()
    const { identities, journals, otherTeacher, secondStation, otherJournal, open } = databases()
    await clearOfflineAccess()
    expect(open).not.toHaveBeenCalled()

    items.set(grantStorageKey, JSON.stringify({ ...teacher, account }))
    rememberPeerGrant(teacher)
    await clearOfflineAccess()
    expect(identities).toEqual(
      new Set([otherTeacher, station, secondStation].map(identityCacheKey)),
    )
    expect(journals).toEqual(new Set([otherJournal]))
    expect(IDBKeyRange.bound).toHaveBeenCalledWith(
      [teacher.userId, teacher.generation],
      [teacher.userId, teacher.generation, []],
    )
    expect(items).toEqual(new Map([['unrelated-setting', 'preserve']]))
  })

  it('retains the marker when storage is blocked and retries on workspace authorization', async () => {
    const items = storage()
    const { journals, oldJournal, blocked, identities } = databases()
    rememberPeerGrant(teacher)
    blocked.add(journalDb)
    await clearOfflineAccess()
    expect(items.has(grantStorageKey)).toBe(false)
    expect(items.has(marker)).toBe(true)
    expect(journals.has(oldJournal)).toBe(true)
    expect(identities.has(identityCacheKey(teacher))).toBe(false)

    blocked.clear()
    authorizeLocalGrant('other-teacher', account)
    await vi.waitFor(() => expect(items.has(marker)).toBe(false))
    expect(journals.has(oldJournal)).toBe(false)
    expect(JSON.parse(items.get(grantStorageKey) ?? 'null')).toMatchObject({
      userId: 'other-teacher',
    })
  })

  it('finishes at the cleanup deadline when an open request never settles', async () => {
    const items = storage()
    rememberPeerGrant(teacher)
    vi.stubGlobal('indexedDB', { open: vi.fn(() => ({})) })
    vi.useFakeTimers()
    try {
      const cleanup = clearOfflineAccess()
      await vi.advanceTimersByTimeAsync(500)
      await cleanup
      expect(items.has(marker)).toBe(true)
      expect(items.has(grantStorageKey)).toBe(false)
    } finally {
      vi.useRealTimers()
    }
  })

  it('allows clearing a grant when the browser has no peer databases', async () => {
    const items = storage()
    const { files, open } = databases()
    files.clear()
    rememberPeerGrant(teacher)
    await clearOfflineAccess()
    expect(items.has(marker)).toBe(false)
    expect(open.mock.calls).toEqual([[identityDb], [journalDb]])
  })

  it('orders a station purge after in-flight identity work and preserves the queue and other scopes', async () => {
    const { identities, journals, otherTeacher, secondStation, open } = databases()
    const key = identityCacheKey(station)
    const { promise, resolve } = Promise.withResolvers<void>()
    const writing = withIdentityScope(key, async () => {
      await promise
      identities.add(key)
    })
    const purging = purgeStationIdentity(station)
    expect(open).not.toHaveBeenCalled()
    resolve()
    await writing
    await expect(purging).resolves.toBe(true)
    expect(identities).toEqual(
      new Set([teacher, otherTeacher, secondStation].map(identityCacheKey)),
    )
    expect(journals.size).toBe(2)
    expect(open.mock.calls).toEqual([[identityDb]])
  })
})
