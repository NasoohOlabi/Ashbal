import { afterEach, beforeEach, expect, test, vi } from 'vitest-runner'
import { noExpiry, type Claims, type Identity } from '../src/peers/identity'
import { schedulePeerExpiry as scheduleExpiry } from '@nasooholabi/sanad-core/peer'
import type { PeerView } from '../src/peers/model'

vi.doMock(import('../src/peers/transport'), async (original) => ({
  ...(await original()),
  createCoordinator: vi.fn(),
  createParticipant: vi.fn(),
}))
vi.doMock(import('../src/peers/channel'), async (original) => ({
  ...(await original()),
  connectChannel: vi.fn(),
}))

const { connectChannel } = await import('../src/peers/channel')
const { createRoom } = await import('../src/peers/room')
const { createCoordinator, createParticipant, maxPeers } = await import('../src/peers/transport')

const coordinator = {
  offer: vi.fn<(slot: number) => Promise<string>>(),
  answer: vi.fn<(slot: number, code: string) => Promise<void>>(),
  send: vi.fn(),
  remove: vi.fn(),
  close: vi.fn(),
}
const participant = {
  join: vi.fn<(code: string) => Promise<{ slot: number; code: string }>>(),
  send: vi.fn(),
  close: vi.fn(),
}

function claims(
  key: string,
  role: Claims['role'] = 'teacher',
  expiresAt = Date.now() + 60_000,
): Claims {
  return { v: 1, key, role, expiresAt, canWrite: false, courseId: null, date: null }
}

function setup(hosting = true, local = claims('local'), directory?: Identity['directory']) {
  const callbacks = {
    update: vi.fn<(state: Pick<PeerView, 'pairing' | 'devices' | 'busy' | 'issue'>) => void>(),
    connected: vi.fn(),
    receive: vi.fn(async () => {}),
    ended: vi.fn(),
  }
  const room = createRoom({
    hosting,
    identity: {
      claims: local,
      directory,
      issuer: 'issuer',
      certificate: { certificate: 'certificate', signature: 'signature' },
      sign: vi.fn(async () => 'proof'),
    },
    ...callbacks,
  })
  return { ...callbacks, room, view: () => callbacks.update.mock.lastCall![0] }
}

function connection() {
  const mock = vi.mocked(connectChannel).mock
  return {
    ...mock.lastCall![0],
    channel: mock.results.at(-1)!.value as ReturnType<typeof connectChannel>,
  }
}

function hostLink() {
  return vi.mocked(createCoordinator).mock.lastCall![0]
}

function joinLink() {
  return vi.mocked(createParticipant).mock.lastCall![0]
}

async function offer(room: ReturnType<typeof createRoom>) {
  room.add()
  await vi.advanceTimersByTimeAsync(0)
  return coordinator.offer.mock.lastCall![0]
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.resetAllMocks()
  vi.mocked(createCoordinator).mockReturnValue(coordinator)
  vi.mocked(createParticipant).mockReturnValue(participant)
  vi.mocked(connectChannel).mockImplementation(() => ({
    handle: vi.fn(),
    publish: vi.fn(),
    close: vi.fn(),
  }))
  coordinator.offer.mockImplementation(async (slot) => ` offer-${slot} `)
  coordinator.answer.mockResolvedValue(undefined)
  participant.join.mockResolvedValue({ slot: 7, code: ' answer-7 ' })
})

afterEach(() => {
  vi.clearAllTimers()
  vi.useRealTimers()
})

test('only teachers and administrators can open a coordinator', () => {
  for (const role of ['student', 'station'] as const) {
    const { room, view } = setup(true, claims('local', role))
    expect(view()).toMatchObject({ issue: 'authorization', busy: false, devices: [] })
    room.add()
    room.receive('offer')
    room.close()
  }
  expect(createCoordinator).not.toHaveBeenCalled()
  expect(createParticipant).not.toHaveBeenCalled()
  const { room } = setup(true, claims('local', 'administrator'))
  expect(createCoordinator).toHaveBeenCalledTimes(1)
  room.close()
})

test('long grant timers stay armed across the browser timer limit and can be cancelled', async () => {
  const expire = vi.fn()
  const day = 86_400_000
  const cancel = scheduleExpiry(Date.now() + 30 * day, expire)
  scheduleExpiry(Date.now() + 34 * day, expire)
  scheduleExpiry(noExpiry, expire)
  expect(vi.getTimerCount()).toBe(2)
  await vi.advanceTimersByTimeAsync(29 * day)
  expect(expire).not.toHaveBeenCalled()
  cancel()
  await vi.advanceTimersByTimeAsync(5 * day)
  expect(expire).toHaveBeenCalledTimes(1)
  expect(vi.getTimerCount()).toBe(0)
})

