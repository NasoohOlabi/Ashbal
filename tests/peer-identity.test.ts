import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest-runner'
import { grantStorageKey, peerGrantKey } from '../src/offlineAccess'
import {
  acceptDirectory,
  forgetIdentity,
  noExpiry,
  PeerDeniedError,
  permitsStaff,
  prepareIdentity,
  revokeIdentity,
  verifyCertificate,
  verifyProof,
  type Claims,
  type IdentityScope,
} from '../src/peers/identity'

const teacher = {
  role: 'teacher',
  userId: 'test-teacher',
  generation: 'fdb19978-d546-47bf-9071-8c43c815b112',
  canWrite: true,
} as const satisfies IdentityScope
const station = {
  role: 'station',
  pairingId: 'Oev2ciR-X1p2Ka59PBvasQEukJk7L_00n4YTsu2kkJ0',
  date: '2026-12-15',
} as const satisfies IdentityScope
const principalId = 'c6653d9d-3019-42d2-8cf9-884f77beeeac'
const challenge = 'ashbal-peer-hello-v1.nonce.مرحبًا'
const maxValidity = 4 * 60 * 60 * 1000
const ownMember = Buffer.alloc(32, 1).toString('base64url')
const remoteMember = Buffer.alloc(32, 2).toString('base64url')
const changedMember = Buffer.alloc(32, 3).toString('base64url')
type WireClaims = Omit<Claims, 'expiresAt'> & { expiresAt: number | null }

function identityStorage(onOpen?: () => void) {
  const records = new Map<string, { privateKey: CryptoKey; expiresAt: number }>()
  const open = vi.fn(() => {
    const opening = {
      onsuccess: undefined as (() => void) | undefined,
      result: {
        close() {},
        transaction() {
          const transaction = {
            oncomplete: undefined as (() => void) | undefined,
            objectStore: () => ({
              get: (key: string) => ({ result: structuredClone(records.get(key)) }),
              put: (record: { privateKey: CryptoKey; expiresAt: number }, key: string) => {
                records.set(key, structuredClone(record))
                return { result: key }
              },
              delete: (key: string) => {
                records.delete(key)
                return { result: undefined }
              },
              index: () => ({ openKeyCursor: () => ({ result: null }) }),
            }),
          }
          queueMicrotask(() => transaction.oncomplete?.())
          return transaction
        },
      },
    }
    queueMicrotask(() => {
      onOpen?.()
      opening.onsuccess?.()
    })
    return opening
  })
  vi.stubGlobal('indexedDB', { open })
  vi.stubGlobal('IDBKeyRange', { upperBound: (limit: number) => limit })
  return { open, records }
}

function setGrant(scope: Extract<IdentityScope, { userId: string }> | null) {
  const grant = scope && {
    userId: scope.userId,
    generation: scope.generation,
    account: {
      id: principalId,
      name: 'Test Teacher',
      role: scope.role,
      canRead: true,
      canWrite: scope.canWrite,
      expiresAt: null,
    },
  }
  const entries = new Map<string, string>()
  if (grant) entries.set(grantStorageKey, JSON.stringify(grant))
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => entries.get(key) ?? null,
    setItem: (key: string, value: string) => entries.set(key, value),
  })
  return entries
}

async function createIssuer() {
  const { privateKey, publicKey } = await crypto.subtle.generateKey('Ed25519', false, [
    'sign',
    'verify',
  ])
  const issuer = Buffer.from(await crypto.subtle.exportKey('raw', publicKey)).toString('base64url')
  async function sign(text: string) {
    const signature = await crypto.subtle.sign(
      'Ed25519',
      privateKey,
      new TextEncoder().encode(text),
    )
    return Buffer.from(signature).toString('base64url')
  }
  return {
    issuer,
    async certificate(key: string, changes: Partial<WireClaims> = {}) {
      const claims: WireClaims = {
        v: 1,
        key,
        role: 'teacher',
        canWrite: true,
        expiresAt: Date.now() + 60_000,
        courseId: null,
        date: null,
        ...changes,
      }
      const certificate = Buffer.from(JSON.stringify(claims)).toString('base64url')
      return { issuer, certificate, signature: await sign(`ashbal-peer-v1.${certificate}`) }
    },
    async directory(issuedAt: number, members: string[]) {
      const payload = Buffer.from(JSON.stringify({ v: 1, issuedAt, members })).toString('base64url')
      return { payload, signature: await sign(`ashbal-peer-directory-v1.${payload}`) }
    },
  }
}

