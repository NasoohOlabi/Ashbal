import { z } from 'zod'
import { localGrant } from '../offlineAccess'
import { changeSchema, type Change, type RosterScope } from './changes'
import {
  PeerDeniedError,
  noExpiry,
  permitsStaff,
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
const legacyReplayLifetime = 4 * 60 * 60 * 1000
const maxBodyBytes = 72 * 1024
const maxOwnEntries = 1024
const maxPeerEntries = 2048
const withdrawalBatchSize = 64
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
const audienceSchema = z.enum(['staff', 'administrator'])
const sequenceSchema = z.int().positive()
const editSchema = z
  .strictObject({
    v: z.literal(1),
    id: z.uuid(),
    sequence: sequenceSchema,
    audience: audienceSchema,
    change: changeSchema.nullable(),
  })
  .refine(
    ({ id, audience, change }) => !change || (change.id === id && audienceFor(change) === audience),
  )
const checkpointSchema = z
  .strictObject({
    v: z.literal(2),
    sequence: sequenceSchema,
    audience: audienceSchema,
    keep: z.array(sequenceSchema).max(maxOwnEntries),
  })
  .refine(({ sequence, keep }) =>
    keep.every((entry, index) => entry < sequence && (index === 0 || keep[index - 1] < entry)),
  )
const bodySchema = z.discriminatedUnion('v', [editSchema, checkpointSchema])

export type WireEntry = { certificate: Certificate; body: string; signature: string }

type Edit = z.infer<typeof editSchema>
type Checkpoint = z.infer<typeof checkpointSchema>
type Body = Edit | Checkpoint
type Payload = Omit<Edit, 'sequence'> | Omit<Checkpoint, 'sequence'>
type StaffRole = 'teacher' | 'administrator'
type BrowserScope = Extract<IdentityScope, { userId: string }>
type StaffClaims = Claims & { role: StaffRole }
type PendingEdit = { author: string; role: StaffRole; sequence: number; change: Change }
type Directory = Pick<NonNullable<Identity['directory']>, 'issuedAt' | 'members'> | undefined

export type Journal = {
  sync(changes: Change[]): Promise<WireEntry[]>
  receive(input: unknown): Promise<WireEntry | null>
  entries(): WireEntry[]
  view(): PendingEdit[]
  refreshTrust(): Promise<void>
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
  claims?: StaffClaims
  keep?: number[]
  wire: WireEntry | null
}

type State = {
  epoch: string
  revision: number
  expiresAt: number
  nextExpiry: number
  sequence: number
  records: Record[]
  directory?: Directory
}

type ScopeKey = [userId: string, generation: string]
type JournalKey = [...ScopeKey, issuer: string, author: string]

function isStaff(role: Claims['role']): role is StaffRole {
  return role === 'teacher' || role === 'administrator'
}

function isWriter(claims: Claims): claims is StaffClaims {
  return claims.canWrite && isStaff(claims.role)
}

function latestDirectory(a: Directory, b: Directory): Directory {
  return b && (!a || b.issuedAt > a.issuedAt) ? b : a
}

function storedDirectory(directory: Directory): Directory {
  return directory && { issuedAt: directory.issuedAt, members: directory.members }
}

function trusted(directory: Directory, claims: Claims) {
  return (claims.v === 1 || !!directory) && permitsStaff(directory, claims)
}

function currentGrant(claims: Claims, now = Date.now()) {
  const remaining = claims.expiresAt - now
  return remaining > 0 && (claims.v === 2 || remaining <= legacyReplayLifetime)
}

function authorClaims(entry: Record): StaffClaims {
  // Records written before staff directories only contain verified v1 claims.
  return (
    entry.claims ?? {
      v: 1,
      key: entry.author,
      role: entry.role,
      canWrite: true,
      expiresAt: entry.expiresAt,
      courseId: null,
      date: null,
    }
  )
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

function changeOf(wire: WireEntry | null) {
  const body = wire && readBody(wire.body)
  return body && body.v === 1 ? body.change : null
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
    id: body.v === 1 ? body.id : checkpointId(body.audience),
    sequence: body.sequence,
    audience: body.audience,
    expiresAt: claims.expiresAt,
    retainUntil: claims.v === 1 ? Date.now() + legacyReplayLifetime : noExpiry,
    claims,
    ...(body.v === 2 ? { keep: body.keep } : {}),
    wire,
  }
}

function updateState(state: State, changes: Partial<State> = {}): State {
  const next = { ...state, ...changes, revision: state.revision + 1 }
  next.nextExpiry = next.expiresAt + legacyReplayLifetime
  for (const entry of next.records) {
    const expiry = entry.wire ? Math.min(entry.expiresAt, next.expiresAt) : entry.retainUntil
    next.nextExpiry = Math.min(next.nextExpiry, expiry)
  }
  return next
}

function prune(state: State, now: number, verified?: Directory): State | undefined {
  if (state.expiresAt + legacyReplayLifetime <= now) return
  const directory = latestDirectory(state.directory, verified)
  if (state.nextExpiry > now && directory === state.directory) return state
  const records = state.records
    .filter((entry) => entry.retainUntil > now && trusted(directory, authorClaims(entry)))
    .map((entry) =>
      entry.wire && Math.min(entry.expiresAt, state.expiresAt) <= now
        ? { ...entry, wire: null }
        : entry,
    )
  return updateState(state, { records, directory: storedDirectory(directory) })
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

function openState(
  key: JournalKey,
  expiresAt: number,
  active: () => boolean,
  directory: () => Directory,
) {
  return transaction<State | undefined>('readwrite', (store, result) => {
    const now = Date.now()
    const expired = store.index('nextExpiry').openCursor(IDBKeyRange.upperBound(now))
    expired.onsuccess = () => {
      const cursor = expired.result
      if (!cursor) return
      if (JSON.stringify(cursor.primaryKey) !== JSON.stringify(key)) {
        const next = prune(cursor.value, now)
        if (next) cursor.update(next)
        else cursor.delete()
      }
      cursor.continue()
    }

    const existing = store.get(key)
    existing.onsuccess = () => {
      if (!active()) return result(undefined)
      const stored: State | undefined = existing.result
      const current = stored && prune(stored, now, directory())
      const state = current
        ? expiresAt > current.expiresAt
          ? updateState(current, { expiresAt })
          : current
        : {
            epoch: crypto.randomUUID(),
            revision: 0,
            expiresAt,
            nextExpiry: expiresAt + legacyReplayLifetime,
            sequence: 0,
            records: [],
            directory: storedDirectory(directory()),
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
function commitState(key: JournalKey, previous: State, next: State, allowed: () => boolean) {
  return transaction<boolean>('readwrite', (store, result) => {
    const reading = store.get(key)
    reading.onsuccess = () => {
      const stored: State | undefined = reading.result
      const matches =
        stored?.epoch === previous.epoch && stored.revision === previous.revision && allowed()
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

function sourceKey(entry: Record) {
  return entry.author + '.' + (entry.claims?.member ?? '')
}

function recordKey(entry: Record) {
  return sourceKey(entry) + '.' + entry.id.toLowerCase()
}

function checkpointId(audience: Body['audience']) {
  return 'checkpoint:' + audience
}

function coveredBy(checkpoint: Record, entry: Record) {
  return (
    entry.sequence <= checkpoint.sequence &&
    entry.audience === checkpoint.audience &&
    sourceKey(entry) === sourceKey(checkpoint) &&
    !checkpoint.keep?.includes(entry.sequence)
  )
}

function byAuthorAndSequence(a: Record, b: Record) {
  if (a.author !== b.author) return a.author < b.author ? -1 : 1
  if (!!a.keep !== !!b.keep) return a.keep ? -1 : 1
  if (a.sequence !== b.sequence) return a.sequence - b.sequence
  const left = recordKey(a)
  const right = recordKey(b)
  return left < right ? -1 : Number(left > right)
}

function wireSize(entry: Record) {
  if (!entry.wire) return (entry.keep?.length ?? 0) * 8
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

function fitsOwn(records: Record[]) {
  return fits(records, maxOwnEntries + records.filter((entry) => entry.keep).length)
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
  const available = () => !live.forgotten && grantIsCurrent(staff)
  const authorized = (directory: Directory) =>
    available() && currentGrant(claims) && trusted(directory, claims)
  if (
    claims.key !== identity.claims.key ||
    claims.role !== staff.role ||
    claims.canWrite !== staff.canWrite ||
    !authorized(identity.directory)
  )
    throw new PeerDeniedError()

  const key: JournalKey = [...scopeKey, issuer, claims.key]
  const journalName = JSON.stringify(key)
  const state = await openState(
    key,
    claims.expiresAt,
    () => authorized(identity.directory),
    () => identity.directory,
  )
  if (!state) throw new PeerDeniedError()
  const snapshot = openSnapshot(key, state)
  const directory = () => latestDirectory(snapshot.state?.directory, identity.directory)
  const active = () => authorized(directory())
  updates?.postMessage({ type: 'update', key: journalName })
  if (!active()) throw new PeerDeniedError()

  async function merge<T>(
    denied: T,
    edit: (current: State) => Promise<{ result: T; next?: State }>,
    allowed = authorized,
  ): Promise<T> {
    while (allowed(directory())) {
      const persisted = await readState(key)
      if (!persisted || persisted.epoch !== snapshot.epoch) {
        updateSnapshot(snapshot, undefined)
        return denied
      }
      const verified = latestDirectory(persisted.directory, identity.directory)
      const current = prune(persisted, Date.now(), verified)
      if (!current || !allowed(verified)) {
        updateSnapshot(snapshot, persisted)
        return denied
      }
      const { result, next = current } = await edit(current)
      const canCommit = () =>
        verified === latestDirectory(verified, identity.directory) && allowed(verified)
      if (await commitState(key, persisted, next, canCommit)) {
        updateSnapshot(snapshot, next)
        if (next !== persisted) updates?.postMessage({ type: 'update', key: journalName })
        return allowed(directory()) ? result : denied
      }
    }
    return denied
  }

  function visible() {
    if (!active() || !snapshot.state) return []
    const now = Date.now()
    const verified = directory()
    return snapshot.state.records
      .filter((entry) => {
        if (!entry.wire) return false
        const author = authorClaims(entry)
        if (!currentGrant(author, now) || !trusted(verified, author)) return false
        const body = readBody(entry.wire.body)
        return body && (body.v === 2 || !body.change || roster.allows(body.change))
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
        const deltas: Record[] = []
        async function append(payload: Payload) {
          if (!Number.isSafeInteger(++sequence)) throw new Error('Peer journal sequence exhausted')
          const body: Body = { ...payload, sequence }
          const text = JSON.stringify(body)
          if (encoder.encode(text).byteLength > maxBodyBytes) throw new Error('Peer edit too large')
          const packet = { certificate, body: text }
          const signature = signatureSchema.parse(await sign(proof(packet)))
          const entry = record(writer, body, { ...packet, signature })
          own.set(entry.id.toLowerCase(), entry)
          deltas.push(entry)
        }

        for (const [id, change] of pending) {
          const previous = own.get(id)
          const audience = audienceFor(change)
          if (previous && previous.audience !== audience)
            throw new Error('Peer edit audience changed')
          const before = changeOf(previous?.wire ?? null)
          if (JSON.stringify(before) !== JSON.stringify(change))
            await append({ v: 1, id: change.id, audience, change })
        }
        const withdrawals = [...own].filter(
          ([id, entry]) => !pending.has(id) && changeOf(entry.wire),
        )
        if (!deltas.length && !withdrawals.length) return { result: [] }
        if (writer.v === 2) {
          for (const audience of audienceSchema.options) {
            const group = [...own.values()].filter((entry) => entry.audience === audience)
            const live = group.filter((entry) => pending.has(entry.id.toLowerCase()))
            const retired = group.length - live.length - Number(group.some((entry) => entry.keep))
            if (retired < withdrawalBatchSize && (retired === 0 || fitsOwn([...own.values()])))
              continue
            // The author signs which older revisions remain live. A relay can
            // replace the individual withdrawals without accepting an old preview.
            const keep = new Set(live.map((entry) => entry.sequence))
            for (const entry of group)
              if (!keep.has(entry.sequence)) own.delete(entry.id.toLowerCase())
            await append({ v: 2, audience, keep: [...keep].sort((a, b) => a - b) })
          }
        }
        for (const [id, previous] of withdrawals) {
          if (own.has(id))
            await append({ v: 1, id: previous.id, audience: previous.audience, change: null })
        }
        if (!fitsOwn([...own.values()])) throw new Error('Peer journal capacity exceeded')
        const records = current.records.filter(({ author }) => author !== claims.key)
        records.push(...own.values())
        return {
          result: structuredClone(
            deltas.sort(byAuthorAndSequence).flatMap(({ wire }) => (wire ? [wire] : [])),
          ),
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
      const change = body?.v === 1 ? body.change : null
      if (
        !body ||
        !withinAudience(body.audience, claims.role) ||
        (change && !roster.allows(change))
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
        (body.v === 2 && author.v !== 2) ||
        !withinAudience(body.audience, author.role) ||
        !(await verifyProof(author, proof(wire), wire.signature))
      )
        return null
      const incoming = record(author, body, wire)
      const accepted = await merge<WireEntry | null>(null, async (current) => {
        if (
          !currentGrant(author) ||
          !trusted(current.directory, author) ||
          (change && !roster.allows(change))
        )
          return { result: null }
        const records = new Map(current.records.map((entry) => [recordKey(entry), entry]))
        const id = recordKey(incoming)
        const previous = records.get(id)
        if (
          previous &&
          (previous.sequence >= incoming.sequence || previous.audience !== incoming.audience)
        )
          return { result: null }

        if (incoming.keep) {
          for (const entry of records.values())
            if (coveredBy(incoming, entry)) records.delete(recordKey(entry))
        } else {
          const checkpoint = records.get(sourceKey(incoming) + '.' + checkpointId(body.audience))
          if (checkpoint && coveredBy(checkpoint, incoming)) return { result: null }
        }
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
      return currentGrant(author) && trusted(directory(), author) ? accepted : null
    },

    entries: () => visible().flatMap(({ wire }) => (wire ? [structuredClone(wire)] : [])),
    view: () =>
      visible().flatMap(({ author, role, sequence, wire }) => {
        if (author === claims.key || !wire) return []
        const change = changeOf(wire)
        return change ? [{ author, role, sequence, change }] : []
      }),
    async refreshTrust() {
      await merge(undefined, async () => ({ result: undefined }), available)
    },
    clear: () => forgetJournal(staff),
  }
}
