import { z } from 'zod'
import { localGrant } from '../offlineAccess'
import { changeSchema, type Change, type RosterScope } from './changes'
import {
  PeerDeniedError,
  verifyCertificate,
  verifyProof,
  type Certificate,
  type Claims,
  type Identity,
  type IdentityScope,
} from './identity'

const database = 'ashbal-peer-journal'
const storeName = 'journals'
const domain = 'ashbal-peer-edit-v1.'
const replayLifetime = 4 * 60 * 60 * 1000
const maxBodyBytes = 72 * 1024
const maxOwnEntries = 1024
const maxPeerEntries = 2048
// The channel queues one complete backlog. Leave space for the other
// authors, JSON escaping, envelope fields and live traffic.
const maxWireBytes = 1800 * 1024
const encoder = new TextEncoder()
const base64url = z.string().regex(/^[A-Za-z0-9_-]+$/)
const signatureSchema = base64url.length(86)
const wireSchema = z.strictObject({
  certificate: z.strictObject({ certificate: base64url.max(2048), signature: signatureSchema }),
  body: z.string().max(maxBodyBytes),
  signature: signatureSchema,
})
const bodySchema = z
  .strictObject({
    v: z.literal(1),
    id: z.uuid(),
    sequence: z.int().positive(),
    audience: z.enum(['staff', 'administrator']),
    change: changeSchema.nullable(),
  })
  .refine(
    ({ id, audience, change }) => !change || (change.id === id && audienceFor(change) === audience),
  )

export type WireEntry = { certificate: Certificate; body: string; signature: string }

type Body = z.infer<typeof bodySchema>
type StaffRole = 'teacher' | 'administrator'
type BrowserScope = Extract<IdentityScope, { userId: string }>
type StaffClaims = Claims & { role: StaffRole }
type PendingEdit = { author: string; role: StaffRole; sequence: number; change: Change }

export type Journal = {
  sync(changes: Change[]): Promise<WireEntry[]>
  receive(input: unknown): Promise<WireEntry | null>
  entries(): WireEntry[]
  view(): PendingEdit[]
  clear(): Promise<void>
}

type Record = {
  author: string
  role: StaffRole
  id: string
  sequence: number
  audience: Body['audience']
  expiresAt: number
  retainUntil: number
  wire: WireEntry | null
}

type State = {
  epoch: string
  revision: number
  expiresAt: number
  nextExpiry: number
  sequence: number
  records: Record[]
}

type ScopeKey = [userId: string, generation: string]
type JournalKey = [...ScopeKey, issuer: string, author: string]

function isStaff(role: Claims['role']): role is StaffRole {
  return role === 'teacher' || role === 'administrator'
}

function isWriter(claims: Claims): claims is StaffClaims {
  return claims.canWrite && isStaff(claims.role)
}

function isCurrent(expiresAt: number, now = Date.now()) {
  const remaining = expiresAt - now
  return remaining > 0 && remaining <= replayLifetime
}

function audienceFor(change: Change) {
  return change.kind === 'grade' ? 'administrator' : 'staff'
}

function withinAudience(audience: Body['audience'], role: Claims['role']) {
  return isStaff(role) && (audience === 'staff' || role === 'administrator')
}

function readBody(text: string): Body | undefined {
  if (encoder.encode(text).byteLength > maxBodyBytes) return
  try {
    const result = bodySchema.safeParse(JSON.parse(text))
    if (result.success) return result.data
  } catch {
    // Malformed peer packets do not enter the journal.
  }
}

export function canShare(entry: WireEntry, role: Claims['role']): boolean {
  if (!isStaff(role)) return false
  const parsed = wireSchema.safeParse(entry)
  if (!parsed.success) return false
  const body = readBody(parsed.data.body)
  return !!body && withinAudience(body.audience, role)
}

function proof({ certificate, body }: Pick<WireEntry, 'certificate' | 'body'>) {
  return domain + certificate.certificate + '.' + body
}

function record(claims: StaffClaims, body: Body, wire: WireEntry): Record {
  return {
    author: claims.key,
    role: claims.role,
    id: body.id,
    sequence: body.sequence,
    audience: body.audience,
    expiresAt: claims.expiresAt,
    retainUntil: Date.now() + replayLifetime,
    wire,
  }
}

function updateState(state: State, changes: Partial<State> = {}): State {
  const next = { ...state, ...changes, revision: state.revision + 1 }
  next.nextExpiry = next.expiresAt + replayLifetime
  for (const entry of next.records) {
    const expiry = entry.wire ? Math.min(entry.expiresAt, next.expiresAt) : entry.retainUntil
    next.nextExpiry = Math.min(next.nextExpiry, expiry)
  }
  return next
}

