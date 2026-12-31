import { z } from 'zod'
import type { WorkspaceChange } from '../shared/workspaceEdits'
import { NeonRequestError, request } from './neon'
import { onNetworkRecovery } from './networkRecovery'
import {
  accessJournal,
  openJournal,
  storeEdit,
  followAcceptedEdits,
  currentWriter,
  emptyJournal,
  prepareEdit,
  settleEdit,
  type EditOptions,
  type Journal,
  type WorkspaceEntry,
  type WorkspaceScope,
} from './workspaceJournal'

const confirmation = z
  .object({
    workspaceSaved: z.literal(true).optional(),
    saved: z.union([z.literal(true), z.number().int()]).optional(),
    ok: z.literal(true).optional(),
    revision: z.string().regex(/^\d+$/).optional(),
  })
  .refine((value) => value.workspaceSaved || value.ok || value.saved)

const storageError =
  'Could not save these changes on this device. Restore browser storage and try again.'

type Listener = () => void

export class WorkspaceDelivery {
  private journal: Journal = emptyJournal
  retryRead?: () => Promise<void>
  private listeners = new Set<Listener>()
  private refreshed = new Set<Listener>()
  private channel?: BroadcastChannel
  private session?: AbortController
  private database?: IDBDatabase
  private revision = 0
  private lastRead = 0
  private timer?: number
  private delay = 1000
  private flight?: Promise<void>
  private again = false
  private waiting = new Map<string, Listener>()

  constructor(readonly scope: WorkspaceScope) {}

  snapshot = () => this.journal
  subscribe = (listener: Listener) => {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }
  onDelivered = (listener: Listener) => {
    this.refreshed.add(listener)
    return () => {
      this.refreshed.delete(listener)
    }
  }

  private publish(journal: Journal, broadcast = false) {
    if (journal.version <= this.lastRead) return
    this.lastRead = journal.version
    if (broadcast && this.channel) {
      try {
        this.channel.postMessage(journal.version)
      } catch {
        // A notification failure must never turn a committed edit into a failed save.
        this.channel.close()
        this.channel = undefined
      }
    }
    const old = this.journal
    // The operation ID fixes the immutable payload. A preflight read under
    // the cross-tab lock often returns the same rows just published by Save.
    // Avoid reprojecting the entire roster on an unchanged read.
    if (
      !old.unreadable &&
      old.entries.length === journal.entries.length &&
      old.entries.every((entry, index) => {
        const next = journal.entries[index]
        return (
          entry.id === next.id &&
          entry.state === next.state &&
          entry.revision === next.revision &&
          entry.base === next.base &&
          entry.remaining.length === next.remaining.length
        )
      })
    )
      return
    this.journal = journal
    for (const listener of this.listeners) listener()
    let refresh = false
    for (const entry of old.entries) {
      if (entry.state !== 'pending') continue
      const next = journal.entries.find((item) => item.id === entry.id)
      if (next?.state === 'pending') continue
      this.waiting.get(entry.id)?.()
      refresh = true
    }
    if (refresh) for (const listener of this.refreshed) listener()
  }

  private async read(change?: (entries: WorkspaceEntry[]) => void, broadcast = false) {
    if (!this.database) throw new Error('Could not read local changes.')
    const version = ++this.revision
    const entries = await accessJournal(this.database, this.scope, change)
    this.publish({ version, entries }, broadcast)
    return entries
  }

  private async commit(change: (entries: WorkspaceEntry[]) => void) {
    await this.read(change, true)
  }

  // Capture before the GET, retire only after the validated data is on disk.
  // A read already in flight when an edit lands must never erase the overlay.
  beginRead(...keys: string[]) {
    const ids = new Set(
      this.journal.entries
        .filter(
          (item) => item.state === 'accepted' && item.remaining.some((key) => keys.includes(key)),
        )
        .map((item) => item.id),
    )
    return () => {
      if (!ids.size) return
      void this.commit((entries) => {
        for (let i = entries.length - 1; i >= 0; i--) {
          const item = entries[i]
          if (!ids.has(item.id)) continue
          item.remaining = item.remaining.filter((key) => !keys.includes(key))
          if (!item.remaining.length) entries.splice(i, 1)
        }
      }).catch(() => {})
    }
  }

  discard = (id: string) =>
    this.commit((entries) => {
      const index = entries.findIndex((item) => item.id === id && item.state === 'review')
      if (index >= 0) entries.splice(index, 1)
    })

