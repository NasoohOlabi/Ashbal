import { z } from 'zod'
import { scheduleExpiry } from './expiry'
import {
  PeerDeniedError,
  prepareIdentity,
  type Claims,
  type Identity,
  type IdentityScope,
} from './identity'
import type { PeerActions, PeerView } from './model'
import { metric, metricsHeader, resetMetrics } from './metrics'
import { createSignalCodec } from './signal'
import { maxPeers } from './transport'

const prefix = 'ASHBAL-PEERS-1:'
const publicKey = z.string().regex(/^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$/)
const rendezvousSchema = z.object({
  host: publicKey.nullable(),
  peers: z.array(publicKey),
  inbox: z.array(z.object({ from: publicKey, code: z.string().max(1400).startsWith(prefix) })),
})
const { readSignal } = createSignalCodec(z.int().min(1).max(maxPeers), {
  prefix,
  maxMessageSize: 8192,
  errorMessage: 'Peer pairing failed',
})

const fastPoll = 1500
const idlePoll = 12_000
const connectedPoll = 20_000
const backgroundPoll = 40_000
const rendezvousLifetime = 65_000

type Mode = 'host' | 'join'
type Signal = ReturnType<typeof readSignal>
type Attempt = {
  mode: Mode
  key: string
  slot: number
  nonce?: Signal[2]
  outgoing?: string
  sent?: string
  answered?: boolean
  timer?: ReturnType<typeof setTimeout>
}

function decode(code: string | undefined) {
  if (!code) return
  try {
    return readSignal(code)
  } catch {
    return
  }
}

function supported() {
  return (
    globalThis.isSecureContext &&
    typeof window !== 'undefined' &&
    typeof document !== 'undefined' &&
    typeof indexedDB !== 'undefined' &&
    typeof globalThis.crypto?.subtle?.generateKey === 'function' &&
    typeof globalThis.crypto?.randomUUID === 'function' &&
    typeof RTCPeerConnection === 'function' &&
    typeof fetch === 'function'
  )
}

