import { z } from 'zod'
import { subscribeGradeQueue } from '../gradeSync'
import { rosterCachedEvent, snapshotKey, subscribeOfflineQueue } from '../offlineAttendanceStore'
import { grantChangeEvent, grantStorageKey, localGrant } from '../offlineAccess'
import { autoConnect } from './automatic'
import { onServerChange, requestPeerRefresh } from '../syncStream'
import { readChanges, readRoster } from './changes'
import {
  forgetIdentity,
  PeerDeniedError,
  prepareIdentity,
  type Claims,
  type Identity,
  type IdentityScope,
} from './identity'
import { canShare, forgetJournal, openJournal, type WireEntry } from './journal'
import { idleView, type PeerActions, type PeerView, type ScanTotal } from './model'
import { createRoom, type Room } from './room'
import {
  acceptsTotal,
  scanCounter,
  scanKey,
  scanMessage,
  scanSchema,
  saltSchema,
  totalSchema,
  type Capture,
} from './scans'

const messageSchema = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('edit'), entry: z.unknown() }),
  z.strictObject({ type: z.literal('refresh') }),
  scanSchema,
  saltSchema,
  totalSchema,
])
function staff(role: Claims['role']) {
  return role === 'teacher' || role === 'administrator'
}

export function forgetPeers(scope: IdentityScope) {
  return Promise.allSettled([forgetIdentity(scope), forgetJournal(scope)])
}

