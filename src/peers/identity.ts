import { z } from 'zod'
import { localGrant, rememberPeerGrant } from '../offlineAccess'
import { identityCacheKey, identityDatabase, identityStore, withIdentityScope } from './purge'

const validityMs = 4 * 60 * 60 * 1000
const certificateDomain = 'ashbal-peer-v1.'
const keyCheck = 'ashbal-peer-local-key-v1'
const deniedStatuses = [401, 403, 409, 410, 423]

function authorizationUnavailable(status: number) {
  return status === 0 || status === 408 || status === 429 || (status >= 500 && status < 600)
}

function timedOut(error: unknown, signal: AbortSignal) {
  return (
    error instanceof DOMException &&
    (error.name === 'TimeoutError' || (signal.aborted && error.name === 'AbortError'))
  )
}

const base64url = z.string().regex(/^[A-Za-z0-9_-]+$/)
const publicKeySchema = base64url.length(43)
const signatureSchema = base64url.length(86)
const certificateSchema = z.strictObject({
  certificate: base64url.max(2048),
  signature: signatureSchema,
})
const responseSchema = certificateSchema.extend({ issuer: publicKeySchema })
const claimsSchema = z.strictObject({
  v: z.literal(1),
  key: publicKeySchema,
  role: z.enum(['administrator', 'teacher', 'student', 'station']),
  canWrite: z.boolean(),
  expiresAt: z.int().positive(),
  courseId: z.string().min(1).max(256).nullable(),
  date: z.iso.date().nullable(),
})
const cachedIdentitySchema = z.strictObject({
  authorization: responseSchema,
  key: publicKeySchema,
  expiresAt: z.int().positive(),
  privateKey: z.custom<CryptoKey>(
    (key) =>
      key instanceof CryptoKey &&
      key.type === 'private' &&
      key.algorithm.name === 'Ed25519' &&
      !key.extractable &&
      key.usages.length === 1 &&
      key.usages[0] === 'sign',
  ),
})

export type IdentityScope =
  | {
      role: 'administrator' | 'teacher' | 'student'
      userId: string
      generation: string
      canWrite: boolean
    }
  | { role: 'station'; pairingId: string; date: string }
export type Claims = z.infer<typeof claimsSchema>
export type Certificate = z.infer<typeof certificateSchema>
export type Identity = {
  claims: Claims
  issuer: string
  certificate: Certificate
  sign: (text: string) => Promise<string>
}

export class PeerDeniedError extends Error {
  override name = 'PeerDeniedError'

  constructor() {
    super('Peer authorization denied')
  }
}

function encode(bytes: Uint8Array) {
  return btoa(String.fromCharCode(...bytes))
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replace(/=+$/, '')
}

function decode(value: string) {
  const bytes = Uint8Array.from(atob(value.replaceAll('-', '+').replaceAll('_', '/')), (char) =>
    char.charCodeAt(0),
  )
  if (encode(bytes) !== value) throw new Error('Invalid peer encoding')
  return bytes
}

function importKey(value: string) {
  return crypto.subtle.importKey('raw', decode(publicKeySchema.parse(value)), 'Ed25519', false, [
    'verify',
  ])
}

async function signText(key: CryptoKey, text: string) {
  const signature = await crypto.subtle.sign('Ed25519', key, new TextEncoder().encode(text))
  return encode(new Uint8Array(signature))
}

async function verifyText(key: string, text: string, signature: string) {
  return crypto.subtle.verify(
    'Ed25519',
    await importKey(key),
    decode(signatureSchema.parse(signature)),
    new TextEncoder().encode(text),
  )
}

function isCurrent(expiresAt: number) {
  const remaining = expiresAt - Date.now()
  return remaining > 0 && remaining <= validityMs
}

export async function verifyCertificate(issuer: string, input: unknown): Promise<Claims> {
  const { certificate, signature } = certificateSchema.parse(input)
  if (!(await verifyText(issuer, certificateDomain + certificate, signature)))
    throw new Error('Invalid peer certificate signature')

  const json = new TextDecoder('utf-8', { fatal: true }).decode(decode(certificate))
  const claims = claimsSchema.parse(JSON.parse(json))
  decode(claims.key)
  if (!isCurrent(claims.expiresAt)) throw new Error('Invalid peer certificate expiry')
  if (
    claims.role === 'station'
      ? !claims.canWrite || !claims.courseId || !claims.date
      : claims.courseId !== null ||
        claims.date !== null ||
        (claims.role === 'student' && claims.canWrite)
  )
    throw new PeerDeniedError()
  return claims
}

