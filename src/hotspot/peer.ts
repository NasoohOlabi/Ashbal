import { z } from 'zod'
import { pairingError, readSignal, remoteDescription, slotSchema, writeSignal } from './signal'
import type { Slot } from './signal'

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
export type Phase = z.infer<typeof phaseSchema>
export type Snapshot = z.infer<typeof snapshotSchema>

const channelLabel = 'ashbal-hotspot-test-1'
const gatherTimeout = 8000
const scanTimeout = 120000
const connectTimeout = 20000
const maxMessageLength = 512
const maxBufferedBytes = 16 * 1024

function emptySnapshot(): Snapshot {
  return { peers: { 1: 'idle', 2: 'idle', 3: 'idle' }, cards: [], repeats: 0, last: null }
}

function readMessage<T>(schema: z.ZodType<T>, data: unknown): T | undefined {
  if (typeof data !== 'string' || data.length > maxMessageLength) return
  try {
    const result = schema.safeParse(JSON.parse(data))
    if (result.success) return result.data
  } catch {
    return
  }
}

function waitForIce(connection: RTCPeerConnection, signal: AbortSignal) {
  if (signal.aborted) return Promise.reject(pairingError())
  if (connection.iceGatheringState === 'complete') return Promise.resolve()

  return new Promise<void>((resolve, reject) => {
    const timeout = setTimeout(cancel, gatherTimeout)
    signal.addEventListener('abort', cancel, { once: true })
    connection.addEventListener('icegatheringstatechange', onGatheringChange)

    function cleanup() {
      clearTimeout(timeout)
      signal.removeEventListener('abort', cancel)
      connection.removeEventListener('icegatheringstatechange', onGatheringChange)
    }

    function cancel() {
      cleanup()
      reject(pairingError())
    }

    function onGatheringChange() {
      if (connection.iceGatheringState !== 'complete') return
      cleanup()
      resolve()
    }
  })
}

type Link = ReturnType<typeof createLink>

function createLink(callbacks: {
  acceptRemoteChannel: boolean
  opened: () => void
  message: (data: unknown) => void
  failed: () => void
}) {
  const connection = new RTCPeerConnection({ iceServers: [] })
  const lifetime = new AbortController()
  let channel: RTCDataChannel | undefined
  let opened = false
  let timer = setTimeout(fail, scanTimeout)

  function close() {
    if (lifetime.signal.aborted) return
    lifetime.abort()
    clearTimeout(timer)
    connection.ondatachannel = null
    connection.onconnectionstatechange = null
    if (channel) {
      channel.onopen = null
      channel.onclose = null
      channel.onerror = null
      channel.onmessage = null
      channel.close()
    }
    connection.close()
  }

  function fail() {
    if (lifetime.signal.aborted) return
    close()
    callbacks.failed()
  }

  function open() {
    if (opened || lifetime.signal.aborted) return
    opened = true
    clearTimeout(timer)
    callbacks.opened()
  }

  function attach(next: RTCDataChannel) {
    if (channel || lifetime.signal.aborted) {
      next.close()
      return
    }
    if (
      next.label !== channelLabel ||
      !next.ordered ||
      next.maxPacketLifeTime !== null ||
      next.maxRetransmits !== null
    ) {
      next.close()
      fail()
      return
    }

    channel = next
    next.onopen = open
    next.onclose = fail
    next.onerror = fail
    next.onmessage = (event: MessageEvent<unknown>) => {
      if (opened && !lifetime.signal.aborted) callbacks.message(event.data)
    }
    if (next.readyState === 'open') open()
  }

  connection.ondatachannel = (event) => {
    if (callbacks.acceptRemoteChannel) attach(event.channel)
    else event.channel.close()
  }
  connection.onconnectionstatechange = () => {
    if (['closed', 'disconnected', 'failed'].includes(connection.connectionState)) fail()
  }

  return {
    connection,
    attach,
    close,
    fail,
    expectConnection() {
      if (opened || lifetime.signal.aborted) return
      clearTimeout(timer)
      timer = setTimeout(fail, connectTimeout)
    },
    async gather() {
      await waitForIce(connection, lifetime.signal)
      if (lifetime.signal.aborted || !connection.localDescription) throw pairingError()
      return connection.localDescription
    },
    send(message: z.infer<typeof cardMessage> | z.infer<typeof snapshotMessage>) {
      if (!channel || !opened || lifetime.signal.aborted) return
      if (channel.readyState !== 'open' || channel.bufferedAmount > maxBufferedBytes) {
        queueMicrotask(fail)
        return
      }
      try {
        channel.send(JSON.stringify(message))
      } catch {
        queueMicrotask(fail)
      }
    },
  }
}

type Pairing = { link: Link; nonce: string; waitingForAnswer: boolean }