test('an all-day link rechecks authorization before sending to a removed staff member', async () => {
  const members = new Set(['local-grant', 'teacher-grant'])
  const durable = (key: string, member: string): Claims => ({
    ...claims(key, 'teacher', noExpiry),
    v: 2,
    member,
  })
  const { room, view, ended } = setup(true, durable('local', 'local-grant'), {
    issuedAt: Date.now(),
    members,
  })
  const slot = await offer(room)
  room.receive('answer-1')
  hostLink().phase(slot, 'connected')
  const remote = connection()
  remote.ready(durable('teacher', 'teacher-grant'))
  await vi.advanceTimersByTimeAsync(3 * 86_400_000)
  room.send(slot, 'before')
  expect(remote.channel.publish).toHaveBeenCalledExactlyOnceWith('before')
  members.delete('teacher-grant')
  room.send(slot, 'after')
  expect(remote.channel.publish).toHaveBeenCalledTimes(1)
  expect(remote.channel.close).toHaveBeenCalledOnce()
  expect(view().issue).toBe('authorization')
  expect(ended).not.toHaveBeenCalled()
  room.close()
})

test('shows a host offer and exposes the slot only after peer proof', async () => {
  const { room, view, connected, receive } = setup()
  expect(view()).toEqual({ busy: false, devices: [], pairing: undefined, issue: undefined })
  const slot = await offer(room)
  expect(view()).toMatchObject({ pairing: { slot, code: 'offer-1' }, busy: false })

  const link = hostLink()
  coordinator.answer.mockImplementation(async (slot) => link.phase(slot, 'connected'))
  room.receive('  answer-1\r\n')
  expect(coordinator.answer).toHaveBeenCalledExactlyOnceWith(slot, 'answer-1')
  const handshake = connection()
  expect(handshake).toMatchObject({ hosting: true, offer: 'offer-1', answer: 'answer-1' })
  expect(view().devices).toEqual([{ slot, phase: 'pairing' }])
  expect(room.peers().size).toBe(0)
  room.send(slot, 'early')
  await handshake.receive(claims('remote'), 'early')
  expect(handshake.channel.publish).not.toHaveBeenCalled()
  expect(receive).not.toHaveBeenCalled()
  expect(connected).not.toHaveBeenCalled()

  const remote = claims('remote', 'student')
  handshake.ready(remote)
  expect(view()).toMatchObject({ pairing: undefined, busy: false })
  expect(view().devices).toEqual([{ slot, phase: 'connected', role: 'student' }])
  expect(room.peers()).toEqual(new Map([[slot, remote]]))
  expect(connected).toHaveBeenCalledExactlyOnceWith(slot, remote)
  room.send(slot, 'sent')
  await handshake.receive(remote, 'received')
  expect(handshake.channel.publish).toHaveBeenCalledExactlyOnceWith('sent')
  expect(receive).toHaveBeenCalledExactlyOnceWith(slot, remote, 'received')
  room.close()
  expect(vi.getTimerCount()).toBe(0)
})

test('a participant buffers early proof until the answer is available and displays it until proof', async () => {
  const { room, view, connected, ended } = setup(false, claims('local', 'station'))
  expect(view()).toMatchObject({ pairing: { slot: 0 }, busy: false, devices: [] })
  const link = joinLink()
  participant.join.mockImplementation(async () => {
    link.phase(7, 'connected')
    link.message('early proof')
    expect(connectChannel).not.toHaveBeenCalled()
    return { slot: 7, code: ' answer-7 ' }
  })
  room.receive(' offer-7\n')
  expect(participant.join).toHaveBeenCalledExactlyOnceWith('offer-7')
  await vi.advanceTimersByTimeAsync(0)
  const handshake = connection()
  expect(handshake).toMatchObject({ hosting: false, offer: 'offer-7', answer: 'answer-7' })
  expect(handshake.channel.handle).toHaveBeenCalledExactlyOnceWith('early proof')
  expect(view()).toMatchObject({
    pairing: { slot: 7, code: 'answer-7' },
    busy: false,
    devices: [{ slot: 7, phase: 'pairing' }],
  })
  const remote = claims('remote', 'administrator')
  handshake.ready(remote)
  expect(view().pairing).toBeUndefined()
  expect(connected).toHaveBeenCalledExactlyOnceWith(7, remote)
  room.remove(7)
  expect(participant.close).toHaveBeenCalledTimes(1)
  expect(ended).toHaveBeenCalledExactlyOnceWith(undefined)
  link.phase(7, 'failed')
  expect(ended).toHaveBeenCalledTimes(1)
})