export async function verifyProof(
  claims: Claims,
  text: string,
  signature: string,
): Promise<boolean> {
  try {
    if (!isCurrent(claims.expiresAt)) return false
    return (await verifyText(claims.key, text, signature)) && isCurrent(claims.expiresAt)
  } catch {
    return false
  }
}

function assertGrant(scope: IdentityScope) {
  if (scope.role === 'station') return
  const grant = localGrant(scope.userId)
  if (
    !grant ||
    grant.generation !== scope.generation ||
    grant.account.role !== scope.role ||
    grant.account.canWrite !== scope.canWrite
  )
    throw new PeerDeniedError()
}

function assertScope(scope: IdentityScope, claims: Claims) {
  if (
    claims.role !== scope.role ||
    (scope.role === 'station' ? claims.date !== scope.date : claims.canWrite !== scope.canWrite)
  )
    throw new PeerDeniedError()
}

async function withCache<T>(
  mode: IDBTransactionMode,
  access: (store: IDBObjectStore) => IDBRequest<T>,
) {
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const opening = indexedDB.open(identityDatabase, 1)
    opening.onupgradeneeded = () =>
      opening.result.createObjectStore(identityStore).createIndex('expiresAt', 'expiresAt')
    opening.onerror = () => reject(opening.error)
    opening.onsuccess = () => resolve(opening.result)
  })
  try {
    return await new Promise<T>((resolve, reject) => {
      const tx = db.transaction(identityStore, mode)
      const request = access(tx.objectStore(identityStore))
      tx.oncomplete = () => resolve(request.result)
      tx.onabort = () => reject(tx.error ?? new Error('Peer identity storage unavailable'))
    })
  } finally {
    db.close()
  }
}

function deleteCached(key: string) {
  return withCache('readwrite', (store) => store.delete(key))
}

function getCached(key: string) {
  return withCache<unknown>('readonly', (store) => store.get(key))
}

export async function forgetIdentity(scope: IdentityScope): Promise<void> {
  const key = identityCacheKey(scope)
  await withIdentityScope(key, () => deleteCached(key))
}

async function readCached(scope: IdentityScope, key: string) {
  const value = await getCached(key)
  if (value === undefined) return
  try {
    const cached = cachedIdentitySchema.parse(value)
    const { issuer, ...certificate } = cached.authorization
    const claims = await verifyCertificate(issuer, certificate)
    assertScope(scope, claims)
    const proof = await signText(cached.privateKey, keyCheck)
    if (
      cached.key === claims.key &&
      cached.expiresAt === claims.expiresAt &&
      (await verifyProof(claims, keyCheck, proof))
    ) {
      return { cached, claims }
    }
  } catch {
    // Drop unreadable, expired or out-of-scope records before requesting authorization.
  }
  await deleteCached(key)
}

function writeCached(
  scope: IdentityScope,
  key: string,
  cached: z.infer<typeof cachedIdentitySchema>,
) {
  return withCache('readwrite', (store) => {
    assertGrant(scope)
    const expired = store.index('expiresAt').openKeyCursor(IDBKeyRange.upperBound(Date.now()))
    expired.onsuccess = () => {
      const cursor = expired.result
      if (!cursor) return
      store.delete(cursor.primaryKey)
      cursor.continue()
    }
    return store.put(cached, key)
  })
}

function identity(
  scope: IdentityScope,
  storageKey: string,
  claims: Claims,
  { issuer, ...certificate }: z.infer<typeof responseSchema>,
  privateKey: CryptoKey,
): Identity {
  const { expiresAt, key } = claims
  function checkAuthority() {
    assertGrant(scope)
    if (!isCurrent(expiresAt)) throw new Error('Peer certificate expired')
  }
  checkAuthority()
  return {
    claims,
    issuer,
    certificate,
    sign(text) {
      return withIdentityScope(storageKey, async () => {
        checkAuthority()
        const { data: cached } = cachedIdentitySchema.safeParse(await getCached(storageKey))
        if (
          !cached ||
          cached.key !== key ||
          cached.authorization.issuer !== issuer ||
          cached.expiresAt < expiresAt
        )
          throw new PeerDeniedError()
        const signature = await signText(privateKey, text)
        checkAuthority()
        return signature
      })
    },
  }
}