export function createHost(update: (snapshot: Snapshot) => void) {
  let snapshot = emptySnapshot()
  let closed = false
  const pairings = new Map<Slot, Pairing>()

  function publish() {
    update(structuredClone(snapshot))
    for (const { link } of pairings.values()) link.send({ type: 'snapshot', snapshot })
  }

  function setPhase(slot: Slot, phase: Phase) {
    snapshot.peers[slot] = phase
    publish()
  }

  function discard(slot: Slot) {
    const pairing = pairings.get(slot)
    pairings.delete(slot)
    pairing?.link.close()
  }

  return {
    async offer(slot: Slot): Promise<string> {
      if (closed || !slotSchema.safeParse(slot).success) throw pairingError()
      discard(slot)
      let pairing: Pairing | undefined

      try {
        const nonce = crypto.randomUUID()
        const link = createLink({
          acceptRemoteChannel: false,
          opened: () => {
            if (pairings.get(slot) === pairing) setPhase(slot, 'connected')
          },
          message: (data) => {
            if (pairings.get(slot) !== pairing) return
            const message = readMessage(cardMessage, data)
            if (!message) return
            const { card } = message
            const duplicate = snapshot.cards.includes(card)
            if (duplicate) snapshot.repeats++
            else snapshot.cards.push(card)
            snapshot.last = { card, slot, duplicate }
            publish()
          },
          failed: () => {
            if (pairings.get(slot) !== pairing) return
            pairings.delete(slot)
            setPhase(slot, 'failed')
          },
        })
        pairing = { link, nonce, waitingForAnswer: false }
        pairings.set(slot, pairing)
        setPhase(slot, 'pairing')

        const { connection } = link
        link.attach(connection.createDataChannel(channelLabel))
        await connection.setLocalDescription(await connection.createOffer())
        const description = await link.gather()
        if (pairings.get(slot) !== pairing) throw pairingError()
        const code = writeSignal(description, slot, nonce)
        pairing.waitingForAnswer = true
        return code
      } catch {
        if (pairing) pairing.link.fail()
        else setPhase(slot, 'failed')
        throw pairingError()
      }
    },

    async answer(slot: Slot, code: string): Promise<void> {
      const pairing = pairings.get(slot)
      if (closed || !pairing?.waitingForAnswer) throw pairingError()
      const signal = readSignal(code)
      if (signal[0] !== 'answer' || signal[1] !== slot || signal[2] !== pairing.nonce) {
        throw pairingError()
      }
      pairing.waitingForAnswer = false
      pairing.link.expectConnection()
      try {
        await pairing.link.connection.setRemoteDescription(remoteDescription(signal))
        if (pairings.get(slot) !== pairing) throw pairingError()
      } catch {
        pairing.link.fail()
        throw pairingError()
      }
    },

    remove(slot: Slot) {
      if (closed || !slotSchema.safeParse(slot).success) return
      discard(slot)
      setPhase(slot, 'idle')
    },

    close() {
      if (closed) return
      closed = true
      for (const slot of slots) discard(slot)
      snapshot = emptySnapshot()
      publish()
    },
  }
}

export function createStation(update: (snapshot: Snapshot) => void) {
  let snapshot = emptySnapshot()
  let link: Link | undefined
  let closed = false

  function publish() {
    update(structuredClone(snapshot))
  }

  function reset() {
    link?.close()
    link = undefined
    snapshot = emptySnapshot()
  }

  return {
    async join(code: string): Promise<{ slot: Slot; code: string }> {
      if (closed) throw pairingError()
      reset()

      let signal: ReturnType<typeof readSignal>
      try {
        signal = readSignal(code)
        if (signal[0] !== 'offer') throw pairingError()
      } catch {
        publish()
        throw pairingError()
      }

      const [, slot, nonce] = signal
      let attempt: Link | undefined
      try {
        attempt = createLink({
          acceptRemoteChannel: true,
          opened: () => {
            if (link !== attempt) return
            snapshot.peers[slot] = 'connected'
            publish()
          },
          message: (data) => {
            if (link !== attempt) return
            const message = readMessage(snapshotMessage, data)
            if (!message || message.snapshot.peers[slot] !== 'connected') return
            snapshot = message.snapshot
            publish()
          },
          failed: () => {
            if (link !== attempt) return
            link = undefined
            snapshot.peers[slot] = 'failed'
            publish()
          },
        })
        link = attempt
        snapshot.peers[slot] = 'pairing'
        publish()

        const { connection } = attempt
        await connection.setRemoteDescription(remoteDescription(signal))
        await connection.setLocalDescription(await connection.createAnswer())
        const description = await attempt.gather()
        if (link !== attempt) throw pairingError()
        return { slot, code: writeSignal(description, slot, nonce) }
      } catch {
        if (attempt) attempt.fail()
        else {
          snapshot.peers[slot] = 'failed'
          publish()
        }
        throw pairingError()
      }
    },

    send(card: Card) {
      if (cardSchema.safeParse(card).success) link?.send({ type: 'card', card })
    },

    close() {
      if (closed) return
      closed = true
      reset()
      publish()
    },
  }
}