function requestBody(init?: RequestInit): { key: string; pairingId?: string; date?: string } {
  return JSON.parse(String(init?.body))
}

function certificateResponse(
  issuer: Awaited<ReturnType<typeof createIssuer>>,
  changes: Partial<WireClaims> = {},
) {
  return async (_path: RequestInfo | URL, init?: RequestInit) =>
    Response.json(await issuer.certificate(requestBody(init).key, changes))
}

function staffResponse(
  issuer: Awaited<ReturnType<typeof createIssuer>>,
  directory: { payload: string; signature: string } | undefined,
  changes: Partial<WireClaims> = {},
) {
  return async (_path: RequestInfo | URL, init?: RequestInit) =>
    Response.json({
      ...(await issuer.certificate(requestBody(init).key, {
        v: 2,
        member: ownMember,
        expiresAt: null,
        ...changes,
      })),
      directory,
    })
}

function offline() {
  return Promise.reject(new TypeError('Network unavailable'))
}

describe('offline peer identity', () => {
  beforeEach(() => {
    vi.stubGlobal('window', { location: new URL('https://app.test/') })
    vi.stubGlobal('navigator', { onLine: true })
    setGrant(teacher)
  })

  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  it('pins its own issuer and proves possession of a non-extractable device key', async () => {
    const { open, records } = identityStorage()
    const issuer = await createIssuer()
    const fetch = vi.fn(certificateResponse(issuer))
    vi.stubGlobal('fetch', fetch)

    const identity = await prepareIdentity(teacher)
    const [path, init] = fetch.mock.calls[0]
    expect(path).toBe('https://app.test/api/peers/authorize')
    expect(init).toMatchObject({
      method: 'POST',
      credentials: 'same-origin',
      mode: 'cors',
      referrerPolicy: 'no-referrer',
      redirect: 'manual',
    })
    expect(new Headers(init?.headers).get('x-user-id')).toBe(teacher.userId)
    expect(requestBody(init)).toEqual({ key: identity.claims.key })
    expect(identity.issuer).toBe(issuer.issuer)
    expect(open).toHaveBeenCalledWith('ashbal-attendance-peer-identities', 1)
    const [record] = records.values()
    expect(record.privateKey.extractable).toBe(false)
    await expect(crypto.subtle.exportKey('pkcs8', record.privateKey)).rejects.toThrow()

    const claims = await verifyCertificate(identity.issuer, identity.certificate)
    const signature = await identity.sign(challenge)
    expect(signature).toMatch(/^[a-zA-Z0-9_-]{86}$/)
    const publicKey = await crypto.subtle.importKey(
      'raw',
      Buffer.from(claims.key, 'base64url'),
      'Ed25519',
      false,
      ['verify'],
    )
    await expect(
      crypto.subtle.verify(
        'Ed25519',
        publicKey,
        Buffer.from(signature, 'base64url'),
        new TextEncoder().encode(challenge),
      ),
    ).resolves.toBe(true)
    await expect(verifyProof(claims, challenge, signature)).resolves.toBe(true)
    await expect(verifyProof(claims, challenge + '.', signature)).resolves.toBe(false)
    await expect(verifyProof(claims, challenge, signature + '=')).resolves.toBe(false)

    const forged = Buffer.from(JSON.stringify({ ...claims, role: 'administrator' })).toString(
      'base64url',
    )
    await expect(
      verifyCertificate(identity.issuer, { ...identity.certificate, certificate: forged }),
    ).rejects.toThrow()
    await expect(
      verifyCertificate((await createIssuer()).issuer, identity.certificate),
    ).rejects.toThrow()
  })

  it('rejects expired, overlong and write-enabled student certificates', async () => {
    const issuer = await createIssuer()
    const { issuer: issuerKey, ...certificate } = await issuer.certificate(issuer.issuer, {
      canWrite: false,
    })
    await expect(verifyCertificate(issuerKey, certificate)).resolves.toMatchObject({
      canWrite: false,
    })

    for (const changes of [
      { expiresAt: Date.now() },
      { expiresAt: Date.now() + maxValidity + 60_000 },
      { role: 'student', canWrite: true } as const,
    ]) {
      const { issuer: signingKey, ...certificate } = await issuer.certificate(issuerKey, changes)
      await expect(verifyCertificate(signingKey, certificate)).rejects.toThrow()
    }
  })

  it('reuses the same key online and offline and requires a response when forced', async () => {
    identityStorage()
    const issuer = await createIssuer()
    const fetch = vi.fn(certificateResponse(issuer))
    vi.stubGlobal('fetch', fetch)

    const first = await prepareIdentity(teacher)
    const refreshed = await prepareIdentity(teacher, true)
    expect(refreshed.claims.key).toBe(first.claims.key)
    expect(requestBody(fetch.mock.calls[1][1])).toEqual({ key: first.claims.key })

    fetch.mockImplementation(offline)
    const cached = await prepareIdentity(teacher)
    expect(cached.certificate).toEqual(refreshed.certificate)
    await expect(verifyProof(cached.claims, challenge, await cached.sign(challenge))).resolves.toBe(
      true,
    )
    await expect(prepareIdentity(teacher, true)).rejects.toThrow('unavailable')

    fetch.mockResolvedValue(new Response(null, { status: 503 }))
    await expect(prepareIdentity(teacher)).resolves.toMatchObject({ claims: cached.claims })
    await expect(prepareIdentity(teacher, true)).rejects.toThrow('unavailable')
    await forgetIdentity(teacher)
    await expect(prepareIdentity(teacher)).rejects.toThrow('unavailable')
    await expect(first.sign(challenge)).rejects.toBeInstanceOf(PeerDeniedError)
  })

  it.each([0, 408, 429, 500, 501, 502, 503, 504, 599])(
    'uses a valid cache when authorization returns HTTP %s',
    async (status) => {
      const { records } = identityStorage()
      const fetch = vi.fn(certificateResponse(await createIssuer()))
      vi.stubGlobal('fetch', fetch)
      const identity = await prepareIdentity(teacher)
      fetch.mockResolvedValue(status === 0 ? Response.error() : new Response(null, { status }))

      await expect(prepareIdentity(teacher)).resolves.toMatchObject({
        certificate: identity.certificate,
      })
      await expect(prepareIdentity(teacher, true, true)).rejects.toThrow('unavailable')
      expect(records.size).toBe(1)
    },
  )

  it('uses the cache when the authorization request times out', async () => {
    identityStorage()
    const fetch = vi.fn(certificateResponse(await createIssuer()))
    vi.stubGlobal('fetch', fetch)
    const identity = await prepareIdentity(teacher)
    fetch.mockRejectedValue(new DOMException('Timed out', 'TimeoutError'))
    await expect(prepareIdentity(teacher)).resolves.toMatchObject({ claims: identity.claims })
    await expect(prepareIdentity(teacher, true)).rejects.toThrow('unavailable')
  })

  it('uses the cache when the successful response body times out', async () => {
    identityStorage()
    const fetch = vi.fn(certificateResponse(await createIssuer()))
    vi.stubGlobal('fetch', fetch)
    const identity = await prepareIdentity(teacher)
    const response = new Response()
    vi.spyOn(response, 'json').mockRejectedValue(new DOMException('Timed out', 'TimeoutError'))
    fetch.mockResolvedValue(response)
    await expect(prepareIdentity(teacher)).resolves.toMatchObject({ claims: identity.claims })
    await expect(prepareIdentity(teacher, true)).rejects.toThrow('unavailable')
  })

  it('checks live authority without advancing expiry and accepts a shorter live expiry', async () => {
    identityStorage()
    const issuer = await createIssuer()
    const expiresAt = Date.now() + 120_000
    const fetch = vi.fn(certificateResponse(issuer, { expiresAt }))
    vi.stubGlobal('fetch', fetch)
    const first = await prepareIdentity(teacher)
    fetch.mockImplementation(certificateResponse(issuer, { expiresAt: expiresAt + 60_000 }))
    const checked = await prepareIdentity(teacher, true, true)
    expect(fetch).toHaveBeenCalledTimes(2)
    expect(checked.certificate).toEqual(first.certificate)
    await expect(checked.sign(challenge)).resolves.toMatch(/^[a-zA-Z0-9_-]{86}$/)

    const shorter = expiresAt - 60_000
    fetch.mockImplementation(certificateResponse(issuer, { expiresAt: shorter }))
    await expect(prepareIdentity(teacher, true, true)).resolves.toMatchObject({
      claims: { key: first.claims.key, expiresAt: shorter },
    })
    await expect(first.sign(challenge)).rejects.toBeInstanceOf(PeerDeniedError)

    fetch.mockImplementation(certificateResponse(issuer, { canWrite: false }))
    await expect(prepareIdentity(teacher, true, true)).rejects.toBeInstanceOf(PeerDeniedError)
    await expect(first.sign(challenge)).rejects.toBeInstanceOf(PeerDeniedError)
  })

  it('records cleanup before opening the write and rechecks the grant before storing', async () => {
    const grants = setGrant(teacher)
    const marker = `${peerGrantKey}:${teacher.generation}`
    const { records } = identityStorage(() => {
      if (grants.has(marker)) grants.delete(grantStorageKey)
    })
    vi.stubGlobal('fetch', certificateResponse(await createIssuer()))

    await expect(prepareIdentity(teacher)).rejects.toBeInstanceOf(PeerDeniedError)
    expect(grants.has(marker)).toBe(true)
    expect(records.size).toBe(0)
  })

  it('discards an expired cache and generates a new device key on reauthorization', async () => {
    const { records } = identityStorage()
    const issuer = await createIssuer()
    const fetch = vi.fn(certificateResponse(issuer))
    vi.stubGlobal('fetch', fetch)
    const identity = await prepareIdentity(teacher)
    const proof = await identity.sign(challenge)
    vi.spyOn(Date, 'now').mockReturnValue(identity.claims.expiresAt)

    fetch.mockImplementation(offline)
    await expect(prepareIdentity(teacher)).rejects.toThrow('unavailable')
    await expect(verifyProof(identity.claims, challenge, proof)).resolves.toBe(false)
    expect(records.size).toBe(0)
    fetch.mockImplementation(certificateResponse(issuer))
    const renewed = await prepareIdentity(teacher)
    expect(renewed.claims.key).not.toBe(identity.claims.key)
  })

  it.each([401, 403, 404, 409, 410, 423])(
    'clears cached authorization after HTTP %s',
    async (status) => {
      const { records } = identityStorage()
      const fetch = vi.fn(certificateResponse(await createIssuer()))
      vi.stubGlobal('fetch', fetch)

      const identity = await prepareIdentity(teacher)
      fetch.mockResolvedValue(new Response(null, { status }))
      await expect(prepareIdentity(teacher)).rejects.toBeInstanceOf(PeerDeniedError)
      expect(records.size).toBe(0)
      await expect(identity.sign(challenge)).rejects.toBeInstanceOf(PeerDeniedError)
      fetch.mockImplementation(offline)
      await expect(prepareIdentity(teacher)).rejects.toThrow('unavailable')
    },
  )

  it('rejects live authority changes and checks its grant again after the request', async () => {
    identityStorage()
    const issuer = await createIssuer()
    const fetch = vi.fn(certificateResponse(issuer))
    vi.stubGlobal('fetch', fetch)
    const identity = await prepareIdentity(teacher)

    for (const changes of [{ canWrite: false }, { role: 'administrator' } as const]) {
      fetch.mockImplementation(certificateResponse(issuer, changes))
      await expect(prepareIdentity(teacher)).rejects.toBeInstanceOf(PeerDeniedError)
    }

    fetch.mockImplementation(async (path, init) => {
      setGrant(null)
      return certificateResponse(issuer)(path, init)
    })
    await expect(prepareIdentity(teacher)).rejects.toBeInstanceOf(PeerDeniedError)
    await expect(identity.sign(challenge)).rejects.toBeInstanceOf(PeerDeniedError)

    const newGrant = { ...teacher, generation: 'a21dee6b-fa34-45f1-b450-d1d46201d687' }
    setGrant(newGrant)
    fetch.mockImplementation(offline)
    await expect(prepareIdentity(newGrant)).rejects.toThrow('unavailable')
  })

  it('prepares a read-only student identity only for the matching local grant', async () => {
    identityStorage()
    const scope = { ...teacher, role: 'student', userId: 'test-student', canWrite: false } as const
    const fetch = vi.fn(
      certificateResponse(await createIssuer(), { role: 'student', canWrite: false }),
    )
    vi.stubGlobal('fetch', fetch)

    await expect(prepareIdentity(scope)).rejects.toBeInstanceOf(PeerDeniedError)
    expect(fetch).not.toHaveBeenCalled()
    setGrant(scope)
    const student = await prepareIdentity(scope)
    expect(student.claims).toMatchObject({ role: 'student', canWrite: false })
    await expect(
      verifyProof(student.claims, challenge, await student.sign(challenge)),
    ).resolves.toBe(true)
  })

  it('rejects a changed issuer and does not fall back on an invalid reply', async () => {
    const { records } = identityStorage()
    const issuer = await createIssuer()
    const fetch = vi.fn(certificateResponse(issuer))
    vi.stubGlobal('fetch', fetch)
    await prepareIdentity(teacher)

    fetch.mockImplementation(certificateResponse(await createIssuer()))
    await expect(prepareIdentity(teacher)).rejects.toThrow('issuer changed')
    expect(records.size).toBe(0)

    fetch.mockImplementation(certificateResponse(issuer))
    await prepareIdentity(teacher)
    fetch.mockResolvedValue(Response.json({ issuer: issuer.issuer }))
    await expect(prepareIdentity(teacher)).rejects.toThrow()
    expect(records.size).toBe(0)
  })

  it('fails closed on a malformed authoritative body even if the timeout has fired', async () => {
    const { records } = identityStorage()
    const fetch = vi.fn(certificateResponse(await createIssuer()))
    vi.stubGlobal('fetch', fetch)
    await prepareIdentity(teacher)

    vi.spyOn(AbortSignal, 'timeout').mockReturnValue(AbortSignal.abort())
    fetch.mockResolvedValue(new Response('{'))
    await expect(prepareIdentity(teacher)).rejects.toBeInstanceOf(SyntaxError)
    expect(records.size).toBe(0)
  })

  it('scopes station authorization to its pairing and date', async () => {
    identityStorage()
    setGrant(null)
    const issuer = await createIssuer()
    const stationClaims = { role: 'station', courseId: principalId, date: station.date } as const
    const fetch = vi.fn(certificateResponse(issuer, stationClaims))
    vi.stubGlobal('fetch', fetch)

    const identity = await prepareIdentity(station)
    const [path, init] = fetch.mock.calls[0]
    expect(path).toBe('https://app.test/attendance-station/peers/authorize')
    expect(init).toMatchObject({ mode: 'cors', redirect: 'manual', referrerPolicy: 'no-referrer' })
    expect(new Headers(init?.headers).has('x-user-id')).toBe(false)
    expect(requestBody(init)).toEqual({
      key: identity.claims.key,
      pairingId: station.pairingId,
      date: station.date,
    })
    fetch.mockImplementation(offline)
    await expect(prepareIdentity(station)).resolves.toMatchObject({ claims: identity.claims })
    await expect(prepareIdentity({ ...station, pairingId: teacher.generation })).rejects.toThrow(
      'unavailable',
    )

    fetch.mockImplementation(certificateResponse(issuer, { ...stationClaims, date: '2026-12-16' }))
    await expect(prepareIdentity(station)).rejects.toBeInstanceOf(PeerDeniedError)
  })

  it('reopens a permanent identity and signs after several days offline within the same grant', async () => {
    identityStorage()
    const now = Date.now()
    const issuer = await createIssuer()
    const signed = await issuer.directory(now, [ownMember])
    const fetch = vi.fn(staffResponse(issuer, signed))
    vi.stubGlobal('fetch', fetch)
    const first = await prepareIdentity(teacher)
    expect(first.claims).toMatchObject({ v: 2, member: ownMember, expiresAt: noExpiry })
    expect(first.directory).toEqual({ issuedAt: now, members: new Set([ownMember]), signed })

    vi.spyOn(Date, 'now').mockReturnValue(now + 7 * 24 * 60 * 60 * 1000)
    vi.stubGlobal('navigator', { onLine: false })
    const reopened = await prepareIdentity(teacher)
    expect(fetch).toHaveBeenCalledTimes(1)
    expect(reopened.claims.key).toBe(first.claims.key)
    expect(reopened.directory).toEqual(first.directory)
    await expect(
      verifyProof(reopened.claims, challenge, await reopened.sign(challenge)),
    ).resolves.toBe(true)

    const replacement = { ...teacher, generation: 'a21dee6b-fa34-45f1-b450-d1d46201d687' }
    setGrant(replacement)
    await expect(first.sign(challenge)).rejects.toBeInstanceOf(PeerDeniedError)
    await expect(prepareIdentity(replacement)).rejects.toThrow('unavailable')
    vi.stubGlobal('navigator', { onLine: true })
    const renewed = await prepareIdentity(replacement)
    expect(renewed.claims.key).not.toBe(first.claims.key)
  })

  it('adopts directory changes during checks without replacing live signing handles or rolling back', async () => {
    identityStorage()
    const now = Date.now()
    const issuer = await createIssuer()
    const before = await issuer.directory(now, [ownMember, remoteMember])
    const after = await issuer.directory(now + 1, [ownMember, changedMember])
    const fetch = vi.fn(staffResponse(issuer, before))
    vi.stubGlobal('fetch', fetch)
    const first = await prepareIdentity(teacher)
    const remoteKey = (await createIssuer()).issuer
    const { issuer: issuerKey, ...certificate } = await issuer.certificate(remoteKey, {
      v: 2,
      expiresAt: null,
      member: remoteMember,
    })
    const remote = await verifyCertificate(issuerKey, certificate)
    const modified = Buffer.from(JSON.stringify({ ...remote, member: changedMember })).toString(
      'base64url',
    )
    await expect(
      verifyCertificate(issuerKey, { ...certificate, certificate: modified }),
    ).rejects.toThrow('signature')
    expect(permitsStaff(first.directory, remote)).toBe(true)
    expect(permitsStaff(undefined, remote)).toBe(true)

    fetch.mockImplementation(staffResponse(issuer, after))
    const refreshed = await prepareIdentity(teacher, false, true)
    expect(refreshed.certificate).toEqual(first.certificate)
    expect(refreshed.claims.key).toBe(first.claims.key)
    expect(refreshed.directory?.signed).toEqual(after)
    expect(permitsStaff(refreshed.directory, remote)).toBe(false)
    expect(permitsStaff(refreshed.directory, refreshed.claims)).toBe(true)
    await expect(verifyProof(first.claims, challenge, await first.sign(challenge))).resolves.toBe(
      true,
    )

    fetch.mockImplementation(staffResponse(issuer, before))
    await expect(prepareIdentity(teacher, true, true)).resolves.toMatchObject({
      directory: refreshed.directory,
    })
    vi.stubGlobal('navigator', { onLine: false })
    await expect(prepareIdentity(teacher)).resolves.toMatchObject({
      directory: refreshed.directory,
    })
  })

  it('requires an issuer-signed staff directory with an authentic own membership and bounded unique digests', async () => {
    identityStorage()
    const now = Date.now()
    const issuer = await createIssuer()
    const spoof = await createIssuer()
    const signed = await issuer.directory(now, [ownMember])
    const malformed = {
      payload: (await issuer.directory(now, [ownMember, remoteMember])).payload,
      signature: signed.signature,
    }

    for (const directory of [
      undefined,
      malformed,
      await spoof.directory(now, [ownMember]),
      await issuer.directory(now, [ownMember, ownMember]),
      await issuer.directory(now, [ownMember, 'A'.repeat(42) + 'B']),
      await issuer.directory(0.5, [ownMember]),
      await issuer.directory(
        now,
        Array.from({ length: 4097 }, (_, index) => {
          const bytes = Buffer.alloc(32)
          bytes.writeUInt32BE(index)
          return bytes.toString('base64url')
        }),
      ),
    ]) {
      vi.stubGlobal('fetch', staffResponse(issuer, directory))
      await expect(prepareIdentity(teacher)).rejects.toThrow()
    }

    vi.stubGlobal('fetch', staffResponse(issuer, await issuer.directory(now - 1, [remoteMember])))
    await expect(prepareIdentity(teacher)).rejects.toBeInstanceOf(PeerDeniedError)

    const full = Array.from({ length: 4095 }, (_, index) => {
      const bytes = Buffer.alloc(32)
      bytes.writeUInt32BE(index)
      return bytes.toString('base64url')
    })
    vi.stubGlobal('fetch', staffResponse(issuer, await issuer.directory(now, [ownMember, ...full])))
    expect((await prepareIdentity(teacher)).directory?.members.size).toBe(4096)
  })

  it('rejects a downgrade and invalidates handles when the staff grant digest changes', async () => {
    identityStorage()
    const now = Date.now()
    const issuer = await createIssuer()
    const original = await issuer.directory(now, [ownMember])
    const changed = await issuer.directory(now + 1, [changedMember])
    const fetch = vi.fn(staffResponse(issuer, original))
    vi.stubGlobal('fetch', fetch)
    const first = await prepareIdentity(teacher)

    fetch.mockImplementation(certificateResponse(issuer))
    await expect(prepareIdentity(teacher, true, true)).rejects.toBeInstanceOf(PeerDeniedError)
    await expect(first.sign(challenge)).rejects.toBeInstanceOf(PeerDeniedError)

    fetch.mockImplementation(staffResponse(issuer, original))
    const restarted = await prepareIdentity(teacher)
    expect(restarted.claims.key).not.toBe(first.claims.key)

    fetch.mockImplementation(staffResponse(issuer, changed, { member: changedMember }))
    await expect(prepareIdentity(teacher, true, true)).rejects.toBeInstanceOf(PeerDeniedError)
    await expect(restarted.sign(challenge)).rejects.toBeInstanceOf(PeerDeniedError)
    fetch.mockImplementation(staffResponse(issuer, original))
    await expect(prepareIdentity(teacher)).rejects.toBeInstanceOf(PeerDeniedError)
    fetch.mockImplementation(staffResponse(issuer, changed, { member: changedMember }))
    await expect(prepareIdentity(teacher)).resolves.toMatchObject({
      claims: { member: changedMember },
    })
  })

  it('bounds legacy lifetimes and validates v2 scope and finite nonstaff expiry', async () => {
    const issuer = await createIssuer()
    const now = Date.now()
    const verify = async (changes: Partial<WireClaims>) => {
      const { issuer: key, ...certificate } = await issuer.certificate(issuer.issuer, changes)
      return verifyCertificate(key, certificate)
    }
    const legacy = await verify({})
    expect(permitsStaff(undefined, legacy)).toBe(true)
    expect(permitsStaff({ issuedAt: now, members: new Set() }, legacy)).toBe(false)

    const student = { v: 2, role: 'student', member: null, canWrite: false } as const
    const mounted = {
      v: 2,
      role: 'station',
      member: null,
      courseId: principalId,
      date: station.date,
    } as const
    for (const scope of [student, mounted]) {
      const claims = await verify({ ...scope, expiresAt: now + 2 * maxValidity })
      expect(claims.expiresAt).toBe(now + 2 * maxValidity)
      expect(permitsStaff(undefined, claims)).toBe(false)
      for (const expiresAt of [null, noExpiry, noExpiry + 1])
        await expect(verify({ ...scope, expiresAt })).rejects.toThrow()
      await expect(verify({ ...scope, member: ownMember })).rejects.toThrow()
    }
    await expect(verify({ ...student, canWrite: true })).rejects.toThrow()
    await expect(verify({ ...mounted, canWrite: false })).rejects.toThrow()
    await expect(verify({ ...mounted, courseId: null })).rejects.toThrow()
    await expect(verify({ ...mounted, date: null })).rejects.toThrow()
    await expect(verify({ v: 2, member: null })).rejects.toThrow()
    await expect(verify({ v: 2, member: ownMember, courseId: principalId })).rejects.toThrow()
    await expect(verify({ v: 2, member: ownMember, date: station.date })).rejects.toThrow()
  })

  it('verifies relayed directories, persists only newer snapshots and remembers signed revocation', async () => {
    identityStorage()
    const now = Date.now()
    const issuer = await createIssuer()
    const otherIssuer = await createIssuer()
    const initial = await issuer.directory(now, [ownMember, remoteMember])
    const next = await issuer.directory(now + 1, [ownMember])
    const revoked = await issuer.directory(now + 2, [remoteMember])
    vi.stubGlobal('fetch', staffResponse(issuer, initial))
    const first = await prepareIdentity(teacher)
    const forged = await otherIssuer.directory(now + 3, [remoteMember])
    await expect(acceptDirectory(teacher, first, forged)).rejects.toThrow('signature')
    await expect(acceptDirectory(teacher, first, { payload: 'bad' })).rejects.toThrow()
    await expect(first.sign(challenge)).resolves.toMatch(/^[a-zA-Z0-9_-]{86}$/)

    const accepted = await acceptDirectory(teacher, first, next)
    expect(accepted).toEqual({ issuedAt: now + 1, members: new Set([ownMember]), signed: next })
    expect(first.directory?.signed).toEqual(initial)
    await expect(acceptDirectory(teacher, first, initial)).resolves.toEqual(accepted)
    const equal = await issuer.directory(now + 1, [remoteMember])
    await expect(acceptDirectory(teacher, first, equal)).resolves.toEqual(accepted)
    vi.stubGlobal('navigator', { onLine: false })
    const reopened = await prepareIdentity(teacher)
    expect(reopened.directory).toEqual(accepted)
    expect(reopened.claims.key).toBe(first.claims.key)

    await expect(acceptDirectory(teacher, first, revoked)).rejects.toBeInstanceOf(PeerDeniedError)
    await expect(first.sign(challenge)).rejects.toBeInstanceOf(PeerDeniedError)
    await expect(reopened.sign(challenge)).rejects.toBeInstanceOf(PeerDeniedError)
    await revokeIdentity(teacher)
    await expect(prepareIdentity(teacher)).rejects.toThrow('unavailable')
    vi.stubGlobal('navigator', { onLine: true })
    await expect(prepareIdentity(teacher)).rejects.toBeInstanceOf(PeerDeniedError)
  })

  it('does not restore forgotten authority from a late directory relay', async () => {
    const { records } = identityStorage()
    const now = Date.now()
    const issuer = await createIssuer()
    const initial = await issuer.directory(now, [ownMember])
    const next = await issuer.directory(now + 1, [ownMember])
    vi.stubGlobal('fetch', staffResponse(issuer, initial))
    const first = await prepareIdentity(teacher)

    const accepting = expect(acceptDirectory(teacher, first, next)).rejects.toBeInstanceOf(
      PeerDeniedError,
    )
    await forgetIdentity(teacher)
    await accepting
    expect(records.size).toBe(0)
  })
})
