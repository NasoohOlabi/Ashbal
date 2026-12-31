import { afterEach, beforeEach, expect, test, vi } from 'vitest-runner'

import { metricsHeader, resetMetrics } from '../src/peers/metrics'
import { createCoordinator, createParticipant, maxPeers } from '../src/peers/transport'

const candidates = [
  'a=candidate:1 1 udp 2122260223 192.168.43.1 50000 typ host',
  'a=candidate:2 1 udp 2122260222 8.8.8.8 50001 typ host',
]

function description(type: 'offer' | 'answer'): RTCSessionDescriptionInit {
  return {
    type,
    sdp: [
      'm=application 9 UDP/DTLS/SCTP webrtc-datachannel',
      'a=ice-ufrag:test',
      'a=ice-pwd:syntheticpassword12345',
      `a=fingerprint:sha-256 ${Array(32).fill('AB').join(':')}`,
      `a=setup:${type === 'offer' ? 'actpass' : 'active'}`,
      'a=mid:0',
      'a=sctp-port:5000',
      ...Peer.candidates,
    ].join('\r\n'),
  }
}

class Channel {
  readyState = 'connecting'
  ordered = true
  maxPacketLifeTime = null
  maxRetransmits = null
  bufferedAmount = 0
  onopen?: (() => void) | null
  onclose?: (() => void) | null
  onerror?: (() => void) | null
  onmessage?: ((event: { data: unknown }) => void) | null
  remote?: Channel

  constructor(readonly label: string) {}

  open() {
    this.readyState = 'open'
    this.onopen?.()
  }

  close() {
    this.readyState = 'closed'
    this.onclose?.()
  }

  send(data: string) {
    this.remote?.onmessage?.({ data })
  }
}

class Peer extends EventTarget {
  static instances: Peer[] = []
  static gather = true
  static candidates = candidates
  iceGatheringState = 'new'
  iceConnectionState = 'new'
  connectionState = 'new'
  localDescription?: RTCSessionDescriptionInit
  remoteDescription?: RTCSessionDescriptionInit
  ondatachannel?: ((event: { channel: Channel }) => void) | null
  oniceconnectionstatechange?: (() => void) | null
  onconnectionstatechange?: (() => void) | null
  channel?: Channel
  applyRemote?: () => Promise<void>

  constructor(readonly configuration: RTCConfiguration) {
    super()
    Peer.instances.push(this)
  }

  createDataChannel(label: string) {
    this.channel = new Channel(label)
    return this.channel
  }

  async createOffer() {
    return description('offer')
  }

  async createAnswer() {
    return description('answer')
  }

  async setLocalDescription(localDescription: RTCSessionDescriptionInit) {
    this.localDescription = localDescription
    if (Peer.gather) this.iceGatheringState = 'complete'
  }

  async setRemoteDescription(remoteDescription: RTCSessionDescriptionInit) {
    this.remoteDescription = remoteDescription
    await this.applyRemote?.()
  }

  connect(participant: Peer) {
    const channel = this.channel!
    const remote = new Channel(channel.label)
    channel.remote = remote
    remote.remote = channel
    participant.channel = remote
    participant.ondatachannel?.({ channel: remote })
    channel.open()
    remote.open()
  }

  close() {
    this.connectionState = 'closed'
  }
}

function callbacks() {
  return { phase: vi.fn(), message: vi.fn() }
}

function readMetrics() {
  const report = metricsHeader(Date.now())['x-ashbal-metrics']
  resetMetrics()
  return JSON.parse(report ?? '{}')
}

function reviseCode(code: string, revise: (fields: unknown[]) => void) {
  const offset = code.indexOf(':') + 1
  const fields: unknown[] = JSON.parse(code.slice(offset))
  revise(fields)
  return code.slice(0, offset) + JSON.stringify(fields)
}

async function pair(
  coordinator: ReturnType<typeof createCoordinator>,
  participant: ReturnType<typeof createParticipant>,
  slot: number,
) {
  const answer = await participant.join(await coordinator.offer(slot))
  expect(answer.slot).toBe(slot)
  await coordinator.answer(slot, answer.code)
  const [hostPeer, peer] = Peer.instances.slice(-2)
  hostPeer.connect(peer)
  return [hostPeer, peer]
}

