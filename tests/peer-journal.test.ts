import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest-runner'
import { grantStorageKey } from '../src/offlineAccess'
import type { Change, RosterScope } from '../src/peers/changes'
import type { Claims, Identity, IdentityScope } from '../src/peers/identity'
import type { WireEntry } from '../src/peers/journal'

vi.stubGlobal('window', { location: { origin: 'http://localhost' }, addEventListener() {} })
const { canShare, forgetJournal, openJournal } = await import('../src/peers/journal')
vi.unstubAllGlobals()

type StaffScope = Extract<IdentityScope, { userId: string }>
type KeyRange = { prefix: unknown[] } | { limit: number }
type Stored = { nextExpiry: number }

const studentId = 'c6653d9d-3019-42d2-8cf9-884f77beeeac'
const enrollmentId = 'fdb19978-d546-47bf-9071-8c43c815b112'
const attendance: Change = {
  id: 'a21dee6b-fa34-45f1-b450-d1d46201d687',
  studentId,
  enrollmentId,
  kind: 'attendance',
  status: 'present',
  review: false,
  date: '2026-12-15',
}
const grade: Change = {
  id: attendance.id,
  studentId,
  enrollmentId,
  kind: 'grade',
  review: false,
  changes: { practical: 5 },
}
const roster: RosterScope = {
  courses: new Map(),
  students: new Map([[studentId, 'Test student']]),
  enrollments: new Map([[enrollmentId, { studentId, course: 'Test course' }]]),
  allows(change) {
    return (
      this.students.has(change.studentId) &&
      (!('enrollmentId' in change) ||
        this.enrollments.get(change.enrollmentId)?.studentId === change.studentId)
    )
  },
}

// Model IndexedDB's request order, transaction isolation and structured cloning.
function mockStorage() {
  const rows = new Map<string, Stored>()
  let queue = Promise.resolve()
  function transaction() {
    const tx = { oncomplete: () => {} }
    let start: () => void
    const begins = new Promise<void>((resolve) => {
      start = resolve
    })
    const prior = queue
    queue = begins
    let requests = 0

    function enqueue<T>(
      operation: () => T,
      request = { result: undefined as T, onsuccess: () => {} },
    ) {
      requests++
      void prior.then(() => {
        request.result = operation()
        request.onsuccess()
        if (--requests === 0) {
          tx.oncomplete()
          start()
        }
      })
      return request
    }

    return Object.assign(tx, {
      objectStore: () => ({
        get: (key: string[]) => enqueue(() => structuredClone(rows.get(JSON.stringify(key)))),
        put: (value: Stored, key: string[]) =>
          enqueue(() => rows.set(JSON.stringify(key), structuredClone(value))),
        delete: ({ prefix }: { prefix: unknown[] }) =>
          enqueue(() => {
            for (const key of rows.keys()) {
              const parts: unknown[] = JSON.parse(key)
              if (prefix.every((part, index) => part === parts[index])) rows.delete(key)
            }
          }),
        index: () => ({
          openCursor: ({ limit }: { limit: number }) => {
            type Cursor = {
              value: Stored
              update(value: Stored): void
              delete(): void
              continue(): void
            }
            const request = { result: null as Cursor | null, onsuccess: () => {} }
            let keys: string[] | undefined
            function next(): Cursor | null {
              keys ??= [...rows]
                .filter(([, value]) => value.nextExpiry <= limit)
                .map(([key]) => key)
              const key = keys.shift()
              if (!key) return null
              return {
                value: structuredClone(rows.get(key)!),
                update: (value) => {
                  enqueue(() => rows.set(key, structuredClone(value)))
                },
                delete: () => {
                  enqueue(() => rows.delete(key))
                },
                continue: () => {
                  enqueue(next, request)
                },
              }
            }
            return enqueue(next, request)
          },
        }),
      }),
    })
  }
  vi.stubGlobal('indexedDB', {
    open() {
      const request = { result: { transaction, close() {} }, onsuccess: () => {} }
      queueMicrotask(() => request.onsuccess())
      return request
    },
  })
  vi.stubGlobal('IDBKeyRange', {
    upperBound: (limit: number): KeyRange => ({ limit }),
    bound: (prefix: string[]): KeyRange => ({ prefix }),
  })
  return rows
}