export function autoConnect({
  scope: inputScope,
  getView,
  start,
  actions,
  denied,
  expired,
}: {
  scope: IdentityScope
  getView: () => PeerView
  start: (mode: Mode, identity: Identity) => Promise<void>
  actions: PeerActions
  denied: () => void
  expired?: () => void
}) {
  const scope = { ...inputScope }
  const lifetime = new AbortController()
  const { signal } = lifetime
  const verified = new Map<number, string>()
  const retryAfter = new Map<string, { until: number; delay: number }>()
  const seenOffers = new Map<string, number>()
  const station = scope.role === 'station'
  const endpoint = station ? '/attendance-station/peers/rendezvous' : '/api/peers/rendezvous'
  let identity: Identity | undefined
  let cancelExpiry: (() => void) | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  let request: { controller: AbortController; timeout: ReturnType<typeof setTimeout> } | undefined
  let attempt: Attempt | undefined
  let roomMode: Mode | undefined
  let starting = false
  let ownsDiscovery = false
  let polling = false
  let lastPollSucceeded = false
  let pollRequested = false
  let viewQueued = false
  let offerHost: string | null = null
  let waitForOfferUntil = 0
  let measuredAt = performance.now()
  let startedAt = measuredAt
  let discoveryAt = measuredAt
  let sawHost = false
  let attempted = false
  let linked = false

  function measureLinks() {
    const now = performance.now()
    if (verified.size) metric('linkSeconds', ((now - measuredAt) * verified.size) / 1000)
    measuredAt = now
  }

  const online = () => navigator.onLine !== false
  const connected = (view: PeerView, slot: number) =>
    view.devices.some((device) => device.slot === slot && device.phase === 'connected')

  function cancelRequest() {
    if (!request) return
    clearTimeout(request.timeout)
    request.controller.abort()
    request = undefined
  }

  function close() {
    if (signal.aborted) return
    if (ownsDiscovery) resetMetrics()
    lifetime.abort()
    cancelRequest()
    clearTimeout(timer)
    cancelExpiry?.()
    clearTimeout(attempt?.timer)
  }

  function refuse() {
    close()
    denied()
  }

  function expire() {
    if (signal.aborted) return
    close()
    expired?.()
  }

  function schedule(delay: number) {
    clearTimeout(timer)
    timer = setTimeout(() => void poll(), delay)
  }

  function wake() {
    if (signal.aborted || !ownsDiscovery || !online()) return
    if (polling) pollRequested = true
    else schedule(0)
  }

  function finishAttempt(pending: Attempt, cancel: boolean) {
    clearTimeout(pending.timer)
    if (cancel) {
      if (pending.mode === 'host') actions.remove(pending.slot)
      else {
        roomMode = undefined
        actions.end()
      }
    }
    attempt = undefined
  }

  function retry(pending: Attempt, cancel: boolean) {
    const answered = pending.mode === 'host' ? pending.answered : pending.sent
    metric(answered ? 'failedAfterAnswer' : 'failedBeforeAnswer')
    metric('failedSetupMs', Math.max(1, performance.now() - startedAt))
    if (pending.mode === 'host') {
      // Cool down this unreachable device without delaying a new station.
      const delay = Math.min(180_000, (retryAfter.get(pending.key)?.delay ?? idlePoll / 2) * 2)
      retryAfter.set(pending.key, { until: Date.now() + delay, delay })
    }
    finishAttempt(pending, cancel)
  }

  function observe() {
    const view = getView()
    let updated = false
    for (const slot of verified.keys()) {
      if (!connected(view, slot)) {
        measureLinks()
        metric('dropped')
        verified.delete(slot)
        updated = true
      }
    }
    if (view.mode === 'idle' && !starting) roomMode = undefined
    const pending = attempt
    if (!pending) return updated
    if (view.mode === pending.mode && connected(view, pending.slot)) {
      measureLinks()
      verified.set(pending.slot, pending.key)
      metric('verified')
      if (!linked) {
        linked = true
        metric('firstLinks')
        metric('firstLinkMs', Math.max(1, measuredAt - discoveryAt))
      }
      metric('setupMs', measuredAt - startedAt)
      retryAfter.delete(pending.key)
      finishAttempt(pending, false)
      return true
    }
    if (
      view.mode !== pending.mode ||
      (view.pairing?.slot !== pending.slot &&
        !(pending.mode === 'join' && view.pairing?.slot === 0))
    ) {
      retry(pending, false)
      return true
    }
    const code = view.pairing.code
    if (!code || code === pending.outgoing) return updated
    const outgoing = decode(code)
    if (!outgoing || outgoing[1] !== pending.slot) return updated
    if (pending.mode === 'host') {
      if (outgoing[0] !== 'offer') return updated
      pending.nonce = outgoing[2]
    } else if (outgoing[0] !== 'answer' || outgoing[2] !== pending.nonce) return updated
    pending.outgoing = code
    return true
  }

  function changed() {
    if (!ownsDiscovery || signal.aborted || viewQueued) return
    viewQueued = true
    // Room updates can run before start, add or receive finish.
    queueMicrotask(() => {
      viewQueued = false
      if (!signal.aborted && observe()) wake()
    })
  }

  async function beginRoom(mode: Mode, ready: Identity) {
    const view = getView()
    if (view.mode === mode && roomMode === mode) return true
    if (view.mode !== 'idle' || view.busy) return false
    starting = true
    try {
      await start(mode, ready)
      if (signal.aborted || getView().mode !== mode) return false
      roomMode = mode
      return true
    } finally {
      starting = false
    }
  }

  function beginAttempt(pending: Attempt) {
    metric('attempts')
    startedAt = performance.now()
    if (!attempted) {
      attempted = true
      metric('firstAttempts')
      metric('firstAttemptMs', Math.max(1, startedAt - discoveryAt))
    }
    attempt = pending
    pending.timer = setTimeout(() => {
      if (signal.aborted || attempt !== pending) return
      observe()
      if (attempt === pending) {
        metric('expired')
        retry(pending, true)
      }
      wake()
    }, rendezvousLifetime)
  }

  async function apply(ready: Identity, { host, peers, inbox }: z.infer<typeof rendezvousSchema>) {
    const key = ready.claims.key
    const hosting = host === key && !station
    const otherPeers = new Set(peers.filter((peer) => peer !== key))
    const now = Date.now()
    for (const peer of retryAfter.keys()) if (!otherPeers.has(peer)) retryAfter.delete(peer)

    observe()
    const active = attempt
    if (station && !verified.size) {
      if (!host) metric('noHostPolls')
      else if (!sawHost) {
        sawHost = true
        metric('firstHosts')
        metric('firstHostMs', Math.max(1, performance.now() - discoveryAt))
      }
    }
    if (active?.mode === 'join' && host !== active.key) retry(active, true)
    if (active?.mode === 'host') {
      if (!hosting || !otherPeers.has(active.key)) {
        retry(active, true)
        return
      }
      if (active.sent && !active.answered) {
        const answer = inbox.find(({ from, code }) => {
          if (from !== active.key) return false
          const value = decode(code)
          return value?.[0] === 'answer' && value[1] === active.slot && value[2] === active.nonce
        })
        if (answer) {
          metric('answersReceived')
          metric('answerWaitMs', Math.max(1, performance.now() - startedAt))
          active.answered = true
          actions.receive(answer.code)
        }
      }
      const connectedKeys = new Set(verified.values())
      if (
        [...otherPeers].some(
          (peer) =>
            peer !== active.key &&
            !connectedKeys.has(peer) &&
            (retryAfter.get(peer)?.until ?? 0) <= now,
        )
      )
        metric('busyPolls')
      return
    }

    const view = getView()
    if (roomMode === 'host' && (!hosting || !otherPeers.size) && verified.size === 0) {
      roomMode = undefined
      actions.end()
    }
    if (hosting) {
      // ICE can take longer to fail than the retry delay. Preserve the order
      // of past failures so two unreachable phones cannot starve the rest.
      const deadline = (key: string) => retryAfter.get(key)?.until ?? 0
      const connectedKeys = new Set(verified.values())
      const peer = [...otherPeers]
        .filter((key) => deadline(key) <= now && !connectedKeys.has(key))
        .sort((a, b) => deadline(a) - deadline(b))[0]
      if (!peer && [...otherPeers].some((key) => !connectedKeys.has(key))) metric('cooldownPolls')
      if (
        !peer ||
        view.pairing ||
        view.devices.filter((device) => device.phase !== 'failed').length >= maxPeers
      )
        return
      if (!(await beginRoom('host', ready)) || signal.aborted) return
      const slots = getView().devices
      let slot = 1
      while (slots.some((device) => device.slot === slot && device.phase !== 'failed')) slot++
      beginAttempt({ mode: 'host', key: peer, slot })
      actions.add()
      changed()
      return
    }

    if (host === key) return
    if (host !== offerHost) {
      offerHost = host
      waitForOfferUntil = now + connectedPoll
    }
    if (!host || verified.size) return
    for (const [offer, until] of seenOffers) if (until <= now) seenOffers.delete(offer)
    // A poll drains the inbox. The host can retry before this browser has
    // abandoned its old answer. Consume the newest valid offer in this batch.
    let latest: { code: string; slot: number; nonce: string } | undefined
    for (const { from, code } of inbox) {
      if (from !== host) continue
      const offer = decode(code)
      if (offer?.[0] !== 'offer') continue
      const id = `${host}:${offer[2]}`
      if (seenOffers.has(id) || offer[2] === attempt?.nonce) continue
      seenOffers.set(id, now + rendezvousLifetime)
      latest = { code, slot: offer[1], nonce: offer[2] }
    }
    if (!latest) {
      if (station && !attempt) metric('waitingOfferPolls')
      return
    }
    if (attempt) {
      metric('offerReplaced')
      retry(attempt, true)
    }
    if (!(await beginRoom('join', ready)) || signal.aborted) return
    beginAttempt({ mode: 'join', key: host, slot: latest.slot, nonce: latest.nonce })
    actions.receive(latest.code)
    changed()
  }

  async function rendezvous(ready: Identity) {
    const pending = attempt
    const code = pending?.outgoing !== pending?.sent ? pending?.outgoing : undefined
    const body = {
      key: ready.claims.key,
      ...(station && { pairingId: scope.pairingId, date: scope.date }),
      ...(pending && code && { to: pending.key, code }),
    }
    const controller = new AbortController()
    request = { controller, timeout: setTimeout(() => controller.abort(), 8000) }
    let message: z.infer<typeof rendezvousSchema>
    measureLinks()
    // Wi-Fi can stay "online" for hours without mobile data. Hold new counts
    // after a failed request until a normal round trip succeeds again.
    const report = lastPollSucceeded ? metricsHeader(performance.now()) : {}
    lastPollSucceeded = false
    try {
      const response = await fetch(endpoint, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          ...(!station && { 'x-user-id': scope.userId }),
          ...report,
        },
        body: JSON.stringify(body),
        credentials: 'same-origin',
        mode: 'same-origin',
        cache: 'no-store',
        redirect: 'manual',
        signal: controller.signal,
      })
      if (signal.aborted || controller.signal.aborted) return
      if ([401, 403, 404, 410].includes(response.status)) return refuse()
      if (!response.ok) return metric('discoveryFailed')
      const result = rendezvousSchema.safeParse(await response.json())
      if (signal.aborted || controller.signal.aborted) return
      if (!result.success) return metric('discoveryFailed')
      metric('polls')
      lastPollSucceeded = true
      if (pending && code) pending.sent = code
      message = result.data
    } finally {
      clearTimeout(request?.timeout)
      request = undefined
    }
    await apply(ready, message)
  }

  async function poll() {
    if (signal.aborted || polling) return
    polling = true
    try {
      if (!identity) {
        const ready = await prepareIdentity(scope)
        if (signal.aborted) return
        identity = ready
        const remaining = ready.claims.expiresAt - Date.now()
        if (remaining <= 0) return close()
        cancelExpiry = scheduleExpiry(ready.claims.expiresAt, expire)
      }
      if (identity.claims.expiresAt <= Date.now()) return expire()
      if (online()) await rendezvous(identity)
    } catch (error) {
      if (!signal.aborted && error instanceof PeerDeniedError) refuse()
      else if (!signal.aborted) metric('discoveryFailed')
    } finally {
      polling = false
      const immediate = pollRequested
      pollRequested = false
      if (!signal.aborted && online()) {
        const delay =
          attempt || (!verified.size && offerHost && Date.now() < waitForOfferUntil)
            ? fastPoll
            : verified.size
              ? connectedPoll
              : document.visibilityState === 'visible'
                ? idlePoll
                : backgroundPoll
        schedule(immediate ? 0 : delay)
      }
    }
  }

  function discover() {
    discoveryAt = performance.now()
    ownsDiscovery = true
    window.addEventListener('online', wake, { signal })
    window.addEventListener(
      'offline',
      () => {
        cancelRequest()
        clearTimeout(timer)
      },
      { signal },
    )
    document.addEventListener(
      'visibilitychange',
      () => {
        if (document.visibilityState === 'visible') wake()
      },
      { signal },
    )
    schedule(0)
  }

  async function lockDiscovery(locks: LockManager) {
    const account = station ? [scope.pairingId, scope.date] : [scope.userId]
    const encoded = new TextEncoder().encode(JSON.stringify(account))
    const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', encoded))
    const lock = `ashbal-peer-rendezvous:${btoa(String.fromCharCode(...digest))}`
    if (signal.aborted) return
    await locks.request(
      lock,
      { signal },
      () =>
        new Promise<void>((release) => {
          if (signal.aborted) return release()
          signal.addEventListener('abort', () => release(), { once: true })
          discover()
        }),
    )
  }

  if (scope.role !== 'student' && supported()) {
    if (navigator.locks) void lockDiscovery(navigator.locks).catch(() => undefined)
    else discover()
  }

  return {
    changed,
    allow(slot: number, claims: Claims) {
      if (attempt?.mode === 'join') return slot === attempt.slot && claims.key === attempt.key
      if (attempt?.slot === slot) return claims.key === attempt.key
      const key = verified.get(slot)
      if (key && connected(getView(), slot)) return claims.key === key
      verified.delete(slot)
      return false
    },
    close,
  }
}
