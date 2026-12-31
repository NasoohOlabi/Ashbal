import { z } from 'zod'
import {
  neonStudentAccountSchema,
  neonTeacherSchema,
  type NeonAccount,
  type NeonTeacher,
} from '../shared/neon'
import { purgeWorkspacePeerStorage } from './peers/purge'

const key = 'halaqa-offline-access'
export type CachedAccess = { offline: boolean; reconnect: () => void }

export const grantStorageKey = 'ashbal-local-grant'
export const pointsStoragePrefix = 'ashbal-points-v1:'
export const peerGrantKey = 'ashbal-attendance-peer-grant'
export const grantChangeEvent = 'ashbal-local-grant-change'
const peerGrantPrefix = `${peerGrantKey}:`
const localAccountSchema = z.union([
  neonTeacherSchema.omit({ invitationProfile: true }),
  neonStudentAccountSchema.omit({ invitationProfile: true }),
])
const grantSchema = z.object({
  userId: z.string(),
  generation: z.uuid(),
  queuesUnverified: z.literal(true).optional(),
  account: localAccountSchema,
  profileName: z.string().optional(),
})
const peerScopeSchema = grantSchema.pick({ userId: true, generation: true }).extend({
  role: z.enum(['administrator', 'teacher', 'student']),
  canWrite: z.boolean(),
})
const purging = new Map<string, Promise<void>>()

function readGrant() {
  try {
    return grantSchema.parse(JSON.parse(localStorage.getItem(grantStorageKey) ?? 'null'))
  } catch {
    return null
  }
}

export function localGrant(userId?: string) {
  const grant = readGrant()
  if (
    !grant ||
    (userId !== undefined && grant.userId !== userId) ||
    !grant.account.canRead ||
    (grant.account.expiresAt !== null && Date.parse(grant.account.expiresAt) <= Date.now())
  )
    return null
  return grant
}

export function rememberProfileName(userId: string, name: string) {
  const grant = localGrant(userId)
  if (grant && grant.profileName !== name) {
    try {
      localStorage.setItem(grantStorageKey, JSON.stringify({ ...grant, profileName: name }))
    } catch {
      /* Leave online profile settings available without device storage. */
    }
  }
}

// A v2 queue had only a login key. Capture the old writer before any change
// to the shared grant. A missing or contradictory identity cannot be inferred
// from the next successful sign-in, even when it uses the same login ID.
const queueOwner = z.object({
  userId: z.string().min(1),
  id: z.uuid(),
  role: z.enum(['teacher', 'administrator']),
})
const queueSources = new WeakMap<IDBFactory, 'prepared' | { writer?: z.infer<typeof queueOwner> }>()

export function legacyQueueOwner() {
  try {
    const source = queueSources.get(indexedDB)
    if (source) return source === 'prepared' ? undefined : source.writer
    const grant = localGrant()
    const legacy = offlineAccess()
    // A grant issued while IDB was unavailable cannot establish the owner
    // of an old login-only queue if the database becomes readable later.
    if (grant?.queuesUnverified) return
    if (
      (!grant && localStorage.getItem(grantStorageKey) !== null) ||
      (!legacy && localStorage.getItem(key) !== null)
    )
      return
    const account = grant?.account ?? legacy?.teacher
    if (
      !account?.canRead ||
      !account.canWrite ||
      (account.expiresAt !== null && Date.parse(account.expiresAt) <= Date.now())
    )
      return
    if (
      grant &&
      legacy &&
      (grant.userId !== legacy.userId ||
        (legacy.teacher &&
          (legacy.teacher.id !== account.id || legacy.teacher.role !== account.role)))
    )
      return
    return queueOwner.parse({
      userId: grant?.userId ?? legacy?.userId,
      id: account.id,
      role: account.role,
    })
  } catch {
    return undefined
  }
}

function preserveQueueSource() {
  try {
    const source = queueSources.get(indexedDB)
    if (source) return source === 'prepared'
    const writer = legacyQueueOwner()
    queueSources.set(indexedDB, writer !== undefined ? { writer } : {})
  } catch {
    /* A browser denying IndexedDB cannot prepare a queue. */
  }
  return false
}

export function forgetQueueSource() {
  // Keep the migration decision in memory only. Never write a second copy
  // of a login or grant into localStorage during a sign-out.
  queueSources.set(indexedDB, 'prepared')
}

function sameAuthority(previous: NeonAccount, next: NeonAccount) {
  return (
    previous.id === next.id &&
    previous.role === next.role &&
    previous.canRead === next.canRead &&
    previous.canWrite === next.canWrite &&
    previous.expiresAt === next.expiresAt
  )
}

type Grant = z.infer<typeof grantSchema>
let validatedGrant: Grant | null = null

function sameGrant(previous: Grant | null, next: Grant) {
  return (
    previous?.userId === next.userId &&
    previous.generation === next.generation &&
    sameAuthority(previous.account, next.account)
  )
}