export function createNetwork(scope: IdentityScope, render: (view: PeerView) => void) {
  let view = idleView(scope.role)
  let automatic: ReturnType<typeof autoConnect> | undefined
  let mayDiscover = true
  let current: AbortController | undefined
  let room: Room | undefined
  let pending: readonly Capture[] = []
  let publishScans: (() => void) | undefined
  const update = (patch: Partial<PeerView>) => {
    view = { ...view, ...patch }
    render(view)
    automatic?.changed()
  }

  function stop(issue?: PeerView['issue']) {
    current?.abort()
    current = undefined
    room?.close()
    room = undefined
    publishScans = undefined
    view = { ...idleView(scope.role), issue }
    render(view)
    automatic?.changed()
  }

  async function begin(mode: 'host' | 'join', prepared?: Identity) {
    if (current || (mode === 'host' && !staff(scope.role))) return
    const operation = new AbortController()
    const { signal } = operation
    current = operation
    update({ busy: true, issue: undefined })
    const hosting = mode === 'host'
    const fail = (error: unknown, issue: PeerView['issue']) => {
      if (signal.aborted) return
      if (error instanceof PeerDeniedError) {
        stop('authorization')
        void forgetPeers(scope)
      } else stop(issue)
    }
    const checkGrant = () => {
      if (scope.role === 'station' || signal.aborted) return
      const grant = localGrant(scope.userId)
      if (
        !grant ||
        grant.generation !== scope.generation ||
        grant.account.role !== scope.role ||
        grant.account.canWrite !== scope.canWrite
      )
        fail(new PeerDeniedError(), 'authorization')
    }
    window.addEventListener(grantChangeEvent, checkGrant, { signal })
    window.addEventListener(
      'storage',
      (e) => {
        if (!e.key || e.key === grantStorageKey) checkGrant()
      },
      { signal },
    )
    window.addEventListener('pagehide', () => stop(), { signal })
    let issue: PeerView['issue'] = 'unavailable'
    try {
      const identity = prepared ?? (await prepareIdentity(scope))
      if (signal.aborted) return
      const { claims } = identity
      issue = 'notebook'
      const roster = await readRoster(scope)
      if (signal.aborted) return
      const journal = roster ? await openJournal(scope, identity, roster) : undefined
      if (signal.aborted) return
      const refreshRows = () => {
        if (journal && !signal.aborted) update({ updates: journal.view() })
      }
      const broadcast = (entry: WireEntry, skip?: number) => {
        if (signal.aborted || !room) return
        for (const [slot, remote] of room.peers()) {
          if (slot !== skip && canShare(entry, remote.role))
            room.send(slot, { type: 'edit', entry })
        }
      }
      if (journal && roster) {
        let writing = Promise.resolve()
        const sync = () => {
          writing = writing
            .then(async () => {
              if (signal.aborted) return
              const changes = await readChanges(scope, roster)
              if (signal.aborted) return
              for (const entry of await journal.sync(changes)) broadcast(entry)
            })
            .catch((error) => fail(error, 'notebook'))
          return writing
        }
        const unsubscribe = subscribeOfflineQueue(() => void sync())
        const grades = subscribeGradeQueue(() => void sync())
        if (scope.role !== 'station') {
          window.addEventListener(
            rosterCachedEvent,
            (event) => {
              if (!(event instanceof CustomEvent) || event.detail !== snapshotKey(scope.userId))
                return
              writing = writing
                .then(async () => {
                  if (signal.aborted) return
                  const next = await readRoster(scope)
                  if (signal.aborted || !next) return
                  Object.assign(roster, next)
                  refreshRows()
                })
                .catch((error) => fail(error, 'notebook'))
              void sync()
            },
            { signal },
          )
        }
        signal.addEventListener('abort', () => {
          unsubscribe()
          grades()
        })
        await sync()
        if (signal.aborted) return
      }

      const counter = scanCounter()
      function setTotal(total: ScanTotal) {
        const others = view.totals.filter(
          (row) => row.courseId !== total.courseId || row.date !== total.date,
        )
        if (others.length >= 64) throw new Error('Station group limit')
        update({ totals: [...others, total] })
      }
      let lastRefresh = 0
      if (scope.role !== 'station' && staff(scope.role)) {
        const off = onServerChange((userId) => {
          if (userId !== scope.userId || !room || signal.aborted) return
          for (const [slot, peer] of room.peers())
            if (peer.role !== 'station') room.send(slot, { type: 'refresh' })
        })
        signal.addEventListener('abort', off)
      }

      issue = 'pairing'
      update({
        mode,
        automatic: Boolean(prepared),
        busy: false,
        expiresAt: claims.expiresAt,
        roster,
        updates: journal?.view() ?? [],
      })
      room = createRoom({
        identity,
        hosting,
        allow: (slot, remote) => automatic?.allow(slot, remote) ?? true,
        update: (state) => {
          if (!signal.aborted) update(state)
        },
        ended: (problem) => {
          if (!signal.aborted) stop(problem)
        },
        connected(slot, remote) {
          if (!room || signal.aborted) return
          if (remote.role === 'station')
            room.send(slot, { type: 'salt', salt: counter.salt(remote) })
          if (hosting)
            for (const total of view.totals) {
              if (acceptsTotal(remote, total)) room.send(slot, { type: 'total', ...total })
            }
          if (journal && staff(remote.role)) {
            for (const entry of journal.entries()) {
              if (canShare(entry, remote.role)) room.send(slot, { type: 'edit', entry })
            }
          }
        },
        async receive(slot, remote, value) {
          if (!room || signal.aborted) return
          checkGrant()
          if (signal.aborted) return
          const message = messageSchema.parse(value)
          if (message.type === 'refresh' && staff(remote.role) && scope.role !== 'station') {
            if (Date.now() - lastRefresh >= 2000) {
              lastRefresh = Date.now()
              requestPeerRefresh(scope.userId)
              if (hosting)
                for (const [id, peer] of room.peers()) {
                  if (id !== slot && peer.role !== 'station') room.send(id, message)
                }
            }
            return
          }
          if (message.type === 'edit' && staff(remote.role) && journal) {
            const entry = await journal.receive(message.entry)
            if (entry && !signal.aborted) {
              refreshRows()
              if (hosting) broadcast(entry, slot)
            }
            return
          }
          if (hosting && message.type === 'scan' && remote.role === 'station') {
            const total = counter.record(remote, message)
            if (total) {
              setTotal(total)
              for (const [id, peer] of room.peers()) {
                if (acceptsTotal(peer, total)) room.send(id, { type: 'total', ...total })
              }
            }
            return
          }
          if (!hosting && message.type === 'total' && acceptsTotal(claims, message)) {
            const { courseId, date, unique, repeats } = message
            setTotal({ courseId, date, unique, repeats })
            return
          }
          if (!hosting && message.type === 'salt' && scope.role === 'station' && !publishScans) {
            const key = await scanKey(message.salt)
            if (signal.aborted) return
            let lastSequence = 0
            let publishing = Promise.resolve()
            publishScans = () => {
              for (const scan of pending) {
                if (
                  scan.pairingId !== scope.pairingId ||
                  scan.date !== scope.date ||
                  scan.sequence <= lastSequence
                )
                  continue
                lastSequence = scan.sequence
                publishing = publishing
                  .then(async () => {
                    if (signal.aborted) return
                    const packet = await scanMessage(key, scan)
                    if (!signal.aborted) room?.send(slot, packet)
                  })
                  .catch((error) => fail(error, 'pairing'))
              }
            }
            publishScans()
            return
          }
          throw new Error('Unexpected peer message')
        },
      })

      let checking = false
      const check = async () => {
        checkGrant()
        if (signal.aborted) return
        if (Date.now() >= claims.expiresAt) return stop('expired')
        refreshRows()
        if (checking || !navigator.onLine) return
        checking = true
        try {
          const next = await prepareIdentity(scope, false, true)
          if (
            next.issuer !== identity.issuer ||
            next.claims.key !== claims.key ||
            next.claims.courseId !== claims.courseId ||
            next.claims.expiresAt < claims.expiresAt - 1000
          )
            throw new PeerDeniedError()
        } catch (error) {
          fail(error, 'unavailable')
        } finally {
          checking = false
        }
      }
      const expiry = window.setTimeout(
        () => stop('expired'),
        Math.max(0, claims.expiresAt - Date.now()),
      )
      const timer = window.setInterval(() => void check(), 60_000)
      signal.addEventListener('abort', () => {
        clearTimeout(expiry)
        clearInterval(timer)
      })
      window.addEventListener('online', () => void check(), { signal })
      document.addEventListener(
        'visibilitychange',
        () => {
          if (document.visibilityState === 'visible') void check()
        },
        { signal },
      )
    } catch (error) {
      fail(error, issue)
    }
  }

  const actions: PeerActions = {
    start: (mode) => void begin(mode),
    add: () => room?.add(),
    receive: (code) => room?.receive(code),
    remove: (slot) => room?.remove(slot),
    end: () => stop(),
  }
  function manual() {
    mayDiscover = false
    automatic?.manual()
    if (view.automatic) update({ automatic: false })
  }
  function close() {
    mayDiscover = false
    automatic?.close()
    automatic = undefined
    stop()
  }
  function discover() {
    if (!mayDiscover || automatic || current || scope.role === 'student') return
    automatic = autoConnect({
      scope,
      getView: () => view,
      start: begin,
      actions,
      expired() {
        automatic = undefined
        stop('expired')
        discover()
      },
      denied() {
        automatic?.close()
        automatic = undefined
        stop('authorization')
        void forgetPeers(scope)
      },
    })
  }
  return {
    discover,
    close,
    actions: {
      start(mode) {
        manual()
        actions.start(mode)
      },
      add() {
        manual()
        actions.add()
      },
      remove(slot) {
        manual()
        actions.remove(slot)
      },
      receive(code) {
        manual()
        actions.receive(code)
      },
      end: close,
    } satisfies PeerActions,
    scans(scans: readonly Capture[]) {
      pending = scans
      publishScans?.()
    },
  }
}