beforeEach(() => {
  Peer.instances = []
  Peer.gather = true
  Peer.candidates = candidates
  resetMetrics()
  vi.useFakeTimers()
  vi.stubGlobal('RTCPeerConnection', Peer)
})

afterEach(() => {
  vi.clearAllTimers()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

test('connects all 12 slots and attributes arrivals to their links', async () => {
  const state = callbacks()
  const coordinator = createCoordinator(state)
  const devices = Array.from({ length: maxPeers }, () => {
    const state = callbacks()
    return { state, participant: createParticipant(state) }
  })
  expect(maxPeers).toBe(12)
  await expect(coordinator.offer(0)).rejects.toThrow('Peer pairing failed')
  await expect(coordinator.offer(13)).rejects.toThrow('Peer pairing failed')
  await expect(coordinator.offer(1.5)).rejects.toThrow('Peer pairing failed')
  expect(Peer.instances).toHaveLength(0)
  for (const [index, { participant, state: device }] of devices.entries()) {
    const slot = index + 1
    const [hostPeer, peer] = await pair(coordinator, participant, slot)
    expect(hostPeer.channel?.label).toBe('ashbal-peers-1')
    expect(hostPeer.configuration.iceServers).toEqual([])
    expect(peer.remoteDescription?.sdp).toContain('a=max-message-size:8192')
    expect(peer.remoteDescription?.sdp).not.toContain('8.8.8.8')
    participant.send({ slot: 1 })
    expect(state.message).toHaveBeenLastCalledWith(slot, { slot: 1 })
    coordinator.send(slot, ['ack', slot])
    expect(device.message).toHaveBeenCalledExactlyOnceWith(['ack', slot])
    expect(device.phase.mock.calls).toEqual([
      [slot, 'pairing'],
      [slot, 'connected'],
    ])
  }
  expect(state.message).toHaveBeenCalledTimes(maxPeers)
  coordinator.close()
  for (const { participant } of devices) participant.close()
  expect(Peer.instances.every((peer) => peer.connectionState === 'closed')).toBe(true)
  expect(vi.getTimerCount()).toBe(0)
})

test('isolates the demo wire and rejects altered, stale and replayed answers', async () => {
  const coordinator = createCoordinator(callbacks())
  const participant = createParticipant(callbacks())
  const oldOffer = await coordinator.offer(1)
  await expect(participant.join(oldOffer.replace('PEERS', 'HOTSPOT'))).rejects.toThrow(
    'Peer pairing failed',
  )
  const oldAnswer = await participant.join(oldOffer)
  const offer = await coordinator.offer(1)
  expect(offer).toMatch(/^ASHBAL-PEERS-1:/)
  const answer = await participant.join(offer)

  for (const code of [
    answer.code.replace('PEERS', 'HOTSPOT'),
    oldAnswer.code,
    reviseCode(answer.code, (fields) => (fields[1] = 2)),
    reviseCode(answer.code, (fields) => {
      const transport = fields[4] as unknown[]
      transport[6] = [['1', 42, '8.8.8.8', 42000]]
    }),
  ]) {
    await expect(coordinator.answer(1, code)).rejects.toThrow('Peer pairing failed')
  }
  const [hostPeer] = Peer.instances.slice(-2)
  expect(hostPeer.remoteDescription).toBeUndefined()
  await coordinator.answer(1, answer.code)
  await expect(coordinator.answer(1, answer.code)).rejects.toThrow('Peer pairing failed')
  expect(hostPeer.remoteDescription?.type).toBe('answer')

  coordinator.close()
  participant.close()
})

test('records candidate composition once per outgoing code', async () => {
  const mdns =
    'a=candidate:3 1 udp 2122260221 01234567-abcd-4123-8123-0123456789ab.local 50002 typ host'
  const ipv6 = 'a=candidate:4 1 udp 2122260220 fe80::1 50003 typ host'
  Peer.candidates = [...candidates, candidates[0], mdns, ipv6, ipv6]
  const coordinator = createCoordinator(callbacks())
  const participant = createParticipant(callbacks())
  const offer = await coordinator.offer(1)
  Peer.candidates = [mdns, mdns]
  const answer = await participant.join(offer)
  await coordinator.answer(1, answer.code)

  expect(readMetrics()).toEqual({
    offers: 1,
    ipv4: 1,
    ipv6: 1,
    answers: 1,
    mdnsOnly: 1,
    remoteMdnsOnly: 1,
  })
  coordinator.close()
  participant.close()
})

test('counts a missing LAN candidate separately from an invalid incoming signal', async () => {
  const coordinator = createCoordinator(callbacks())
  const participant = createParticipant(callbacks())
  Peer.candidates = [candidates[1]]
  await expect(coordinator.offer(1)).rejects.toThrow('Peer pairing failed')
  expect(readMetrics()).toEqual({ noCandidate: 1, hostFiltered: 1, signalFailed: 1 })

  Peer.candidates = []
  await expect(coordinator.offer(1)).rejects.toThrow('Peer pairing failed')
  expect(readMetrics()).toEqual({ noCandidate: 1, signalFailed: 1 })

  await expect(participant.join('invalid')).rejects.toThrow('Peer pairing failed')
  expect(readMetrics()).toEqual({ signalFailed: 1 })
  coordinator.close()
  participant.close()
})

test('enforces a UTF-8 byte limit in both directions and bounds buffered sends', async () => {
  const state = callbacks()
  const coordinator = createCoordinator(state)
  const device = callbacks()
  const participant = createParticipant(device)
  const [hostPeer, peer] = await pair(coordinator, participant, 4)
  const atLimit = 'é'.repeat(4095)
  const overLimit = atLimit + 'x'
  const circular: { self?: unknown } = {}
  circular.self = circular
  resetMetrics()

  for (const value of [undefined, overLimit, circular, 1n]) {
    coordinator.send(4, value)
    participant.send(value)
  }
  hostPeer.channel?.onmessage?.({ data: JSON.stringify(overLimit) })
  peer.channel?.onmessage?.({ data: JSON.stringify(overLimit) })
  hostPeer.channel?.onmessage?.({ data: '{"malformed":' })
  peer.channel?.onmessage?.({ data: new Uint8Array([0]) })
  expect(device.message).not.toHaveBeenCalled()
  expect(state.message).not.toHaveBeenCalled()
  expect(readMetrics()).toEqual({})

  coordinator.send(4, atLimit)
  participant.send(atLimit)
  expect(device.message).toHaveBeenCalledExactlyOnceWith(atLimit)
  expect(state.message).toHaveBeenCalledExactlyOnceWith(4, atLimit)

  hostPeer.channel!.bufferedAmount = 16 * 1024 - 1
  coordinator.send(4, null)
  await vi.advanceTimersByTimeAsync(0)
  expect(state.phase).toHaveBeenLastCalledWith(4, 'failed')
  expect(hostPeer.connectionState).toBe('closed')
  expect(device.message).toHaveBeenCalledTimes(1)
  expect(readMetrics()).toEqual({ rxBytes: 16384, txBytes: 16384, channelFailed: 1 })
  coordinator.close()
  participant.close()
})

test('opens only after applying the answer and delivers early messages after connected', async () => {
  const state = callbacks()
  const coordinator = createCoordinator(state)
  const device = callbacks()
  const participant = createParticipant(device)
  const answer = await participant.join(await coordinator.offer(5))
  state.phase.mockImplementation((slot, phase) => {
    if (phase === 'connected') coordinator.send(slot, 'ready')
  })
  const [hostPeer, peer] = Peer.instances
  let applied: () => void = () => {}
  hostPeer.applyRemote = () =>
    new Promise((resolve) => {
      applied = resolve
      hostPeer.connect(peer)
      participant.send('early')
    })

  const pending = coordinator.answer(5, answer.code)
  await vi.advanceTimersByTimeAsync(0)
  expect(state.phase).toHaveBeenLastCalledWith(5, 'pairing')
  expect(state.message).not.toHaveBeenCalled()
  coordinator.send(5, 'before open')
  expect(device.message).not.toHaveBeenCalled()
  applied()
  await pending
  expect(state.phase).toHaveBeenLastCalledWith(5, 'connected')
  expect(state.message).toHaveBeenCalledExactlyOnceWith(5, 'early')
  expect(device.message).toHaveBeenCalledExactlyOnceWith('ready')
  expect(state.phase.mock.invocationCallOrder.at(-1)).toBeLessThan(
    state.message.mock.invocationCallOrder[0],
  )
  expect(readMetrics()).toMatchObject({ opened: 2, txBytes: 14, rxBytes: 14 })
  coordinator.close()
  participant.close()
})

test('closes a link that overflows its early receive queue', async () => {
  const state = callbacks()
  const coordinator = createCoordinator(state)
  const participant = createParticipant(callbacks())
  const answer = await participant.join(await coordinator.offer(5))
  const [hostPeer, peer] = Peer.instances
  hostPeer.applyRemote = async () => {
    hostPeer.connect(peer)
    for (let index = 0; index < 17; index++) participant.send(index)
  }

  await expect(coordinator.answer(5, answer.code)).rejects.toThrow('Peer pairing failed')
  expect(state.phase.mock.calls).toEqual([
    [5, 'pairing'],
    [5, 'failed'],
  ])
  expect(state.message).not.toHaveBeenCalled()
  expect(hostPeer.connectionState).toBe('closed')
  coordinator.close()
  participant.close()
})

test('aborts pending negotiation and ignores late callbacks from replaced or closed links', async () => {
  const state = callbacks()
  const coordinator = createCoordinator(state)
  const participant = createParticipant(callbacks())
  const firstAnswer = await participant.join(await coordinator.offer(5))
  const first = Peer.instances[0]
  let applied: () => void = () => {}
  first.applyRemote = () => new Promise((resolve) => (applied = resolve))
  const pending = expect(coordinator.answer(5, firstAnswer.code)).rejects.toThrow(
    'Peer pairing failed',
  )
  await vi.advanceTimersByTimeAsync(0)

  const lateOpen = first.channel?.onopen
  const lateMessage = first.channel?.onmessage
  const [replacement] = await pair(coordinator, participant, 5)
  await pending
  applied()
  lateOpen?.()
  lateMessage?.({ data: '"stale"' })
  expect(state.message).not.toHaveBeenCalled()
  expect(state.phase.mock.calls).toEqual([
    [5, 'pairing'],
    [5, 'pairing'],
    [5, 'connected'],
  ])
  expect(first.connectionState).toBe('closed')

  coordinator.remove(5)
  expect(state.phase).toHaveBeenLastCalledWith(5, 'idle')
  expect(replacement.connectionState).toBe('closed')
  const joining = participant.join(await coordinator.offer(5))
  participant.close()
  await expect(joining).rejects.toThrow('Peer pairing failed')
  await expect(participant.join(firstAnswer.code)).rejects.toThrow('Peer pairing failed')
  coordinator.close()
  await expect(coordinator.offer(5)).rejects.toThrow('Peer pairing failed')
  expect(Peer.instances.every((peer) => peer.connectionState === 'closed')).toBe(true)
  expect(vi.getTimerCount()).toBe(0)
})

test('expires gathering, unused offers and unanswered connections', async () => {
  const state = callbacks()
  const coordinator = createCoordinator(state)
  const device = callbacks()
  const participant = createParticipant(device)
  Peer.gather = false
  Peer.candidates = []
  const gathering = expect(coordinator.offer(5)).rejects.toThrow('Peer pairing failed')
  await vi.advanceTimersByTimeAsync(8000)
  await gathering
  expect(state.phase).toHaveBeenLastCalledWith(5, 'failed')

  Peer.gather = true
  Peer.candidates = candidates
  const answer = await participant.join(await coordinator.offer(6))
  await coordinator.answer(6, answer.code)
  const expiredAnswer = await participant.join(await coordinator.offer(7))
  await vi.advanceTimersByTimeAsync(20000)
  expect(state.phase).toHaveBeenLastCalledWith(6, 'failed')
  await vi.advanceTimersByTimeAsync(100000)
  expect(state.phase).toHaveBeenLastCalledWith(7, 'failed')
  expect(device.phase).toHaveBeenLastCalledWith(7, 'failed')
  await expect(coordinator.answer(7, expiredAnswer.code)).rejects.toThrow('Peer pairing failed')
  expect(readMetrics()).toEqual({ noCandidate: 1, timeout: 4, offers: 2, answers: 2, ipv4: 4 })
  expect(vi.getTimerCount()).toBe(0)
  coordinator.close()
  participant.close()
})

test('uses gathered LAN candidates when the browser has not marked gathering complete', async () => {
  Peer.gather = false
  const coordinator = createCoordinator(callbacks())
  const participant = createParticipant(callbacks())
  const [offer] = await Promise.all([coordinator.offer(1), vi.advanceTimersByTimeAsync(8000)])
  const [reply] = await Promise.all([participant.join(offer), vi.advanceTimersByTimeAsync(8000)])
  await coordinator.answer(1, reply.code)
  const [hostPeer, peer] = Peer.instances
  expect(hostPeer.remoteDescription?.sdp).toContain(candidates[0])
  expect(peer.remoteDescription?.sdp).toContain(candidates[0])
  expect(hostPeer.remoteDescription?.sdp).not.toContain('8.8.8.8')
  expect(peer.remoteDescription?.sdp).not.toContain('8.8.8.8')
  expect(readMetrics()).toEqual({ offers: 1, answers: 1, ipv4: 2 })
  coordinator.close()
  participant.close()
})

test('allows an interrupted ICE check to recover on both phones before the pairing deadline', async () => {
  const host = callbacks()
  const device = callbacks()
  const coordinator = createCoordinator(host)
  const participant = createParticipant(device)
  const answer = await participant.join(await coordinator.offer(1))
  await coordinator.answer(1, answer.code)
  const [sender, receiver] = Peer.instances
  Object.assign(sender, {
    getStats: async () => [
      { type: 'candidate-pair', requestsSent: 7, requestsReceived: 1, address: 'private' },
      { type: 'candidate-pair', requestsSent: 4, responsesReceived: 0 },
      { type: 'local-candidate', responsesReceived: 1 },
    ],
  })
  Object.assign(receiver, {
    getStats: async () => {
      throw new Error('unavailable')
    },
  })
  await vi.advanceTimersByTimeAsync(15_000)
  for (const peer of Peer.instances) {
    peer.connectionState = peer.iceConnectionState = 'disconnected'
    peer.onconnectionstatechange?.()
  }
  await vi.advanceTimersByTimeAsync(3000)
  for (const peer of Peer.instances) {
    expect(peer.connectionState).toBe('disconnected')
    peer.connectionState = peer.iceConnectionState = 'connected'
    peer.onconnectionstatechange?.()
  }
  sender.connect(receiver)
  await vi.advanceTimersByTimeAsync(10_000)
  expect(host.phase.mock.calls).toEqual([
    [1, 'pairing'],
    [1, 'connected'],
  ])
  participant.send('still here')
  expect(host.message).toHaveBeenCalledExactlyOnceWith(1, 'still here')
  const counts = readMetrics()
  expect(counts).toMatchObject({
    iceInterrupted: 2,
    iceRecovered: 2,
    opened: 2,
    iceProbed: 1,
    iceInbound: 1,
  })
  expect(counts.iceReplied).toBeUndefined()
  expect(counts.iceNoReply).toBeUndefined()
  expect(JSON.stringify(counts)).not.toContain('private')
  coordinator.close()
  participant.close()
  expect(vi.getTimerCount()).toBe(0)
})

test('samples slow ICE checks before a terminal connection failure with disconnected ICE', async () => {
  const host = callbacks()
  const coordinator = createCoordinator(host)
  const participant = createParticipant(callbacks())
  const answer = await participant.join(await coordinator.offer(1))
  await coordinator.answer(1, answer.code)
  const [sender] = Peer.instances
  Object.assign(sender, {
    getStats: async () => [{ type: 'candidate-pair', requestsSent: 20, responsesReceived: 0 }],
  })
  resetMetrics()
  await vi.advanceTimersByTimeAsync(15_000)
  sender.iceConnectionState = 'disconnected'
  sender.connectionState = 'failed'
  sender.onconnectionstatechange?.()
  expect(host.phase).toHaveBeenLastCalledWith(1, 'failed')
  expect(readMetrics()).toEqual({ iceProbed: 1, iceNoReply: 1, iceDisconnected: 1 })
  coordinator.close()
  participant.close()
  expect(vi.getTimerCount()).toBe(0)
})

test('distinguishes missing candidate pairs and unavailable reply counts from explicit zeros', async () => {
  const coordinator = createCoordinator(callbacks())
  const participant = createParticipant(callbacks())
  const answer = await participant.join(await coordinator.offer(1))
  await coordinator.answer(1, answer.code)
  const [sender, receiver] = Peer.instances
  Object.assign(sender, {
    getStats: async () => [
      { type: 'candidate-pair', requestsSent: 3, responsesReceived: 0 },
      { type: 'candidate-pair', requestsSent: 1 },
    ],
  })
  Object.assign(receiver, {
    getStats: async () => [{ type: 'local-candidate', address: 'private' }],
  })
  resetMetrics()
  await vi.advanceTimersByTimeAsync(10_000)
  expect(readMetrics()).toEqual({ iceProbed: 1, iceNoPair: 1 })
  coordinator.close()
  participant.close()
})

test('bounds disconnect recovery and cleans up interrupted links on removal', async () => {
  const host = callbacks()
  const coordinator = createCoordinator(host)
  const participant = createParticipant(callbacks())
  const [sender, receiver] = await pair(coordinator, participant, 1)
  resetMetrics()
  for (const peer of [sender, receiver]) {
    peer.connectionState = peer.iceConnectionState = 'disconnected'
    peer.onconnectionstatechange?.()
  }
  participant.close()
  await vi.advanceTimersByTimeAsync(4000)
  sender.onconnectionstatechange?.()
  expect(sender.connectionState).toBe('disconnected')
  await vi.advanceTimersByTimeAsync(1000)
  expect(sender.connectionState).toBe('closed')
  expect(host.phase).toHaveBeenLastCalledWith(1, 'failed')
  expect(readMetrics()).toEqual({ iceInterrupted: 2, iceDisconnected: 1 })
  expect(vi.getTimerCount()).toBe(0)
  coordinator.close()
})

test.each([
  ['failed', 'iceFailed'],
  ['disconnected', 'iceDisconnected'],
  ['connected', 'channelFailed'],
])('attributes a terminal link with %s ICE once', async (state, reason) => {
  const host = callbacks()
  const coordinator = createCoordinator(host)
  const participant = createParticipant(callbacks())
  const [hostPeer] = await pair(coordinator, participant, 1)
  resetMetrics()
  const iceChanged = hostPeer.oniceconnectionstatechange
  const connectionChanged = hostPeer.onconnectionstatechange
  const channelError = hostPeer.channel?.onerror
  hostPeer.iceConnectionState = state
  if (state === 'disconnected') {
    hostPeer.connectionState = state
    connectionChanged?.()
  } else if (state === 'failed') iceChanged?.()
  else channelError?.()
  iceChanged?.()
  connectionChanged?.()
  channelError?.()
  // Saved callbacks can still run after close; they must not report late ICE events.
  expect(readMetrics()).toEqual({
    [reason]: 1,
    ...(state === 'disconnected' && { iceInterrupted: 1 }),
  })
  expect(host.phase).toHaveBeenLastCalledWith(1, 'failed')
  coordinator.close()
  participant.close()
})

test('rejects a demo-labeled channel even during a valid peer negotiation', async () => {
  const coordinator = createCoordinator(callbacks())
  const device = callbacks()
  const participant = createParticipant(device)
  await participant.join(await coordinator.offer(2))
  const peer = Peer.instances.at(-1)!
  const mismatched = new Channel('ashbal-hotspot-test-1')
  peer.ondatachannel?.({ channel: mismatched })
  expect(device.phase).toHaveBeenLastCalledWith(2, 'failed')
  expect(mismatched.readyState).toBe('closed')
  expect(peer.connectionState).toBe('closed')
  coordinator.close()
  participant.close()
})
