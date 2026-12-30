import { z } from 'zod'
import { localGrant, rememberPeerGrant } from '../offlineAccess'
import { sessionFetch } from '../sessionFetch'
import { identityCacheKey, identityDatabase, identityStore, withIdentityScope } from './purge'

const validityMs = 4 * 60 * 60 * 1000
const certificateDomain = 'ashbal-peer-v1.'
const directoryDomain = 'ashbal-peer-directory-v1.'
const keyCheck = 'ashbal-peer-local-key-v1'
const deniedStatuses = [401, 403, 404, 409, 410, 423]

export const noExpiry = 8_640_000_000_000_000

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
const memberSchema = publicKeySchema.regex(/[AEIMQUYcgkosw048]$/)
const signatureSchema = base64url.length(86)
const timestampSchema = z.int().positive().max(noExpiry)
const certificateSchema = z.strictObject({
  certificate: base64url.max(2048),
  signature: signatureSchema,
})
const signedDirectorySchema = z.strictObject({
  payload: base64url.max(256_000),
  signature: signatureSchema,
})
const directorySchema = z.strictObject({
  v: z.literal(1),
  issuedAt: z.int().min(-noExpiry).max(noExpiry),
  members: z.array(memberSchema).max(4096),
})
const pinnedDirectorySchema = z.strictObject({
  issuer: publicKeySchema,
  directory: signedDirectorySchema,
})
const responseSchema = certificateSchema.extend({
  issuer: publicKeySchema,
  directory: signedDirectorySchema.optional(),
})
const claimFields = z.strictObject({
  key: publicKeySchema,
  role: z.enum(['administrator', 'teacher', 'student', 'station']),
  canWrite: z.boolean(),
  courseId: z.string().min(1).max(256).nullable(),
  date: z.iso.date().nullable(),
})
const claimsSchema = z.discriminatedUnion('v', [
  claimFields.extend({ v: z.literal(1), expiresAt: timestampSchema }),
  claimFields.extend({
    v: z.literal(2),
    expiresAt: timestampSchema.nullable(),
    member: memberSchema.nullable(),
  }),
])
const cachedIdentitySchema = z.strictObject({
  authorization: responseSchema,
  key: publicKeySchema,
  expiresAt: timestampSchema,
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
export type Claims = z.infer<typeof claimFields> & {
  v: 1 | 2
  expiresAt: number
  member?: string | null
}
export type Certificate = z.infer<typeof certificateSchema>
export type Identity = {
  claims: Claims
  issuer: string
  certificate: Certificate
  directory?:
    | {
        issuedAt: number
        members: ReadonlySet<string>
        signed?: z.infer<typeof signedDirectorySchema> | undefined
      }
    | undefined
  sign: (text: string) => Promise<string>
}
type Directory = NonNullable<Identity['directory']>
type PinnedDirectory = z.infer<typeof pinnedDirectorySchema>
type DirectoryPin = { signed: PinnedDirectory; value: Directory }
type CachedIdentity = z.infer<typeof cachedIdentitySchema>
type Authorization = z.infer<typeof responseSchema>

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
  const remainder = value.length % 4
  if (
    (remainder === 2 && !/[AQgw]$/.test(value)) ||
    (remainder === 3 && !/[AEIMQUYcgkosw048]$/.test(value))
  )
    throw new Error('Invalid peer encoding')
  return Uint8Array.from(atob(value.replaceAll('-', '+').replaceAll('_', '/')), (char) =>
    char.charCodeAt(0),
  )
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

function isStaff(role: Claims['role']) {
  return role === 'administrator' || role === 'teacher'
}

function isCurrent({ expiresAt, role, v }: Claims) {
  const remaining = expiresAt - Date.now()
  return (
    remaining > 0 &&
    (v === 1
      ? remaining <= validityMs
      : expiresAt < noExpiry || (expiresAt === noExpiry && isStaff(role)))
  )
}

export function permitsStaff(directory: Identity['directory'], claims: Claims): boolean {
  // Callers check the local role and version when only the remote claims are available here.
  if (!isStaff(claims.role)) return false
  if (claims.v === 1) return directory === undefined
  return !!claims.member && (directory?.members.has(claims.member) ?? true)
}

async function verifyDirectory(signed: PinnedDirectory): Promise<DirectoryPin> {
  const { issuer, directory } = signed
  const { payload, signature } = directory
  if (!(await verifyText(issuer, directoryDomain + payload, signature)))
    throw new Error('Invalid peer directory signature')

  const json = new TextDecoder('utf-8', { fatal: true }).decode(decode(payload))
  const { issuedAt, members } = directorySchema.parse(JSON.parse(json))
  const unique = new Set(members)
  if (unique.size !== members.length) throw new Error('Duplicate peer directory member')
  return { signed, value: { issuedAt, members: unique, signed: directory } }
}

function latestDirectory(previous: DirectoryPin | undefined, incoming: DirectoryPin) {
  if (!previous || incoming.value.issuedAt > previous.value.issuedAt) return incoming
  const { members } = incoming.value
  if (
    incoming.value.issuedAt === previous.value.issuedAt &&
    (members.size !== previous.value.members.size ||
      [...members].some((member) => !previous.value.members.has(member)))
  )
    throw new Error('Conflicting peer directories')
  return previous
}

function certificateOf({ certificate, signature }: Authorization): Certificate {
  return { certificate, signature }
}

function assertDirectory(claims: Claims, directory: Directory | undefined) {
  if (claims.v === 2 && isStaff(claims.role)) {
    if (!directory || !permitsStaff(directory, claims)) throw new PeerDeniedError()
  } else if (directory) {
    throw new PeerDeniedError()
  }
}

export async function verifyCertificate(issuer: string, input: unknown): Promise<Claims> {
  const { certificate, signature } = certificateSchema.parse(input)
  if (!(await verifyText(issuer, certificateDomain + certificate, signature)))
    throw new Error('Invalid peer certificate signature')

  const json = new TextDecoder('utf-8', { fatal: true }).decode(decode(certificate))
  const wire = claimsSchema.parse(JSON.parse(json))
  const claims: Claims = { ...wire, expiresAt: wire.expiresAt ?? noExpiry }
  decode(claims.key)
  if (!isCurrent(claims)) throw new Error('Invalid peer certificate expiry')
  if (wire.v === 2 && isStaff(wire.role) !== (wire.member !== null)) throw new PeerDeniedError()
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
    if (!isCurrent(claims)) return false
    return (await verifyText(claims.key, text, signature)) && isCurrent(claims)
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

async function invalidateCached(scope: IdentityScope, key: string, pin?: DirectoryPin) {
  if (pin && scope.role !== 'station') {
    try {
      assertGrant(scope)
      rememberPeerGrant(scope)
      await withCache('readwrite', (store) => {
        assertGrant(scope)
        // Keep the directory high-water mark with the grant after revoking its signing key.
        return store.put(pin.signed, key)
      })
      return
    } catch {
      // Remove the signing key if the grant or its revocation record is unavailable.
    }
  }
  await deleteCached(key)
}

async function readCached(scope: IdentityScope, key: string) {
  const value = await getCached(key)
  if (value === undefined) return {}
  let pin: DirectoryPin | undefined
  try {
    const { data: cached } = cachedIdentitySchema.safeParse(value)
    if (!cached) return { pin: await verifyDirectory(pinnedDirectorySchema.parse(value)) }
    const { issuer, directory } = cached.authorization
    if (directory) pin = await verifyDirectory({ issuer, directory })
    const claims = await verifyCertificate(issuer, certificateOf(cached.authorization))
    assertScope(scope, claims)
    assertDirectory(claims, pin?.value)
    const proof = await signText(cached.privateKey, keyCheck)
    if (
      cached.key === claims.key &&
      cached.expiresAt === claims.expiresAt &&
      (await verifyProof(claims, keyCheck, proof))
    ) {
      return { existing: { cached, claims }, pin }
    }
  } catch {
    // Drop unreadable, expired or out-of-scope records before requesting authorization.
  }
  await invalidateCached(scope, key, pin)
  return { pin }
}

export async function revokeIdentity(scope: IdentityScope): Promise<void> {
  scope = { ...scope }
  const key = identityCacheKey(scope)
  await withIdentityScope(key, async () => {
    const { pin } = await readCached(scope, key)
    await invalidateCached(scope, key, pin)
  })
}

function writeCached(scope: IdentityScope, key: string, cached: CachedIdentity) {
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

export async function acceptDirectory(
  scope: IdentityScope,
  identity: Identity,
  input: unknown,
): Promise<Identity['directory']> {
  scope = { ...scope }
  const { issuer, claims } = identity
  const directory = signedDirectorySchema.parse(input)
  const incoming = await verifyDirectory({ issuer, directory })
  const key = identityCacheKey(scope)
  return withIdentityScope(key, async () => {
    assertGrant(scope)
    assertScope(scope, claims)
    const { existing, pin } = await readCached(scope, key)
    assertGrant(scope)
    if (
      !existing ||
      !pin ||
      pin.signed.issuer !== issuer ||
      existing.claims.key !== claims.key ||
      existing.claims.member !== claims.member ||
      existing.claims.expiresAt < claims.expiresAt ||
      !isCurrent(claims)
    )
      throw new PeerDeniedError()

    if (incoming.value.issuedAt <= pin.value.issuedAt) return pin.value
    if (!permitsStaff(incoming.value, existing.claims)) {
      await invalidateCached(scope, key, incoming)
      throw new PeerDeniedError()
    }

    await writeCached(scope, key, {
      ...existing.cached,
      authorization: { ...existing.cached.authorization, directory },
    })
    assertGrant(scope)
    return incoming.value
  })
}

function identity(
  scope: IdentityScope,
  storageKey: string,
  claims: Claims,
  cached: CachedIdentity,
  directory: Directory | undefined,
): Identity {
  const { authorization, privateKey } = cached
  const { issuer } = authorization
  const { expiresAt, key } = claims
  function checkAuthority() {
    assertGrant(scope)
    if (!isCurrent(claims)) throw new Error('Peer certificate expired')
  }
  checkAuthority()
  return {
    claims,
    issuer,
    certificate: certificateOf(authorization),
    directory,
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
    const response = await sessionFetch(
      station ? '/attendance-station/peers/authorize' : '/api/peers/authorize',
      {
        method: 'POST',
        headers,
        body: JSON.stringify(body),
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
    let pin: DirectoryPin | undefined
    try {
      assertGrant(scope)
      const { existing, pin: cachedPin } = await readCached(scope, storageKey)
      pin = cachedPin
      const reuse = ({ claims, cached }: NonNullable<typeof existing>) => {
        assertGrant(scope)
        if (scope.role !== 'station') rememberPeerGrant(scope)
        return identity(scope, storageKey, claims, cached, pin?.value)
      }
      const fromCache = () => {
        if (forceOnline || !existing || !isCurrent(existing.claims))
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
      const { issuer, directory } = authorization
      const pinnedIssuer = existing?.cached.authorization.issuer ?? pin?.signed.issuer
      if (pinnedIssuer && pinnedIssuer !== issuer)
        throw new Error('Peer certificate issuer changed')
      const claims = await verifyCertificate(issuer, certificateOf(authorization))
      if (claims.key !== key) throw new Error('Peer certificate belongs to another device')
      assertScope(scope, claims)
      if (claims.v === 1 && (existing?.claims.v === 2 || pin)) throw new PeerDeniedError()
      if (directory) {
        if (claims.v !== 2 || !isStaff(claims.role)) throw new PeerDeniedError()
        const incoming = await verifyDirectory({ issuer, directory })
        pin = latestDirectory(pin, incoming)
        assertDirectory(claims, incoming.value)
      }
      assertDirectory(claims, directory ? pin?.value : undefined)
      if (existing?.claims.member && existing.claims.member !== claims.member)
        throw new PeerDeniedError()

      assertGrant(scope)
      const active =
        checkOnly &&
        existing &&
        isCurrent(existing.claims) &&
        claims.v === existing.claims.v &&
        claims.courseId === existing.claims.courseId &&
        claims.expiresAt >= existing.claims.expiresAt
          ? existing
          : { claims, cached: { authorization, key, privateKey, expiresAt: claims.expiresAt } }
      if (active === existing && pin === cachedPin) return reuse(active)
      const cached = {
        ...active.cached,
        authorization: { ...active.cached.authorization, directory: pin?.signed.directory },
      }
      if (scope.role !== 'station') rememberPeerGrant(scope)
      await writeCached(scope, storageKey, cached)
      return identity(scope, storageKey, active.claims, cached, pin?.value)
    } catch (error) {
      if (clearOnFailure || error instanceof PeerDeniedError) {
        // Preserve the authorization failure if storage also becomes unavailable.
        await invalidateCached(scope, storageKey, pin).catch(() => undefined)
      }
      throw error
    }
  })
}