// Compare both event values so an intervening revocation still invalidates
// reads. A late creation notice is redundant only if this document already
// validated the exact grant and it is still current in shared storage.
export function unchangedGrantNotice({ oldValue, newValue }: StorageEvent) {
  if (!newValue) return false
  try {
    const next = grantSchema.parse(JSON.parse(newValue))
    if (oldValue === null)
      return sameGrant(validatedGrant, next) && sameGrant(localGrant(next.userId), next)
    return sameGrant(grantSchema.parse(JSON.parse(oldValue)), next)
  } catch {
    return false
  }
}

export function authorizeLocalGrant(userId: string, account: NeonAccount, profileName?: string) {
  if (
    !account.canRead ||
    account.invitationProfile?.requiresSetup ||
    (account.expiresAt !== null && Date.parse(account.expiresAt) <= Date.now())
  ) {
    clearOfflineAccess()
    return
  }
  const previous = localGrant(userId)
  const legacy = offlineAccess()
  const sameScope = previous !== null && sameAuthority(previous.account, account)
  if (
    !sameScope &&
    (readGrant() ||
      (legacy &&
        (legacy.userId !== userId ||
          !account.canWrite ||
          (legacy.teacher &&
            (legacy.teacher.id !== account.id || legacy.teacher.role !== account.role)))))
  )
    clearOfflineAccess()
  try {
    const prepared = preserveQueueSource()
    const grant = grantSchema.parse({
      userId,
      generation: sameScope ? previous.generation : crypto.randomUUID(),
      ...(!prepared && { queuesUnverified: true }),
      account,
      profileName: profileName ?? (sameScope ? previous.profileName : undefined),
    })
    const serialized = JSON.stringify(grant)
    if (localStorage.getItem(grantStorageKey) !== serialized) {
      localStorage.setItem(grantStorageKey, serialized)
      if (!sameScope) window.dispatchEvent(new Event(grantChangeEvent))
    }
    validatedGrant = grant
  } catch {
    /* Storage may be unavailable. */
  }
  void retryPeerPurges()
}

const schema = z.object({
  userId: z.string(),
  actor: z.string(),
  expires: z.number().finite().max(8.64e15).nullable(),
  teacher: neonTeacherSchema.omit({ invitationProfile: true }).optional(),
})
export function offlineAccess() {
  try {
    const value = schema.parse(JSON.parse(localStorage.getItem(key) ?? 'null'))
    return value.expires === null || value.expires > Date.now() ? value : null
  } catch {
    return null
  }
}
export function allowOfflineAccess(
  userId: string,
  actor: string,
  expires: number | null,
  teacher?: NeonTeacher,
) {
  preserveQueueSource()
  localStorage.setItem(key, JSON.stringify(schema.parse({ userId, actor, expires, teacher })))
}
export function rememberPeerGrant(scope: z.infer<typeof peerScopeSchema>) {
  const marker = peerGrantPrefix + scope.generation
  if (localStorage.getItem(marker) === null) localStorage.setItem(marker, JSON.stringify(scope))
}

async function retryPeerPurges() {
  const work: Promise<void>[] = []
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const marker = localStorage.key(i)
      if (!marker?.startsWith(peerGrantPrefix)) continue
      const pending = purging.get(marker)
      if (pending) {
        work.push(pending)
        continue
      }
      let payload: unknown
      try {
        payload = JSON.parse(localStorage.getItem(marker) ?? 'null')
      } catch {
        continue
      }
      const { data: scope } = peerScopeSchema.safeParse(payload)
      if (
        !scope ||
        marker !== peerGrantPrefix + scope.generation ||
        readGrant()?.generation === scope.generation
      )
        continue
      const purge = purgeWorkspacePeerStorage(scope)
        .then((deleted) => {
          if (deleted) localStorage.removeItem(marker)
        })
        .catch(() => undefined)
        .finally(() => purging.delete(marker))
      purging.set(marker, purge)
      work.push(purge)
    }
  } catch {
    /* A later workspace visit can retry cleanup. */
  }
  await Promise.all(work)
}

export function clearOfflineAccess() {
  validatedGrant = null
  const previous = readGrant()
  preserveQueueSource()
  clearLegacyOfflineAccess()
  try {
    for (let index = localStorage.length - 1; index >= 0; index--) {
      const item = localStorage.key(index)
      if (item?.startsWith(pointsStoragePrefix)) localStorage.removeItem(item)
    }
  } catch {
    /* A revoked grant generation cannot read the old entries. */
  }
  try {
    if (previous && localStorage.getItem(peerGrantKey) === previous.generation) {
      const {
        userId,
        generation,
        account: { role, canWrite },
      } = previous
      rememberPeerGrant({ userId, generation, role, canWrite })
      localStorage.removeItem(peerGrantKey)
    }
  } catch {
    /* Storage may be unavailable. */
  }
  try {
    localStorage.removeItem(grantStorageKey)
  } catch {
    /* Storage may be unavailable. */
  }
  const cleanup = retryPeerPurges()
  globalThis.window?.dispatchEvent(new Event(grantChangeEvent))
  return cleanup
}

export function clearLegacyOfflineAccess() {
  try {
    localStorage.removeItem(key)
  } catch {
    /* Storage may be unavailable. */
  }
}
