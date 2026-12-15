import { afterEach, beforeEach, expect, test, vi } from 'vitest-runner'
import { createHost, createStation } from '../src/hotspot/peer'
import type { Card, Snapshot } from '../src/hotspot/peer'

const fingerprint = Array.from({ length: 32 }, () => 'AB').join(':')
const candidates = [
  'a=candidate:1 1 udp 2122260223 192.168.43.1 50000 typ host generation 0',
  'a=candidate:2 1 udp 2122260222 8.8.8.8 50001 typ host',
  'a=candidate:3 1 udp 1686052607 192.168.43.2 50002 typ srflx raddr 0.0.0.0 rport 0',
  'a=candidate:4 1 tcp 1518280447 192.168.43.3 9 typ host tcptype active',
  'a=candidate:5 1 udp 2122260221 d79fa592-76b7-451e-bbd8-c71b32b23ff8.local 50003 typ host',
]

function localDescription(type: 'offer' | 'answer'): RTCSessionDescriptionInit {
  return {
    type,
    sdp: [
      'v=0',
      'o=- 123 2 IN IP4 127.0.0.1',
      's=-',
      't=0 0',
      'a=group:BUNDLE 0',
      'm=application 9 UDP/DTLS/SCTP webrtc-datachannel',
      'c=IN IP4 0.0.0.0',
      'a=ice-ufrag:test',
      'a=ice-pwd:syntheticpassword12345',
      `a=fingerprint:sha-256 ${fingerprint}`,
      `a=setup:${type === 'offer' ? 'actpass' : 'active'}`,
      'a=mid:0',
      'a=sctp-port:5000',
      ...candidates,
      '',
    ].join('\r\n'),
  }
}

class FakeChannel {
  readyState = 'connecting'
  ordered = true
  maxPacketLifeTime = null
  maxRetransmits = null
  bufferedAmount = 0
  sent: string[] = []
  remote?: FakeChannel
  onopen?: (() => void) | null
  onclose?: (() => void) | null
  onmessage?: ((event: { data: unknown }) => void) | null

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
    this.sent.push(data)
    this.remote?.onmessage?.({ data })
  }
}

class FakePeer extends EventTarget {
  static instances: FakePeer[] = []
  static gatherImmediately = true
  static rejectRemote = false
  iceGatheringState = 'new'
  connectionState = 'new'
  localDescription?: RTCSessionDescriptionInit
  remoteDescription?: RTCSessionDescriptionInit
  channel?: FakeChannel
  ondatachannel?: ((event: { channel: FakeChannel }) => void) | null
  onconnectionstatechange?: (() => void) | null

  constructor(readonly configuration: RTCConfiguration) {
    super()
    FakePeer.instances.push(this)
  }

  createDataChannel(label: string) {
    this.channel = new FakeChannel(label)
    return this.channel
  }

  async createOffer() {
    return localDescription('offer')
  }

  async createAnswer() {
    return localDescription('answer')
  }

  async setLocalDescription(description: RTCSessionDescriptionInit) {
    this.localDescription = description
    this.iceGatheringState = 'gathering'
    if (FakePeer.gatherImmediately) this.finishGathering()
  }

  finishGathering() {
    this.iceGatheringState = 'complete'
    this.dispatchEvent(new Event('icegatheringstatechange'))
  }

  async setRemoteDescription(description: RTCSessionDescriptionInit) {
    if (FakePeer.rejectRemote) throw new Error('Private browser error')
    this.remoteDescription = description
  }

  connect(station: FakePeer) {
    const hostChannel = this.channel!
    const stationChannel = new FakeChannel(hostChannel.label)
    hostChannel.remote = stationChannel
    stationChannel.remote = hostChannel
    station.channel = stationChannel
    station.ondatachannel?.({ channel: stationChannel })
    stationChannel.open()
    hostChannel.open()
  }

  close() {
    this.connectionState = 'closed'
    this.onconnectionstatechange?.()
  }
}

