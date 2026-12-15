import { z } from 'zod'

const maxCodeLength = 1400
const maxCandidates = 8
const encoder = new TextEncoder()
const ipv6Schema = z.ipv6()
const mdnsName = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}\.local$/i
const ipv4Schema = z.ipv4()

function localAddress(address: string) {
  if (mdnsName.test(address)) return true
  if (ipv6Schema.safeParse(address).success) return /^(?:f[cd]|fe[89ab])/i.test(address)
  if (!ipv4Schema.safeParse(address).success) return false
  const [first, second] = address.split('.').map(Number)
  return (
    first === 10 ||
    (first === 172 && second >= 16 && second <= 31) ||
    (first === 192 && second === 168) ||
    (first === 169 && second === 254)
  )
}

const portSchema = z.int().min(1).max(65535)
const candidateSchema = z.tuple([
  z.string().regex(/^[A-Za-z0-9+/]{1,32}$/),
  z.int().min(1).max(2147483647),
  z.string().max(42).refine(localAddress),
  portSchema,
])

// QR contents carry typed ICE and DTLS fields. The browser only sees SDP rebuilt from them.
const transportSchema = z.tuple([
  z.string().regex(/^[A-Za-z0-9+/]{4,256}$/),
  z.string().regex(/^[A-Za-z0-9+/]{22,256}$/),
  z.string().regex(/^[A-Fa-f0-9]{64}$/),
  z.string().regex(/^[A-Za-z0-9_-]{1,32}$/),
  portSchema,
  z.boolean(),
  z.array(candidateSchema).min(1).max(maxCandidates),
])
type Transport = z.infer<typeof transportSchema>

function readHostCandidates(lines: string[]) {
  const candidates: z.infer<typeof candidateSchema>[] = []
  for (const line of lines) {
    const match = /^a=candidate:([^ ]+) 1 udp (\d+) ([^ ]+) (\d+) typ host(?: |$)/i.exec(line)
    if (!match) continue
    const [, foundation, priority, address, port] = match
    const parsed = candidateSchema.safeParse([foundation, Number(priority), address, Number(port)])
    if (parsed.success) candidates.push(parsed.data)
    if (candidates.length === maxCandidates) break
  }
  return candidates
}

function localTransport(description: RTCSessionDescription) {
  const lines = description.sdp.split(/\r?\n/)
  const media = lines.filter((line) => line.startsWith('m='))
  if (
    media.length !== 1 ||
    !/^m=application \d+ UDP\/DTLS\/SCTP webrtc-datachannel$/.test(media[0])
  ) {
    return
  }

  const field = (name: string) => lines.find((line) => line.startsWith(name))?.slice(name.length)
  const mid = field('a=mid:')
  const fingerprint = field('a=fingerprint:sha-256 ')
  const bundle = lines.includes(`a=group:BUNDLE ${mid}`)
  return {
    setup: field('a=setup:'),
    fields: [
      field('a=ice-ufrag:'),
      field('a=ice-pwd:'),
      fingerprint?.replaceAll(':', ''),
      mid,
      Number(field('a=sctp-port:')),
      bundle,
      readHostCandidates(lines),
    ],
  }
}

