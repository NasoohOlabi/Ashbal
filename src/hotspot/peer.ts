import { z } from 'zod'
import { createLocalTransport } from '../peers/signal'
import { hotspotSignal, pairingError, slotSchema } from './signal'
import type { Slot } from './signal'

export type { Phase } from '../peers/signal'
export type { Slot } from './signal'

const slots = [1, 2, 3] as const
const cardSchema = z.enum(['A', 'B', 'C'])
const phaseSchema = z.enum(['idle', 'pairing', 'connected', 'failed'])
const snapshotSchema = z
  .strictObject({
    peers: z.strictObject({ 1: phaseSchema, 2: phaseSchema, 3: phaseSchema }),
    cards: z.array(cardSchema).max(3),
    repeats: z.int().nonnegative(),
    last: z.strictObject({ card: cardSchema, slot: slotSchema, duplicate: z.boolean() }).nullable(),
  })
  .refine(({ cards, repeats, last }) => {
    if (new Set(cards).size !== cards.length) return false
    if (!last) return cards.length === 0 && repeats === 0
    return cards.includes(last.card) && (!last.duplicate || repeats > 0)
  })
const cardMessage = z.strictObject({ type: z.literal('card'), card: cardSchema })
const snapshotMessage = z.strictObject({ type: z.literal('snapshot'), snapshot: snapshotSchema })

export type Card = z.infer<typeof cardSchema>
export type Snapshot = z.infer<typeof snapshotSchema>

const { createCoordinator, createParticipant } = createLocalTransport(hotspotSignal, {
  channelLabel: 'ashbal-hotspot-test-1',
  maxMessageBytes: 512,
})

function emptySnapshot(): Snapshot {
  return { peers: { 1: 'idle', 2: 'idle', 3: 'idle' }, cards: [], repeats: 0, last: null }
}

export function createHost(update: (snapshot: Snapshot) => void) {
  let snapshot = emptySnapshot()
  let closed = false

  const { send, offer, answer, remove, close } = createCoordinator({
    phase(slot, phase) {
      snapshot.peers[slot] = phase
      publish()
    },
    message(slot, data) {
      const message = cardMessage.safeParse(data)
      if (!message.success) return
      const { card } = message.data
      const duplicate = snapshot.cards.includes(card)
      if (duplicate) snapshot.repeats++
      else snapshot.cards.push(card)
      snapshot.last = { card, slot, duplicate }
      publish()
    },
  })

  function publish() {
    update(structuredClone(snapshot))
    for (const slot of slots) send(slot, { type: 'snapshot', snapshot })
  }

  return {
    offer,
    answer,
    remove,
    close() {
      if (closed) return
      closed = true
      close()
      snapshot = emptySnapshot()
      publish()
    },
  }
}

export function createStation(update: (snapshot: Snapshot) => void) {
  let snapshot = emptySnapshot()
  let slot: Slot | undefined
  let closed = false

  const { send, join, close } = createParticipant({
    phase(currentSlot, phase) {
      slot = currentSlot
      snapshot.peers[currentSlot] = phase
      publish()
    },
    message(data) {
      const message = snapshotMessage.safeParse(data)
      if (!message.success || !slot || message.data.snapshot.peers[slot] !== 'connected') return
      snapshot = message.data.snapshot
      publish()
    },
  })

  function publish() {
    update(structuredClone(snapshot))
  }

  return {
    async join(code: string): Promise<{ slot: Slot; code: string }> {
      if (closed) throw pairingError()
      slot = undefined
      const initial = emptySnapshot()
      snapshot = initial
      try {
        return await join(code)
      } catch {
        if (!closed && !slot && snapshot === initial) publish()
        throw pairingError()
      }
    },
    send(card: Card) {
      if (cardSchema.safeParse(card).success) send({ type: 'card', card })
    },
    close() {
      if (closed) return
      closed = true
      close()
      snapshot = emptySnapshot()
      publish()
    },
  }
}