async function requestAuthorization(scope: IdentityScope, key: string) {
  const station = scope.role === 'station'
  const headers = new Headers({ 'content-type': 'application/json' })
  if (!station) headers.set('x-user-id', scope.userId)
  const body = station ? { key, pairingId: scope.pairingId, date: scope.date } : { key }
  const signal = AbortSignal.timeout(8000)
  try {
    const response = await fetch(
      station ? '/attendance-station/peers/authorize' : '/api/peers/authorize',
      {
        method: 'POST',
        headers,
        body: JSON.stringify(body),
        credentials: 'same-origin',
        mode: 'same-origin',
        cache: 'no-store',
        redirect: 'manual',
        signal,
      },
    )
    return { response, signal }
  } catch (error) {
    if (signal.aborted || timedOut(error, signal) || error instanceof TypeError) return
    throw error
  }
}

async function deviceKey() {
  const { privateKey, publicKey } = await crypto.subtle.generateKey('Ed25519', false, [
    'sign',
    'verify',
  ])
  const key = encode(new Uint8Array(await crypto.subtle.exportKey('raw', publicKey)))
  return { privateKey, key }
}

export async function prepareIdentity(
  scope: IdentityScope,
  forceOnline = false,
  checkOnly = false,
): Promise<Identity> {
  scope = { ...scope }
  const storageKey = identityCacheKey(scope)
  return withIdentityScope(storageKey, async () => {
    let clearOnFailure = false
    try {
      assertGrant(scope)
      const existing = await readCached(scope, storageKey)
      const reuse = ({ claims, cached }: NonNullable<typeof existing>) => {
        assertGrant(scope)
        if (scope.role !== 'station') rememberPeerGrant(scope)
        return identity(scope, storageKey, claims, cached.authorization, cached.privateKey)
      }
      const fromCache = () => {
        if (forceOnline || !existing || !isCurrent(existing.claims.expiresAt))
          throw new Error('Peer authorization unavailable')
        return reuse(existing)
      }
      if (!forceOnline && globalThis.navigator?.onLine === false) return fromCache()

      const { key, privateKey } = existing
        ? { key: existing.claims.key, privateKey: existing.cached.privateKey }
        : await deviceKey()
      assertGrant(scope)
      const result = await requestAuthorization(scope, key)
      assertGrant(scope)
      if (!result || authorizationUnavailable(result.response.status)) return fromCache()
      const { response, signal } = result
      clearOnFailure = true
      if (deniedStatuses.includes(response.status)) throw new PeerDeniedError()
      if (!response.ok) throw new Error('Peer authorization failed')
      let payload: unknown
      try {
        payload = await response.json()
      } catch (error) {
        if (!timedOut(error, signal)) throw error
        clearOnFailure = false
        return fromCache()
      }
      const authorization = responseSchema.parse(payload)
      const { issuer, ...certificate } = authorization
      if (existing && existing.cached.authorization.issuer !== issuer)
        throw new Error('Peer certificate issuer changed')
      const claims = await verifyCertificate(issuer, certificate)
      if (claims.key !== key) throw new Error('Peer certificate belongs to another device')
      assertScope(scope, claims)
      assertGrant(scope)
      if (
        checkOnly &&
        existing &&
        isCurrent(existing.claims.expiresAt) &&
        claims.courseId === existing.claims.courseId &&
        claims.expiresAt >= existing.claims.expiresAt
      )
        return reuse(existing)
      if (scope.role !== 'station') rememberPeerGrant(scope)
      await writeCached(scope, storageKey, {
        authorization,
        key,
        privateKey,
        expiresAt: claims.expiresAt,
      })
      return identity(scope, storageKey, claims, authorization, privateKey)
    } catch (error) {
      if (clearOnFailure || error instanceof PeerDeniedError) {
        // Preserve the authorization failure if storage also becomes unavailable.
        await deleteCached(storageKey).catch(() => undefined)
      }
      throw error
    }
  })
}