export function createSignalCodec<Slot extends number>(
  slotSchema: z.ZodType<Slot>,
  {
    prefix,
    maxMessageSize,
    errorMessage,
  }: {
    prefix: string
    maxMessageSize: number
    errorMessage: string
  },
) {
  const header = [slotSchema, z.uuidv4()] as const
  const signalSchema = z.union([
    z.tuple([z.literal('offer'), ...header, z.literal('actpass'), transportSchema]),
    z.tuple([z.literal('answer'), ...header, z.enum(['active', 'passive']), transportSchema]),
  ])
  type Signal = z.infer<typeof signalSchema>

  function pairingError() {
    return new Error(errorMessage)
  }

  function readSignal(code: string): Signal {
    if (
      typeof code !== 'string' ||
      code.length > maxCodeLength ||
      encoder.encode(code).byteLength > maxCodeLength
    ) {
      throw pairingError()
    }
    const text = code.trim()
    if (!text.startsWith(prefix)) throw pairingError()

    try {
      const result = signalSchema.safeParse(JSON.parse(text.slice(prefix.length)))
      if (result.success) return result.data
    } catch {
      throw pairingError()
    }
    throw pairingError()
  }

  function writeSignal(description: RTCSessionDescription, slot: Slot, nonce: string) {
    const transport = localTransport(description)
    if (!transport) throw pairingError()
    const result = signalSchema.safeParse([
      description.type,
      slot,
      nonce,
      transport.setup,
      transport.fields,
    ])
    if (!result.success) throw pairingError()

    let code = prefix + JSON.stringify(result.data)
    const candidates = result.data[4][6]
    while (code.length > maxCodeLength && candidates.length > 1) {
      candidates.pop()
      code = prefix + JSON.stringify(result.data)
    }
    if (code.length > maxCodeLength) throw pairingError()
    return code
  }

  return {
    validSlot: (slot: Slot) => slotSchema.safeParse(slot).success,
    pairingError,
    readSignal,
    writeSignal,
    remoteDescription: (signal: Signal) => remoteDescription(signal, maxMessageSize),
  }
}

function remoteDescription(
  [type, , , setup, transport]: ['offer' | 'answer', number, string, string, Transport],
  maxMessageSize: number,
): RTCSessionDescriptionInit {
  const [ufrag, password, digest, mid, sctpPort, bundle, candidates]: Transport = transport
  const fingerprint = digest.match(/../g)?.join(':').toUpperCase()
  return {
    type,
    sdp: [
      'v=0',
      'o=- 1 1 IN IP4 127.0.0.1',
      's=-',
      't=0 0',
      ...(bundle ? [`a=group:BUNDLE ${mid}`] : []),
      'm=application 9 UDP/DTLS/SCTP webrtc-datachannel',
      'c=IN IP4 0.0.0.0',
      `a=ice-ufrag:${ufrag}`,
      `a=ice-pwd:${password}`,
      `a=fingerprint:sha-256 ${fingerprint}`,
      `a=setup:${setup}`,
      `a=mid:${mid}`,
      `a=sctp-port:${sctpPort}`,
      `a=max-message-size:${maxMessageSize}`,
      ...candidates.map(
        ([foundation, priority, address, port]) =>
          `a=candidate:${foundation} 1 udp ${priority} ${address} ${port} typ host`,
      ),
      'a=end-of-candidates',
      '',
    ].join('\r\n'),
  }
}

export type Phase = 'idle' | 'pairing' | 'connected' | 'failed'

const gatherTimeout = 8000
const scanTimeout = 120000
const connectTimeout = 20000
const maxBufferedBytes = 16 * 1024
const maxPendingMessages = 16