function prune(state: State, now: number): State | undefined {
  if (state.expiresAt + replayLifetime <= now) return
  if (state.nextExpiry > now) return state
  const records = state.records
    .filter((entry) => entry.retainUntil > now)
    .map((entry) =>
      entry.wire && Math.min(entry.expiresAt, state.expiresAt) <= now
        ? { ...entry, wire: null }
        : entry,
    )
  return updateState(state, { records })
}

async function transaction<T>(
  mode: IDBTransactionMode,
  action: (store: IDBObjectStore, result: (value: T) => void) => void,
): Promise<T> {
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const opening = indexedDB.open(database, 1)
    opening.onupgradeneeded = () =>
      opening.result.createObjectStore(storeName).createIndex('nextExpiry', 'nextExpiry')
    opening.onerror = () => reject(opening.error)
    opening.onsuccess = () => resolve(opening.result)
  })
  try {
    return await new Promise<T>((resolve, reject) => {
      const tx = db.transaction(storeName, mode)
      let output: T
      tx.oncomplete = () => resolve(output)
      tx.onabort = () => reject(tx.error ?? new Error('Peer journal storage unavailable'))
      action(tx.objectStore(storeName), (result) => {
        output = result
      })
    })
  } finally {
    db.close()
  }
}

function openState(key: JournalKey, expiresAt: number, active: () => boolean) {
  return transaction<State | undefined>('readwrite', (store, result) => {
    const now = Date.now()
    const expired = store.index('nextExpiry').openCursor(IDBKeyRange.upperBound(now))
    expired.onsuccess = () => {
      const cursor = expired.result
      if (!cursor) return
      const next = prune(cursor.value, now)
      if (next) cursor.update(next)
      else cursor.delete()
      cursor.continue()
    }

    const existing = store.get(key)
    existing.onsuccess = () => {
      if (!active()) return result(undefined)
      const stored: State | undefined = existing.result
      const current = stored && prune(stored, now)
      const state = current
        ? expiresAt > current.expiresAt
          ? updateState(current, { expiresAt })
          : current
        : {
            epoch: crypto.randomUUID(),
            revision: 0,
            expiresAt,
            nextExpiry: expiresAt + replayLifetime,
            sequence: 0,
            records: [],
          }
      if (state !== stored) store.put(state, key)
      result(state)
    }
  })
}

function readState(key: JournalKey) {
  return transaction<State | undefined>('readonly', (store, result) => {
    const reading = store.get(key)
    reading.onsuccess = () => result(reading.result)
  })
}

// Signing happens outside IndexedDB. Compare the revision and write in the same transaction.
function commitState(key: JournalKey, previous: State, next: State) {
  return transaction<boolean>('readwrite', (store, result) => {
    const reading = store.get(key)
    reading.onsuccess = () => {
      const stored: State | undefined = reading.result
      const matches = stored?.epoch === previous.epoch && stored.revision === previous.revision
      if (matches && previous !== next) store.put(next, key)
      result(matches)
    }
  })
}

type LiveScope = { forgotten: boolean }
type Snapshot = { key: JournalKey; epoch: string; state: State | undefined }
const liveScopes = new Map<string, WeakRef<LiveScope>>()
const snapshots = new Map<string, WeakRef<Snapshot>>()
let channel: BroadcastChannel | undefined

function markForgotten(key: string) {
  const live = liveScopes.get(key)?.deref()
  if (live) live.forgotten = true
  liveScopes.delete(key)
  for (const [name, ref] of snapshots) {
    const snapshot = ref.deref()
    if (!snapshot) snapshots.delete(name)
    else if (JSON.stringify(snapshot.key.slice(0, 2)) === key) {
      snapshot.state = undefined
      snapshots.delete(name)
    }
  }
}

function updateSnapshot(snapshot: Snapshot, state: State | undefined) {
  if (!state || state.epoch !== snapshot.epoch) snapshot.state = undefined
  else if (snapshot.state && state.revision >= snapshot.state.revision) snapshot.state = state
}

function openSnapshot(key: JournalKey, state: State) {
  for (const [name, ref] of snapshots) if (!ref.deref()) snapshots.delete(name)
  const name = JSON.stringify(key)
  const current = snapshots.get(name)?.deref()
  if (current?.epoch === state.epoch && current.state) {
    updateSnapshot(current, state)
    return current
  }
  const snapshot = { key, epoch: state.epoch, state }
  snapshots.set(name, new WeakRef(snapshot))
  return snapshot
}