function track() {
  const updates: Snapshot[] = []
  return {
    update: (snapshot: Snapshot) => updates.push(snapshot),
    latest: () => updates.at(-1),
  }
}

function reviseSignal(code: string, revise: (fields: unknown[]) => void) {
  const offset = code.indexOf(':') + 1
  const fields: unknown[] = JSON.parse(code.slice(offset))
  revise(fields)
  return code.slice(0, offset) + JSON.stringify(fields)
}

beforeEach(() => {
  FakePeer.instances = []
  FakePeer.gatherImmediately = true
  FakePeer.rejectRemote = false
  vi.useFakeTimers()
  vi.stubGlobal('RTCPeerConnection', FakePeer)
})

afterEach(() => {
  vi.clearAllTimers()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

test('exchanges bounded QR codes and only reconstructs private UDP host candidates', async () => {
  const host = createHost(track().update)
  const station = createStation(track().update)
  const offer = await host.offer(1)
  expect(offer).toMatch(/^ASHBAL-HOTSPOT-TEST-1:/)
  expect(new TextEncoder().encode(offer).byteLength).toBeLessThan(1400)
  const { slot, code } = await station.join(` ${offer}\n`)
  expect(slot).toBe(1)
  expect(new TextEncoder().encode(code).byteLength).toBeLessThan(1400)
  await host.answer(1, code)

  for (const peer of FakePeer.instances) {
    expect(peer.configuration.iceServers).toEqual([])
    const sdp = peer.remoteDescription?.sdp ?? ''
    expect(sdp.match(/^m=/gm)).toHaveLength(1)
    expect(sdp.match(/^a=candidate:/gm)).toHaveLength(2)
    expect(sdp).toContain('192.168.43.1')
    expect(sdp).toContain('d79fa592-76b7-451e-bbd8-c71b32b23ff8.local')
    expect(sdp).not.toMatch(/8\.8\.8\.8|srflx|tcp|generation/)
  }
  host.close()
  station.close()
})

test('rejects invalid offers before creating a peer and resets an existing station', async () => {
  const host = createHost(track().update)
  const stationState = track()
  const station = createStation(stationState.update)
  const offer = await host.offer(2)
  await station.join(offer)
  const activeStation = FakePeer.instances[1]
  const externalCandidate = reviseSignal(offer, (fields) => {
    const transport = fields[4] as unknown[]
    transport[6] = [['1', 42, '8.8.8.8', 42000]]
  })
  const injectedMid = reviseSignal(offer, (fields) => {
    const transport = fields[4] as unknown[]
    transport[3] = '0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 0'
  })

  for (const invalid of ['invalid', 'a'.repeat(1401), externalCandidate, injectedMid]) {
    await expect(station.join(invalid)).rejects.toThrow(/^Hotspot pairing failed$/)
  }
  expect(FakePeer.instances).toHaveLength(2)
  expect(activeStation.connectionState).toBe('closed')
  expect(stationState.latest()).toEqual({
    peers: { 1: 'idle', 2: 'idle', 3: 'idle' },
    cards: [],
    repeats: 0,
    last: null,
  })
  host.close()
  station.close()
})

test('rejects stale, mismatched and already-used answers without discarding the pending offer', async () => {
  const host = createHost(track().update)
  const station = createStation(track().update)
  const firstOffer = await host.offer(1)
  const firstAnswer = await station.join(firstOffer)
  const replacement = await host.offer(1)
  const answer = await station.join(replacement)
  const hostPeer = FakePeer.instances[2]

  await expect(host.answer(1, firstAnswer.code)).rejects.toThrow('Hotspot pairing failed')
  await expect(
    host.answer(
      1,
      reviseSignal(answer.code, (fields) => (fields[1] = 2)),
    ),
  ).rejects.toThrow('Hotspot pairing failed')
  await expect(host.answer(1, replacement)).rejects.toThrow('Hotspot pairing failed')
  expect(hostPeer.remoteDescription).toBeUndefined()
  await host.answer(1, answer.code)
  await expect(host.answer(1, answer.code)).rejects.toThrow('Hotspot pairing failed')
  expect(hostPeer.remoteDescription?.type).toBe('answer')
  host.close()
  station.close()
})

test('broadcasts authoritative unique cards and repeats across three slots and isolates teardown', async () => {
  const hostState = track()
  const host = createHost(hostState.update)
  const states = [track(), track(), track()]
  const stations = states.map(({ update }) => createStation(update))

  for (const slot of [1, 2, 3] as const) {
    const station = stations[slot - 1]
    const answer = await station.join(await host.offer(slot))
    await host.answer(slot, answer.code)
    const [hostPeer, stationPeer] = FakePeer.instances.slice(-2)
    hostPeer.connect(stationPeer)
    if (slot === 2) expect(states[1].latest()?.cards).toEqual(['A'])
    station.send(slot === 3 ? 'B' : 'A')
  }
  expect(hostState.latest()).toEqual({
    peers: { 1: 'connected', 2: 'connected', 3: 'connected' },
    cards: ['A', 'B'],
    repeats: 1,
    last: { card: 'B', slot: 3, duplicate: false },
  })
  for (const state of states) expect(state.latest()).toEqual(hostState.latest())

  const oldChannel = FakePeer.instances[0].channel!
  const staleMessage = oldChannel.onmessage
  stations[0].send('real-card' as Card)
  oldChannel.onmessage?.({ data: '{"type":"card","card":"C","slot":3}' })
  oldChannel.onmessage?.({ data: '{"type":"card","card":"C"}' + ' '.repeat(512) })
  FakePeer.instances[1].channel?.onmessage?.({ data: '{"type":"snapshot","snapshot":{}}' })
  expect(states[0].latest()).toEqual(hostState.latest())
  expect(hostState.latest()?.cards).toEqual(['A', 'B'])

  host.remove(1)
  staleMessage?.({ data: '{"type":"card","card":"C"}' })
  expect(hostState.latest()?.cards).toEqual(['A', 'B'])
  expect(oldChannel.readyState).toBe('closed')
  expect(states[2].latest()?.peers[1]).toBe('idle')
  FakePeer.instances[3].channel?.close()
  expect(states[1].latest()?.peers[2]).toBe('failed')
  stations[2].send('C')
  expect(states[2].latest()?.cards).toEqual(['A', 'B', 'C'])

  host.close()
  for (const station of stations) station.close()
  expect(FakePeer.instances.every(({ connectionState }) => connectionState === 'closed')).toBe(true)
  expect(vi.getTimerCount()).toBe(0)
})

test('waits for completed gathering, bounds pairing and publishes generic failures', async () => {
  const state = track()
  const host = createHost(state.update)
  const station = createStation(track().update)
  FakePeer.gatherImmediately = false
  const pendingOffer = host.offer(1)
  const timedOut = expect(pendingOffer).rejects.toThrow(/^Hotspot pairing failed$/)
  await vi.advanceTimersByTimeAsync(8000)
  await timedOut
  expect(state.latest()?.peers[1]).toBe('failed')

  const newOffer = host.offer(1)
  await vi.advanceTimersByTimeAsync(0)
  FakePeer.instances[1].finishGathering()
  FakePeer.gatherImmediately = true
  const answer = await station.join(await newOffer)
  await host.answer(1, answer.code)
  await vi.advanceTimersByTimeAsync(20000)
  expect(state.latest()?.peers[1]).toBe('failed')

  const failingOffer = await host.offer(1)
  FakePeer.rejectRemote = true
  await expect(station.join(failingOffer)).rejects.toThrow(/^Hotspot pairing failed$/)
  expect(FakePeer.instances.at(-1)?.connectionState).toBe('closed')
  host.close()
  station.close()
  expect(vi.getTimerCount()).toBe(0)
})