function waitForIce(connection: RTCPeerConnection, signal: AbortSignal, pairingError: () => Error) {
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

function createLink(
  {
    channelLabel,
    maxMessageBytes,
    pairingError,
  }: {
    channelLabel: string
    maxMessageBytes: number
    pairingError: () => Error
  },
  callbacks: {
    acceptRemoteChannel: boolean
    opened: () => void
    message: (data: unknown) => void
    failed: () => void
  },
) {
  const connection = new RTCPeerConnection({ iceServers: [] })
  const lifetime = new AbortController()
  const { signal } = lifetime
  let channel: RTCDataChannel | undefined
  let ready = false
  let opened = false
  let receiving = false
  let failing = false
  const pending: string[] = []
  let pendingBytes = 0
  let timer = setTimeout(fail, scanTimeout)

  function close() {
    if (signal.aborted) return
    lifetime.abort()
    clearTimeout(timer)
    pending.length = 0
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
    if (signal.aborted) return
    close()
    callbacks.failed()
  }

  function failSoon() {
    if (failing) return
    failing = true
    queueMicrotask(fail)
  }

  function deliver(text: string) {
    let data: unknown
    try {
      data = JSON.parse(text)
    } catch {
      return
    }
    callbacks.message(data)
  }

  function open() {
    if (!ready || opened || failing || signal.aborted || channel?.readyState !== 'open') return
    opened = true
    clearTimeout(timer)
    // A data channel can open before the browser finishes applying the pairing description.
    callbacks.opened()
    for (const text of pending) {
      if (signal.aborted || failing) break
      deliver(text)
    }
    pending.length = 0
    receiving = true
  }

  function attach(next: RTCDataChannel) {
    if (channel || signal.aborted) {
      next.close()
      return
    }
    if (
      next.label !== channelLabel ||
      !next.ordered ||
      next.maxPacketLifeTime !== null ||
      next.maxRetransmits !== null ||
      next.readyState === 'closed' ||
      next.readyState === 'closing'
    ) {
      next.close()
      fail()
      return
    }

    channel = next
    next.onopen = open
    next.onclose = fail
    next.onerror = fail
    next.onmessage = ({ data }: MessageEvent<unknown>) => {
      if (signal.aborted || failing || next.readyState !== 'open') return
      if (typeof data !== 'string' || data.length > maxMessageBytes) return
      const bytes = encoder.encode(data).byteLength
      if (bytes > maxMessageBytes) return
      if (receiving) {
        deliver(data)
        return
      }
      if (pending.length >= maxPendingMessages || pendingBytes + bytes > maxBufferedBytes) {
        failSoon()
        return
      }
      pending.push(data)
      pendingBytes += bytes
    }
    open()
  }

  connection.ondatachannel = (event) => {
    if (callbacks.acceptRemoteChannel) attach(event.channel)
    else event.channel.close()
  }
  connection.onconnectionstatechange = () => {
    if (['closed', 'disconnected', 'failed'].includes(connection.connectionState)) fail()
  }

  function checkLive() {
    if (signal.aborted) throw pairingError()
  }

  async function whileLive<T>(operation: () => Promise<T>): Promise<T> {
    checkLive()
    let cancel: () => void = () => {}
    const cancelled = new Promise<never>((_, reject) => {
      cancel = () => reject(pairingError())
      signal.addEventListener('abort', cancel, { once: true })
    })
    const running = Promise.resolve().then(() => {
      checkLive()
      return operation()
    })
    try {
      const result = await Promise.race([running, cancelled])
      checkLive()
      return result
    } finally {
      signal.removeEventListener('abort', cancel)
    }
  }

  return {
    checkLive,
    close,
    fail,
    async gather(type: 'offer' | 'answer') {
      checkLive()
      if (type === 'offer') attach(connection.createDataChannel(channelLabel))
      const description = await whileLive(() =>
        type === 'offer' ? connection.createOffer() : connection.createAnswer(),
      )
      await whileLive(() => connection.setLocalDescription(description))
      await waitForIce(connection, signal, pairingError)
      checkLive()
      if (!connection.localDescription) throw pairingError()
      return connection.localDescription
    },
    applyRemote: (description: RTCSessionDescriptionInit) =>
      whileLive(() => connection.setRemoteDescription(description)),
    expectConnection() {
      checkLive()
      clearTimeout(timer)
      timer = setTimeout(fail, connectTimeout)
    },
    allowConnection() {
      checkLive()
      ready = true
      open()
      checkLive()
    },
    send(message: unknown) {
      if (!channel || !opened || signal.aborted || failing) return
      let text: string | undefined
      try {
        text = JSON.stringify(message)
      } catch {
        return
      }
      if (signal.aborted || failing || text === undefined || text.length > maxMessageBytes) return
      const bytes = encoder.encode(text).byteLength
      if (bytes > maxMessageBytes) return
      if (channel.readyState !== 'open' || channel.bufferedAmount + bytes > maxBufferedBytes) {
        failSoon()
        return
      }
      try {
        channel.send(text)
      } catch {
        failSoon()
      }
    },
  }
}

type Link = ReturnType<typeof createLink>

export function createLocalTransport<Slot extends number>(
  codec: ReturnType<typeof createSignalCodec<Slot>>,
  limits: { channelLabel: string; maxMessageBytes: number },
) {
  const { validSlot, pairingError, readSignal, writeSignal, remoteDescription } = codec
  const options = { ...limits, pairingError }
  type PhaseCallback = (slot: Slot, phase: Phase) => void

  function createCoordinator(callbacks: {
    phase: PhaseCallback
    message: (slot: Slot, data: unknown) => void
  }) {
    let closed = false
    const pairings = new Map<Slot, { link: Link; nonce: string; waitingForAnswer: boolean }>()

    function discard(slot: Slot) {
      const pairing = pairings.get(slot)
      pairings.delete(slot)
      pairing?.link.close()
    }

    return {
      async offer(slot: Slot): Promise<string> {
        if (closed || !validSlot(slot)) throw pairingError()
        discard(slot)
        let link: Link | undefined

        try {
          const nonce = crypto.randomUUID()
          const attempt = createLink(options, {
            acceptRemoteChannel: false,
            opened: () => callbacks.phase(slot, 'connected'),
            message: (data) => callbacks.message(slot, data),
            failed: () => {
              pairings.delete(slot)
              callbacks.phase(slot, 'failed')
            },
          })
          link = attempt
          const pairing = { link, nonce, waitingForAnswer: false }
          pairings.set(slot, pairing)
          callbacks.phase(slot, 'pairing')

          const description = await link.gather('offer')
          link.checkLive()
          const code = writeSignal(description, slot, nonce)
          pairing.waitingForAnswer = true
          return code
        } catch {
          if (link) link.fail()
          else callbacks.phase(slot, 'failed')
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
        try {
          pairing.link.expectConnection()
          await pairing.link.applyRemote(remoteDescription(signal))
          pairing.link.allowConnection()
        } catch {
          pairing.link.fail()
          throw pairingError()
        }
      },

      send(slot: Slot, message: unknown) {
        pairings.get(slot)?.link.send(message)
      },

      remove(slot: Slot) {
        if (closed || !validSlot(slot)) return
        discard(slot)
        callbacks.phase(slot, 'idle')
      },

      close() {
        if (closed) return
        closed = true
        for (const slot of pairings.keys()) discard(slot)
      },
    }
  }

  function createParticipant(callbacks: {
    phase: PhaseCallback
    message: (data: unknown) => void
  }) {
    let link: Link | undefined
    let closed = false

    function discard() {
      link?.close()
      link = undefined
    }

    return {
      async join(code: string): Promise<{ slot: Slot; code: string }> {
        if (closed) throw pairingError()
        discard()
        const signal = readSignal(code)
        if (signal[0] !== 'offer') throw pairingError()
        const [, slot, nonce] = signal
        let attempt: Link | undefined
        try {
          attempt = createLink(options, {
            acceptRemoteChannel: true,
            opened: () => callbacks.phase(slot, 'connected'),
            message: callbacks.message,
            failed: () => {
              link = undefined
              callbacks.phase(slot, 'failed')
            },
          })
          link = attempt
          callbacks.phase(slot, 'pairing')
          await attempt.applyRemote(remoteDescription(signal))
          const description = await attempt.gather('answer')
          attempt.checkLive()
          const answer = writeSignal(description, slot, nonce)
          attempt.allowConnection()
          return { slot, code: answer }
        } catch {
          if (attempt) attempt.fail()
          else callbacks.phase(slot, 'failed')
          throw pairingError()
        }
      },

      send(message: unknown) {
        link?.send(message)
      },

      close() {
        if (closed) return
        closed = true
        discard()
      },
    }
  }

  return { createCoordinator, createParticipant }
}