function notifications() {
  if (!channel && typeof window !== 'undefined' && typeof BroadcastChannel !== 'undefined') {
    channel = new BroadcastChannel(database)
    channel.onmessage = ({ data }) => {
      if (typeof data?.key !== 'string') return
      if (data.type === 'forget') markForgotten(data.key)
      if (data.type === 'update') {
        const snapshot = snapshots.get(data.key)?.deref()
        if (snapshot) {
          void readState(snapshot.key).then(
            (state) => updateSnapshot(snapshot, state),
            () => undefined,
          )
        }
      }
    }
  }
  return channel
}

export async function forgetJournal(scope: IdentityScope): Promise<void> {
  if (scope.role === 'station') return
  const key: ScopeKey = [scope.userId, scope.generation]
  const name = JSON.stringify(key)
  markForgotten(name)
  const range = IDBKeyRange.bound(key, [...key, []])
  await transaction<void>('readwrite', (store, result) => {
    store.delete(range)
    result(undefined)
  })
  notifications()?.postMessage({ type: 'forget', key: name })
}

function grantIsCurrent(scope: BrowserScope) {
  const grant = localGrant(scope.userId)
  return (
    grant?.generation === scope.generation &&
    grant.account.role === scope.role &&
    grant.account.canWrite === scope.canWrite
  )
}

function recordKey({ author, id }: Pick<Record, 'author' | 'id'>) {
  return author + '.' + id.toLowerCase()
}

function byAuthorAndSequence(a: Record, b: Record) {
  if (a.author !== b.author) return a.author < b.author ? -1 : 1
  if (a.sequence !== b.sequence) return a.sequence - b.sequence
  const left = recordKey(a)
  const right = recordKey(b)
  return left < right ? -1 : Number(left > right)
}

function wireSize(entry: Record) {
  if (!entry.wire) return 0
  const { body, certificate, signature } = entry.wire
  return (
    encoder.encode(body).byteLength +
    certificate.certificate.length +
    certificate.signature.length +
    signature.length
  )
}

function fits(records: Record[], cap: number) {
  return (
    records.length <= cap &&
    records.reduce((sum, entry) => sum + wireSize(entry), 0) <= maxWireBytes
  )
}

