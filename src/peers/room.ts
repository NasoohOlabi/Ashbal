import { connectChannel } from './channel'
import { scheduleExpiry } from './expiry'
import { permitsStaff, type Claims, type Identity } from './identity'
import type { PeerView } from './model'
import { metric } from './metrics'
import { createCoordinator, createParticipant, maxPeers, type Phase } from './transport'

type Attempt = {
  slot: number
  offer?: string
  answer?: string
  opened?: boolean
  early: unknown[]
  channel?: ReturnType<typeof connectChannel>
  claims?: Claims
  cancelExpiry?: () => void
}

function canHost(role: Claims['role']) {
  return role === 'administrator' || role === 'teacher'
}

export function createRoom({
  identity,
  hosting,
  update,
  allow,
  connected,
  receive,
  ended,
}: {
  identity: Identity
  hosting: boolean
  update: (state: Pick<PeerView, 'pairing' | 'devices' | 'busy' | 'issue'>) => void
  allow?: (slot: number, claims: Claims) => boolean
  connected: (slot: number, claims: Claims) => void
  receive: (slot: number, claims: Claims, message: unknown) => Promise<void>
  ended: (issue?: PeerView['issue']) => void
}) {
  // An undefined entry is a failed slot that can be used again.
  const slots = new Map<number, Attempt | undefined>()
  const joining: Attempt | undefined = hosting ? undefined : { slot: 0, early: [] }
  if (joining) slots.set(joining.slot, joining)
  let pairing = joining
  let closed = hosting && !canHost(identity.claims.role)
  let issue: PeerView['issue'] = closed ? 'authorization' : undefined
  let cancelExpiry: (() => void) | undefined

  const coordinator =
    hosting && !closed
      ? createCoordinator({
          phase: (slot, phase) => transportPhase(slots.get(slot), phase),
          message: (slot, value) => transportMessage(slots.get(slot), value),
        })
      : undefined
  const participant = joining
    ? createParticipant({
        phase: (_, phase) => transportPhase(joining, phase),
        message: (value) => transportMessage(joining, value),
      })
    : undefined

  function show() {
    const code = hosting ? pairing?.offer : pairing?.answer
    update({
      pairing: pairing && { slot: pairing.slot, ...(code ? { code } : {}) },
      devices: [...slots]
        .sort(([a], [b]) => a - b)
        .flatMap<PeerView['devices'][number]>(([slot, attempt]) => {
          if (slot === 0) return []
          if (!attempt) return [{ slot, phase: 'failed' }]
          if (!attempt.claims) return [{ slot, phase: 'pairing' }]
          return [{ slot, phase: 'connected', role: attempt.claims.role }]
        }),
      busy: Boolean(
        pairing && (hosting ? !pairing.offer || pairing.answer : pairing.offer && !code),
      ),
      issue,
    })
  }

  function dispose(attempt: Attempt) {
    attempt.cancelExpiry?.()
    attempt.channel?.close()
    attempt.early.length = 0
  }

  function close() {
    if (closed) return
    closed = true
    cancelExpiry?.()
    for (const attempt of slots.values()) if (attempt) dispose(attempt)
    slots.clear()
    pairing = undefined
    coordinator?.close()
    participant?.close()
  }

  function finish(reason?: PeerView['issue']) {
    if (closed) return
    close()
    ended(reason)
  }

  function active() {
    if (!closed && identity.claims.expiresAt <= Date.now()) finish('expired')
    return !closed
  }

  function live(attempt: Attempt) {
    return !closed && slots.get(attempt.slot) === attempt
  }

  function drop(attempt: Attempt, reason?: PeerView['issue']) {
    if (!live(attempt)) return
    if (reason && attempt.opened && !attempt.claims) metric('proofFailed')
    if (!hosting) return finish(reason)
    if (pairing === attempt) pairing = undefined
    if (reason) slots.set(attempt.slot, undefined)
    else slots.delete(attempt.slot)
    dispose(attempt)
    coordinator?.remove(attempt.slot)
    issue = reason
    show()
  }

  function trusted(claims: Claims) {
    if (claims.v !== identity.claims.v) return false
    if (!canHost(claims.role)) return true
    if (claims.v === 2 && canHost(identity.claims.role) && !identity.directory) return false
    return permitsStaff(identity.directory, claims)
  }

  function verified(attempt: Attempt) {
    if (!live(attempt) || !active() || !attempt.claims) return
    if (attempt.claims.expiresAt <= Date.now()) {
      drop(attempt, 'expired')
      return
    }
    if (!trusted(attempt.claims)) {
      drop(attempt, 'authorization')
      return
    }
    return attempt.claims
  }

  function openChannel(attempt: Attempt) {
    if (
      !live(attempt) ||
      !active() ||
      !attempt.opened ||
      !attempt.offer ||
      !attempt.answer ||
      attempt.channel
    )
      return
    let channel: ReturnType<typeof connectChannel>
    try {
      channel = connectChannel({
        identity,
        hosting,
        offer: attempt.offer,
        answer: attempt.answer,
        send: (value) => {
          if (!live(attempt) || !active()) return
          if (coordinator) coordinator.send(attempt.slot, value)
          else participant?.send(value)
        },
        ready: (claims) => {
          if (!live(attempt) || !active() || attempt.claims) return
          const now = Date.now()
          if (claims.expiresAt <= now) return drop(attempt, 'expired')
          if (!trusted(claims)) return drop(attempt, 'authorization')
          if (
            (allow && !allow(attempt.slot, claims)) ||
            (!hosting && !canHost(claims.role)) ||
            claims.key === identity.claims.key ||
            [...slots.values()].some(
              (other) => other?.claims?.key === claims.key && other.claims.expiresAt > now,
            )
          ) {
            return drop(attempt, 'pairing')
          }
          attempt.claims = claims
          attempt.cancelExpiry = scheduleExpiry(claims.expiresAt, () => drop(attempt, 'expired'))
          if (pairing === attempt) pairing = undefined
          issue = undefined
          show()
          if (verified(attempt)) connected(attempt.slot, claims)
        },
        receive: async (_, message) => {
          const claims = verified(attempt)
          if (claims) await receive(attempt.slot, claims, message)
        },
        failed: () => drop(attempt, 'pairing'),
      })
    } catch {
      drop(attempt, 'pairing')
      return
    }
    if (!live(attempt)) return channel.close()
    attempt.channel = channel
    for (const value of attempt.early) channel.handle(value)
    attempt.early.length = 0
  }

  function transportPhase(attempt: Attempt | undefined, phase: Phase) {
    if (!attempt || !live(attempt)) return
    if (phase === 'failed') return drop(attempt, 'pairing')
    if (phase !== 'connected') return
    attempt.opened = true
    openChannel(attempt)
  }

  function transportMessage(attempt: Attempt | undefined, value: unknown) {
    if (!attempt || !live(attempt) || !attempt.opened) return
    if (attempt.channel) return attempt.channel.handle(value)
    // The participant can receive a proof before join() returns its answer code.
    if (attempt.early.length >= 16) return drop(attempt, 'pairing')
    attempt.early.push(value)
  }

  function add() {
    if (!coordinator || !active() || pairing) return
    let slot = 1
    while (slot <= maxPeers && slots.get(slot)) slot++
    if (slot > maxPeers) return
    const attempt: Attempt = { slot, early: [] }
    slots.set(slot, attempt)
    pairing = attempt
    issue = undefined
    show()
    if (!live(attempt)) return
    void coordinator.offer(slot).then(
      (offer) => {
        if (!live(attempt)) return
        attempt.offer = offer.trim()
        show()
      },
      () => drop(attempt, 'pairing'),
    )
  }

  function receiveCode(input: string) {
    const attempt = pairing
    if (!attempt || !active()) return
    const code = input.trim()
    if (!code) return
    if (coordinator) {
      if (!attempt.offer || attempt.answer) return
      attempt.answer = code
      issue = undefined
      show()
      if (!live(attempt)) return
      void coordinator.answer(attempt.slot, code).catch(() => {
        if (!live(attempt)) return
        if (attempt.opened) return drop(attempt, 'pairing')
        // A mismatched reply leaves the current offer usable for another scan.
        attempt.answer = undefined
        issue = 'pairing'
        show()
      })
    } else if (participant && !attempt.offer) {
      attempt.offer = code
      show()
      if (!live(attempt)) return
      void participant.join(code).then(
        (answer) => {
          if (!live(attempt)) return
          slots.delete(attempt.slot)
          attempt.slot = answer.slot
          attempt.answer = answer.code.trim()
          slots.set(attempt.slot, attempt)
          show()
          openChannel(attempt)
        },
        () => drop(attempt, 'pairing'),
      )
    }
  }

  if (!closed) cancelExpiry = scheduleExpiry(identity.claims.expiresAt, () => finish('expired'))
  show()

  return {
    add,
    receive: receiveCode,
    remove(slot: number) {
      if (!active()) return
      const attempt = slots.get(slot)
      if (attempt) drop(attempt)
      else if (slots.delete(slot)) {
        issue = undefined
        show()
      }
    },
    close,
    send(slot: number, value: unknown) {
      const attempt = slots.get(slot)
      if (attempt && verified(attempt)) attempt.channel?.publish(value)
    },
    peers() {
      for (const attempt of slots.values()) if (attempt) verified(attempt)
      const peers = new Map<number, Claims>()
      for (const [slot, attempt] of slots) if (attempt?.claims) peers.set(slot, attempt.claims)
      return peers
    },
  }
}

export type Room = ReturnType<typeof createRoom>