test('rejects stale answers and ignores callbacks from a cancelled slot after reuse', async () => {
  const { room, view, connected } = setup()
  let resolveOffer!: (value: string) => void
  coordinator.offer.mockImplementationOnce(() => new Promise((resolve) => (resolveOffer = resolve)))
  room.add()
  room.remove(1)
  expect(await offer(room)).toBe(1)
  resolveOffer('old offer')
  await vi.advanceTimersByTimeAsync(0)
  expect(view().pairing).toEqual({ slot: 1, code: 'offer-1' })
  coordinator.answer.mockRejectedValueOnce(new Error('stale'))
  room.receive('stale reply')
  await vi.advanceTimersByTimeAsync(0)
  expect(view()).toMatchObject({
    pairing: { slot: 1, code: 'offer-1' },
    busy: false,
    issue: 'pairing',
  })
  room.receive('current reply')
  hostLink().phase(1, 'connected')
  const cancelled = connection()
  expect(cancelled.answer).toBe('current reply')
  room.remove(1)
  expect(await offer(room)).toBe(1)
  cancelled.ready(claims('late proof'))
  cancelled.failed()
  expect(connected).not.toHaveBeenCalled()
  expect(cancelled.channel.close).toHaveBeenCalledTimes(1)
  expect(view().pairing).toEqual({ slot: 1, code: 'offer-1' })
  room.close()
})

test('rejects duplicate, self and expired proofs without disrupting a verified slot', async () => {
  const { room, view, connected } = setup()
  const link = hostLink()
  const remote = claims('remote', 'teacher', Date.now() + 1_000)
  const slot = await offer(room)
  room.receive('answer-1')
  link.phase(slot, 'connected')
  const admitted = connection()
  admitted.ready(remote)

  for (const rejected of [remote, claims('local'), claims('expired', 'teacher', Date.now())]) {
    const second = await offer(room)
    expect(second).toBe(2)
    room.receive('answer-2')
    link.phase(second, 'connected')
    connection().ready(rejected)
    expect(room.peers()).toEqual(new Map([[slot, remote]]))
    expect(view().devices).toEqual([
      { slot, phase: 'connected', role: 'teacher' },
      { slot: second, phase: 'failed' },
    ])
  }
  expect(connected).toHaveBeenCalledExactlyOnceWith(slot, remote)
  await vi.advanceTimersByTimeAsync(1_000)
  expect(room.peers().size).toBe(0)
  expect(view().issue).toBe('expired')
  expect(admitted.channel.close).toHaveBeenCalledTimes(1)
  room.close()
})

test('allocates only twelve slots and keeps other links when one disconnects', async () => {
  const { room } = setup()
  for (let slot = 1; slot <= maxPeers; slot++) {
    expect(await offer(room)).toBe(slot)
    room.receive(`answer-${slot}`)
    hostLink().phase(slot, 'connected')
    connection().ready(claims(`peer-${slot}`))
  }
  room.add()
  expect(coordinator.offer).toHaveBeenCalledTimes(12)
  hostLink().phase(4, 'failed')
  expect(room.peers().size).toBe(11)
  expect(room.peers().has(4)).toBe(false)
  expect(await offer(room)).toBe(4)
  room.close()
})

test('ends a failed participant and ignores callbacks after synchronous room close', async () => {
  const failed = setup(false)
  participant.join.mockRejectedValueOnce(new Error('invalid offer'))
  failed.room.receive('invalid offer')
  await vi.advanceTimersByTimeAsync(0)
  expect(failed.ended).toHaveBeenCalledExactlyOnceWith('pairing')

  const { room, update, connected, receive, ended } = setup(false)
  room.receive('offer')
  await vi.advanceTimersByTimeAsync(0)
  const link = joinLink()
  link.phase(7, 'connected')
  const handshake = connection()
  update.mockClear()
  room.close()
  link.phase(7, 'failed')
  link.message('late proof')
  handshake.ready(claims('remote'))
  handshake.failed()
  await handshake.receive(claims('remote'), 'late message')
  expect(update).not.toHaveBeenCalled()
  expect(connected).not.toHaveBeenCalled()
  expect(receive).not.toHaveBeenCalled()
  expect(ended).not.toHaveBeenCalled()
  expect(handshake.channel.close).toHaveBeenCalledTimes(1)
  expect(vi.getTimerCount()).toBe(0)
})

test('a participant ends without admitting a peer that cannot host', async () => {
  const { room, ended, connected } = setup(false)
  room.receive('offer')
  await vi.advanceTimersByTimeAsync(0)
  joinLink().phase(7, 'connected')
  connection().ready(claims('student', 'student'))
  expect(ended).toHaveBeenCalledExactlyOnceWith('pairing')
  expect(connected).not.toHaveBeenCalled()
  expect(room.peers().size).toBe(0)
})