export async function openJournal(
  scope: IdentityScope,
  identity: Identity,
  roster: RosterScope,
): Promise<Journal> {
  if (scope.role === 'station' || !isStaff(scope.role) || !grantIsCurrent(scope))
    throw new PeerDeniedError()

  const staff = { ...scope }
  const { issuer, sign } = identity
  const certificate = { ...identity.certificate }
  const scopeKey: ScopeKey = [staff.userId, staff.generation]
  const name = JSON.stringify(scopeKey)
  for (const [key, ref] of liveScopes) if (!ref.deref()) liveScopes.delete(key)
  const live = liveScopes.get(name)?.deref() ?? { forgotten: false }
  liveScopes.set(name, new WeakRef(live))
  const updates = notifications()
  const claims = await verifyCertificate(issuer, certificate)
  const active = () => !live.forgotten && isCurrent(claims.expiresAt) && grantIsCurrent(staff)
  if (
    claims.key !== identity.claims.key ||
    claims.role !== staff.role ||
    claims.canWrite !== staff.canWrite ||
    !active()
  )
    throw new PeerDeniedError()

  const key: JournalKey = [...scopeKey, issuer, claims.key]
  const journalName = JSON.stringify(key)
  const state = await openState(key, claims.expiresAt, active)
  if (!state || !active()) throw new PeerDeniedError()
  const snapshot = openSnapshot(key, state)
  updates?.postMessage({ type: 'update', key: journalName })
  if (!active()) throw new PeerDeniedError()

  async function merge<T>(
    denied: T,
    edit: (current: State) => Promise<{ result: T; next?: State }>,
  ): Promise<T> {
    while (active()) {
      const persisted = await readState(key)
      if (!persisted || persisted.epoch !== snapshot.epoch) {
        updateSnapshot(snapshot, undefined)
        return denied
      }
      const current = prune(persisted, Date.now())
      if (!current || !active()) return denied
      const { result, next = current } = await edit(current)
      if (!active()) return denied
      if (await commitState(key, persisted, next)) {
        updateSnapshot(snapshot, next)
        if (next !== persisted) updates?.postMessage({ type: 'update', key: journalName })
        return active() ? result : denied
      }
    }
    return denied
  }

  function visible() {
    if (!active() || !snapshot.state) return []
    const now = Date.now()
    return snapshot.state.records
      .filter((entry) => {
        if (!entry.wire || !isCurrent(entry.expiresAt, now)) return false
        const body = readBody(entry.wire.body)
        return body && (!body.change || roster.allows(body.change))
      })
      .sort(byAuthorAndSequence)
  }

  return {
    async sync(changes) {
      if (!active() || !isWriter(claims)) return []
      const writer = claims
      if (changes.length > maxOwnEntries) throw new Error('Peer journal capacity exceeded')
      const pending = new Map<string, Change>()
      for (const input of changes) {
        const change = changeSchema.parse(input)
        if (withinAudience(audienceFor(change), claims.role) && roster.allows(change))
          pending.set(change.id.toLowerCase(), change)
      }
      return merge<WireEntry[]>([], async (current) => {
        // A tab with an older certificate must not replace a longer-lived withdrawal.
        if (claims.expiresAt < current.expiresAt) return { result: [] }
        let sequence = current.sequence
        const own = new Map(
          current.records
            .filter(({ author }) => author === claims.key)
            .map((entry) => [entry.id.toLowerCase(), entry]),
        )
        const deltas: WireEntry[] = []
        async function append(id: string, audience: Body['audience'], change: Change | null) {
          if (!Number.isSafeInteger(++sequence)) throw new Error('Peer journal sequence exhausted')
          const body: Body = { v: 1, id, sequence, audience, change }
          const text = JSON.stringify(body)
          if (encoder.encode(text).byteLength > maxBodyBytes) throw new Error('Peer edit too large')
          const packet = { certificate, body: text }
          const signature = signatureSchema.parse(await sign(proof(packet)))
          const wire = { ...packet, signature }
          own.set(id.toLowerCase(), record(writer, body, wire))
          deltas.push(wire)
        }

        for (const [id, change] of pending) {
          const previous = own.get(id)
          const audience = audienceFor(change)
          if (previous && previous.audience !== audience)
            throw new Error('Peer edit audience changed')
          const before = previous?.wire && readBody(previous.wire.body)
          if (!before || JSON.stringify(before.change) !== JSON.stringify(change))
            await append(change.id, audience, change)
        }
        for (const [id, previous] of own) {
          if (!pending.has(id) && previous.wire && readBody(previous.wire.body)?.change)
            await append(previous.id, previous.audience, null)
        }
        if (!deltas.length) return { result: [] }
        if (!fits([...own.values()], maxOwnEntries))
          throw new Error('Peer journal capacity exceeded')
        const records = current.records.filter(({ author }) => author !== claims.key)
        records.push(...own.values())
        return {
          result: structuredClone(deltas),
          next: updateState(current, { records, sequence }),
        }
      })
    },

    async receive(input) {
      if (!active()) return null
      const parsed = wireSchema.safeParse(input)
      if (!parsed.success) return null
      const wire = parsed.data
      const body = readBody(wire.body)
      if (
        !body ||
        !withinAudience(body.audience, claims.role) ||
        (body.change && !roster.allows(body.change))
      )
        return null
      let author: Claims
      try {
        author = await verifyCertificate(issuer, wire.certificate)
      } catch {
        return null
      }
      if (
        !isWriter(author) ||
        author.key === claims.key ||
        !withinAudience(body.audience, author.role) ||
        !(await verifyProof(author, proof(wire), wire.signature))
      )
        return null
      const incoming = record(author, body, wire)
      return merge<WireEntry | null>(null, async (current) => {
        if (!isCurrent(incoming.expiresAt) || (body.change && !roster.allows(body.change)))
          return { result: null }
        const records = new Map(current.records.map((entry) => [recordKey(entry), entry]))
        const id = recordKey(incoming)
        const previous = records.get(id)
        if (
          previous &&
          (previous.sequence >= incoming.sequence || previous.audience !== incoming.audience)
        )
          return { result: null }

        records.set(id, incoming)
        const all = [...records.values()]
        if (
          !fits(
            all.filter(({ author }) => author !== claims.key),
            maxPeerEntries,
          )
        )
          return { result: null }
        return { result: structuredClone(wire), next: updateState(current, { records: all }) }
      })
    },

    entries: () => visible().flatMap(({ wire }) => (wire ? [structuredClone(wire)] : [])),
    view: () =>
      visible().flatMap(({ author, role, sequence, wire }) => {
        if (author === claims.key || !wire) return []
        const change = readBody(wire.body)?.change
        return change ? [{ author, role, sequence, change }] : []
      }),
    clear: () => forgetJournal(staff),
  }
}