const grants = new Map<string, StaffScope>()
function useScope(
  userId: string,
  role: StaffScope['role'] = 'teacher',
  canWrite = true,
): StaffScope {
  const scope = { userId, generation: crypto.randomUUID(), role, canWrite }
  grants.set(userId, scope)
  return scope
}

async function keyPair() {
  const { publicKey, privateKey } = await crypto.subtle.generateKey('Ed25519', false, [
    'verify',
    'sign',
  ])
  const key = Buffer.from(await crypto.subtle.exportKey('raw', publicKey)).toString('base64url')
  return {
    key,
    async sign(text: string) {
      const signature = await crypto.subtle.sign(
        'Ed25519',
        privateKey,
        new TextEncoder().encode(text),
      )
      return Buffer.from(signature).toString('base64url')
    },
  }
}

async function createIssuer() {
  const issuer = await keyPair()
  return async (
    scope: Pick<StaffScope, 'role' | 'canWrite'>,
    overrides: Partial<Claims> = {},
    device?: Awaited<ReturnType<typeof keyPair>>,
  ): Promise<Identity> => {
    device ??= await keyPair()
    const claims: Claims = {
      v: 1,
      key: device.key,
      role: scope.role,
      canWrite: scope.canWrite,
      expiresAt: Date.now() + 60_000,
      courseId: null,
      date: null,
      ...overrides,
    }
    const certificate = Buffer.from(JSON.stringify(claims)).toString('base64url')
    return {
      claims,
      issuer: issuer.key,
      certificate: { certificate, signature: await issuer.sign('ashbal-peer-v1.' + certificate) },
      sign: device.sign,
    }
  }
}

async function packet(identity: Identity, updates: object = {}): Promise<WireEntry> {
  const { certificate } = identity
  const body = JSON.stringify({
    v: 1,
    id: attendance.id,
    sequence: 1,
    audience: 'staff',
    change: attendance,
    ...updates,
  })
  return {
    certificate,
    body,
    signature: await identity.sign('ashbal-peer-edit-v1.' + certificate.certificate + '.' + body),
  }
}

