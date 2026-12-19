import { localGrant, pointsStoragePrefix } from './offlineAccess'

function storageKey(userId: string, path: string) {
  const grant = localGrant(userId)
  if (!grant || grant.account.role === 'student' || (path === 'pending' && !grant.account.canWrite))
    return null
  return `${pointsStoragePrefix}${grant.generation}:${path}`
}

// Each consumer validates the value against its endpoint's schema.
export function readPointsCache(userId: string, path: string): unknown {
  try {
    const key = storageKey(userId, path)
    const raw = key && localStorage.getItem(key)
    if (raw === null) return null
    return JSON.parse(raw) ?? false
  } catch {
    // A corrupt queue must never be treated as empty and overwritten.
    return false
  }
}

export function writePointsCache(userId: string, path: string, value: unknown): boolean {
  try {
    const key = storageKey(userId, path)
    if (!key) return false
    localStorage.setItem(key, JSON.stringify(value))
    return true
  } catch {
    return false
  }
}
