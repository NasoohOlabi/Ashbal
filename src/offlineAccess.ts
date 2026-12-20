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
  const sameScope =
    previous?.account.id === account.id &&
    previous.account.role === account.role &&
    previous.account.canWrite === account.canWrite &&
    previous.account.expiresAt === account.expiresAt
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
    const grant = grantSchema.parse({
      userId,
      generation: sameScope ? previous.generation : crypto.randomUUID(),
      account,
      profileName: profileName ?? (sameScope ? previous.profileName : undefined),
    })
    const serialized = JSON.stringify(grant)
    if (localStorage.getItem(grantStorageKey) !== serialized) {
      localStorage.setItem(grantStorageKey, serialized)
      window.dispatchEvent(new Event(grantChangeEvent))
    }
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
    const previous = readGrant()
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