describe('peer pending-edit journal', () => {
  beforeEach(() => {
    grants.clear()
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => {
        if (key !== grantStorageKey) return null
        const scope = activeGrant
        const grant = scope && grants.get(scope.userId)
        return grant
          ? JSON.stringify({
              userId: grant.userId,
              generation: grant.generation,
              account: {
                ...grant,
                id: studentId,
                name: 'Test user',
                canRead: true,
                expiresAt: null,
              },
            })
          : null
      },
    })
    activeGrant = undefined
  })
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  // Select the grant for each synthetic device while keeping its database rows persisted.
  let activeGrant: StaffScope | undefined
  async function onDevice<T>(scope: StaffScope, action: () => T): Promise<Awaited<T>> {
    activeGrant = scope
    return await action()
  }

  it('relays independent conflicting authors and durable signed withdrawals across reconnects', async () => {
    mockStorage()
    const issue = await createIssuer()
    const firstScope = useScope('first')
    const secondScope = useScope('second')
    const readerScope = useScope('reader', 'teacher', false)
    const [first, second, reader] = await Promise.all([
      issue(firstScope),
      issue(secondScope),
      issue(readerScope),
    ])
    const a = await onDevice(firstScope, () => openJournal(firstScope, first, roster))
    const b = await onDevice(secondScope, () => openJournal(secondScope, second, roster))
    const receiver = await onDevice(readerScope, () => openJournal(readerScope, reader, roster))
    const [present] = await onDevice(firstScope, () => a.sync([attendance]))
    await expect(onDevice(firstScope, () => a.sync([{ ...attendance }]))).resolves.toEqual([])
    await expect(onDevice(firstScope, () => a.receive(present))).resolves.toBeNull()
    const [absent] = await onDevice(secondScope, () =>
      b.sync([{ ...attendance, status: 'absent' }]),
    )
    await onDevice(secondScope, () => b.receive(present))
    await onDevice(readerScope, async () => {
      expect(await receiver.receive(absent)).toEqual(absent)
      expect(await receiver.receive(present)).toEqual(present)
      expect(await receiver.sync([attendance])).toEqual([])
      expect(receiver.view().map(({ author }) => author)).toEqual(
        [first.claims.key, second.claims.key].sort(),
      )
      expect(receiver.view().map(({ change }) => change)).toContainEqual(attendance)
    })

    const [withdrawal] = await onDevice(firstScope, () => a.sync([]))
    expect(JSON.parse(withdrawal.body)).toMatchObject({ sequence: 2, change: null })
    expect(await onDevice(secondScope, () => b.receive(withdrawal))).toEqual(withdrawal)
    expect(
      await onDevice(secondScope, () => b.sync([{ ...attendance, status: 'absent' }])),
    ).toEqual([])
    expect(await onDevice(secondScope, () => b.entries())).toContainEqual(withdrawal)
    expect(await onDevice(readerScope, () => receiver.receive(withdrawal))).toEqual(withdrawal)

    const restored = await onDevice(readerScope, () => openJournal(readerScope, reader, roster))
    await onDevice(readerScope, async () => {
      expect(restored.entries()).toHaveLength(2)
      expect(restored.view()).toMatchObject([
        { author: second.claims.key, change: { status: 'absent' } },
      ])
      expect(await restored.receive(present)).toBeNull()
      expect(await restored.receive(withdrawal)).toBeNull()
    })
  })

  it('checks issuer, proof, staff write permission, roster membership and grade audience', async () => {
    mockStorage()
    const issue = await createIssuer()
    const teacherScope = useScope('teacher')
    const adminScope = useScope('admin', 'administrator')
    const [teacher, admin, readOnly, student, station, unpinned] = await Promise.all([
      issue(teacherScope),
      issue(adminScope),
      issue({ role: 'teacher', canWrite: false }),
      issue({ role: 'student', canWrite: false }),
      issue(teacherScope, { role: 'station', courseId: enrollmentId, date: attendance.date }),
      (await createIssuer())(teacherScope),
    ])
    const tutor = await onDevice(teacherScope, () => openJournal(teacherScope, teacher, roster))
    const principal = await onDevice(adminScope, () => openJournal(adminScope, admin, roster))
    const gradeBody = { change: grade, audience: 'administrator' }
    const [active] = await onDevice(adminScope, () => principal.sync([grade]))
    const [withdrawal] = await onDevice(adminScope, () => principal.sync([]))
    for (const entry of [active, withdrawal]) {
      expect(canShare(entry, 'administrator')).toBe(true)
      for (const role of ['teacher', 'student', 'station'] as const) {
        expect(canShare(entry, role)).toBe(false)
      }
      expect(await onDevice(teacherScope, () => tutor.receive(entry))).toBeNull()
    }

    const malformed = await packet(admin, { change: grade, audience: 'staff' })
    expect(canShare(malformed, 'teacher')).toBe(false)
    const honest = await packet(teacher)
    const invalid = await Promise.all([
      packet(teacher, gradeBody),
      packet(readOnly),
      packet(student),
      packet(station),
      packet(unpinned),
      packet(teacher, { sequence: 0 }),
      packet(teacher, { change: { ...attendance, enrollmentId: studentId } }),
      packet(teacher, { change: { ...attendance, studentId: crypto.randomUUID() } }),
    ])
    await onDevice(adminScope, async () => {
      for (const entry of [
        malformed,
        ...invalid,
        { ...honest, body: honest.body.replace('present', 'absent') },
        { ...honest, signature: honest.signature + '=' },
      ]) {
        expect(await principal.receive(entry)).toBeNull()
      }
      expect(principal.view()).toEqual([])
      expect(await principal.receive(honest)).toEqual(honest)
    })

    const relayScope = useScope('admin-relay', 'administrator')
    await onDevice(relayScope, async () => {
      const relay = await openJournal(relayScope, await issue(relayScope), roster)
      expect(await relay.receive(withdrawal)).toEqual(withdrawal)
      expect(await relay.receive(active)).toBeNull()
      expect(relay.entries()).toEqual([withdrawal])
    })
    await expect(
      openJournal({ role: 'station', pairingId: 'test', date: attendance.date }, station, roster),
    ).rejects.toThrow()
  })

  it('serializes competing tabs and continues its sequence after reopening and certificate renewal', async () => {
    mockStorage()
    const issue = await createIssuer()
    const scope = useScope('shared')
    const device = await keyPair()
    const identity = await issue(scope, {}, device)
    await onDevice(scope, async () => {
      const [a, b] = await Promise.all([
        openJournal(scope, identity, roster),
        openJournal(scope, identity, roster),
      ])
      const results = await Promise.all([a.sync([attendance]), b.sync([attendance])])
      expect(results.flat()).toHaveLength(1)
      expect(JSON.parse(results.flat()[0].body).sequence).toBe(1)

      const third = await issue(scope)
      const fourth = await issue(scope)
      const [c, d] = await Promise.all([packet(third), packet(fourth)])
      expect(await Promise.all([a.receive(c), b.receive(d)])).toEqual([c, d])
      const renewed = await issue(scope, { expiresAt: identity.claims.expiresAt + 60_000 }, device)
      const reopened = await openJournal(scope, renewed, roster)
      expect(reopened.view()).toHaveLength(2)
      expect(await a.sync([])).toEqual([])
      expect(JSON.parse((await reopened.sync([]))[0].body)).toMatchObject({
        sequence: 2,
        change: null,
      })
    })
  })

  it('keeps a failed signing batch out of storage and reuses its uncommitted sequence', async () => {
    mockStorage()
    const scope = useScope('writer')
    const identity = await (await createIssuer())(scope)
    const sign = vi.fn(identity.sign)
    sign.mockImplementationOnce(identity.sign).mockRejectedValueOnce(new Error('Signing failed'))
    await onDevice(scope, async () => {
      const journal = await openJournal(scope, { ...identity, sign }, roster)
      const otherChange = { ...attendance, id: crypto.randomUUID() }
      await expect(journal.sync([attendance, otherChange])).rejects.toThrow('Signing failed')
      expect((await openJournal(scope, identity, roster)).entries()).toEqual([])
      const sent = await journal.sync([attendance])
      expect(JSON.parse(sent[0].body).sequence).toBe(1)
    })
  })

  it('evicts expired wire values and keeps their replay fences until older certificates expire', async () => {
    const rows = mockStorage()
    const issue = await createIssuer()
    const scope = useScope('recipient')
    const time = Date.now()
    const clock = vi.spyOn(Date, 'now').mockReturnValue(time)
    const device = await keyPair()
    const older = await issue(scope, { expiresAt: time + 120_000 }, device)
    const newer = await issue(scope, { expiresAt: time + 1_000 }, device)
    const olderPacket = await packet(older)
    const newerPacket = await packet(newer, {
      sequence: 2,
      change: { ...attendance, status: 'excused' },
    })
    const recipient = await issue(scope, { expiresAt: time + 120_000 })
    await onDevice(scope, async () => {
      const journal = await openJournal(scope, recipient, roster)
      expect(await journal.receive(newerPacket)).toEqual(newerPacket)
      clock.mockReturnValue(time + 1_001)
      expect(journal.entries()).toEqual([])
      const restored = await openJournal(scope, recipient, roster)
      expect(restored.view()).toEqual([])
      expect(JSON.stringify([...rows.values()])).not.toContain('excused')
      expect(await restored.receive(newerPacket)).toBeNull()
      expect(await restored.receive(olderPacket)).toBeNull()
    })
  })

  it('purges a grant across device keys and discards signatures still in flight', async () => {
    const rows = mockStorage()
    const issue = await createIssuer()
    const scope = useScope('signing-out')
    const identity = await issue(scope)
    const started = Promise.withResolvers<void>()
    const proceed = Promise.withResolvers<void>()
    const delayed: Identity = {
      ...identity,
      async sign(text) {
        started.resolve()
        await proceed.promise
        return identity.sign(text)
      },
    }
    await onDevice(scope, async () => {
      const original = await openJournal(scope, delayed, roster)
      const rotated = await openJournal(scope, await issue(scope), roster)
      expect(await rotated.sync([attendance])).toHaveLength(1)
      const inFlight = original.sync([attendance])
      await started.promise
      await forgetJournal(scope)
      proceed.resolve()
      expect(await inFlight).toEqual([])
      expect(rotated.entries()).toEqual([])
      expect(rows.size).toBe(0)
      expect((await openJournal(scope, identity, roster)).view()).toEqual([])
      const renewedGrant = useScope(scope.userId)
      const replacement = await openJournal(renewedGrant, await issue(renewedGrant), roster)
      expect(await replacement.sync([attendance])).toHaveLength(1)
      await forgetJournal(scope)
      expect(replacement.entries()).toHaveLength(1)
      await replacement.clear()
      expect(rows.size).toBe(0)
    })
  })
})