  start(ready: Listener) {
    const session = new AbortController()
    this.session = session
    const unavailable = () => {
      if (session.signal.aborted || this.journal.unreadable) return
      this.journal = { ...this.journal, unreadable: true }
      for (const listener of this.listeners) listener()
    }
    const reload = async () => {
      try {
        if (!this.database) {
          const db = await openJournal()
          if (session.signal.aborted) {
            db.close()
            return
          }
          if (this.database) db.close()
          else this.database = db
        }
        await this.read()
        if (this.journal.entries.some((e) => e.state === 'pending')) void this.flush()
      } catch {
        // A corrupt or inaccessible journal must not accept further edits.
        if (!session.signal.aborted) {
          this.database?.close()
          this.database = undefined
          unavailable()
        }
      }
    }
    this.retryRead = reload
    const online = () => {
      if (this.journal.unreadable || !this.channel) void reload()
      else void this.flush()
    }
    const resume = () => {
      if (!document.hidden) online()
    }
    try {
      this.channel = new BroadcastChannel('ashbal-workspace-edits:' + this.scope.generation)
      this.channel.onmessage = reload
    } catch {
      // Restricted browsers can deny channels but still allow IndexedDB.
      // Refresh from disk when this tab returns to the foreground.
      this.channel = undefined
    }
    const stopRecovery = onNetworkRecovery(online)
    window.addEventListener('focus', resume)
    document.addEventListener('visibilitychange', resume)
    // IndexedDB can stall indefinitely (including behind a blocked open).
    // Let navigation recover without claiming the queue is empty or writable.
    const fallback = window.setTimeout(() => {
      unavailable()
      ready()
    }, 750)
    void reload().finally(() => {
      window.clearTimeout(fallback)
      if (!session.signal.aborted) ready()
    })
    return () => {
      session.abort()
      window.clearTimeout(fallback)
      this.retryRead = undefined
      this.database?.close()
      this.database = undefined
      this.channel?.close()
      this.channel = undefined
      window.clearTimeout(this.timer)
      stopRecovery()
      window.removeEventListener('focus', resume)
      document.removeEventListener('visibilitychange', resume)
    }
  }

  async save(change: WorkspaceChange, options?: EditOptions) {
    const account = currentWriter(this.scope)
    if (
      account.role !== 'administrator' &&
      change.path !== '/api/me/profile' &&
      change.path !== '/api/memorization/record'
    )
      throw new NeonRequestError(403)
    const item = prepareEdit(change, options)
    if (!this.database || this.journal.unreadable) throw new Error(storageError)
    followAcceptedEdits(this.journal.entries, item)
    try {
      await storeEdit(this.database, this.scope, item)
    } catch (cause) {
      currentWriter(this.scope)
      throw new Error(storageError, { cause })
    }
    try {
      await this.read(undefined, true)
    } catch {
      currentWriter(this.scope)
      // The append committed. Asking for a new submission here could create
      // a second record. Keep the saved operation visible until the next read.
      if (!this.journal.entries.some((entry) => entry.id === item.id)) {
        this.publish({ version: ++this.revision, entries: [...this.journal.entries, item] }, true)
      }
    }
    if (navigator.onLine) {
      // Let fast validation errors reach the open form. A stalled request
      // cannot hold navigation hostage or cancel a durable local save.
      await new Promise<void>((resolve) => {
        const finish = () => {
          window.clearTimeout(timer)
          this.waiting.delete(item.id)
          resolve()
        }
        const timer = window.setTimeout(finish, 120)
        this.waiting.set(item.id, finish)
        void this.flush()
      })
    }
    currentWriter(this.scope)
    const result = this.journal.entries.find((entry) => entry.id === item.id)
    if (result?.failure) {
      await this.discard(item.id)
      throw new NeonRequestError(
        result.failure.status,
        result.failure.studentNameIssue ??
          (result.failure.studentNameError
            ? { error: result.failure.studentNameError }
            : undefined),
      )
    }
    // Callers can follow this individual save while it waits for delivery.
    return result?.state === 'pending' ? item.id : undefined
  }

  flush = (): Promise<void> => {
    const session = this.session
    if (!session || session.signal.aborted || !navigator.onLine) return Promise.resolve()
    if (this.flight) {
      this.again = true
      return this.flight
    }
    window.clearTimeout(this.timer)
    const work = () => this.drain(session.signal)
    const lock = navigator.locks
    const run = lock
      ? lock.request(
          'ashbal-workspace-edits:' + this.scope.generation,
          { signal: session.signal },
          work,
        )
      : work()
    this.flight = run
      .catch(() => {
        if (session.signal.aborted) return
        this.timer = window.setTimeout(this.flush, this.delay)
        this.delay = Math.min(30000, this.delay * 2)
      })
      .finally(() => {
        this.flight = undefined
        if (this.again) {
          this.again = false
          void this.flush()
        }
      })
    return this.flight
  }

  private async drain(signal: AbortSignal) {
    while (!signal.aborted && navigator.onLine) {
      const entries = await this.read()
      const entry = entries.find((item) => item.state === 'pending')
      if (!entry || signal.aborted) return
      const { id, time, base, create, receivedOn, change } = entry
      if (entry.partialBase) {
        // A missing prerequisite cannot turn a bulk edit into an unchecked write.
        await this.commit((entries) => settleEdit(entries, id, { failure: { status: 409 } }))
        continue
      }
      const account = currentWriter(this.scope)
      const workspace = {
        id: account.id,
        role: account.role,
        expiresAt: account.expiresAt,
        create,
        receivedOn,
      }
      const edit = { id, time, base, workspace }
      try {
        const raw = await request(change.path, this.scope.userId, change.body, true, edit, signal)
        const result = confirmation.parse(raw)
        if (change.path === '/api/events/correct' && result.saved !== change.body.events.length)
          throw new Error('Unconfirmed correction')
        await this.commit((entries) => settleEdit(entries, id, { revision: result.revision }))
      } catch (error) {
        // A timeout, malformed reply or server error may follow a commit.
        // Leave the exact same request at the front for safe redelivery.
        if (
          !(error instanceof NeonRequestError) ||
          ![400, 404, 409, 410, 422].includes(error.status)
        )
          throw error
        const failure = { status: error.status, studentNameIssue: error.studentNameIssue }
        await this.commit((entries) => settleEdit(entries, id, { failure }))
      }
      this.delay = 1000
    }
  }
}
