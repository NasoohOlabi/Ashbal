import { EventEmitter } from 'node:events'
import { afterEach, beforeEach, expect, test, vi } from 'vitest-runner'
import {
  onServerChange,
  requestPeerRefresh,
  subscribeWorkspaceChanges,
  subscribeWorkspaceReconnect,
} from '../src/syncStream'

const openSocket = vi.fn(makeSocket)
vi.doMock('socket.io-client', () => ({ io: openSocket }))

const browser = new EventTarget()
const network = { onLine: true }
const cleanups: (() => void)[] = []
const advance = vi.advanceTimersByTimeAsync

function makeSocket() {
  const io = new EventEmitter()
  return Object.assign(new EventEmitter(), {
    io,
    active: false,
    connected: false,
    connect: vi.fn(() => io.emit('open')),
    disconnect: vi.fn(),
  })
}

function connected(client: ReturnType<typeof makeSocket>) {
  client.active = true
  client.connected = true
  client.emit('connect')
}

function listen(userId = 'teacher', skipLedger = false) {
  const refresh = vi.fn<() => void | Promise<void>>()
  const stop = subscribeWorkspaceChanges(userId, refresh, { skipLedger })
  cleanups.push(stop)
  return { refresh, stop }
}

async function startConnected() {
  await vi.dynamicImportSettled()
  const client = openSocket.mock.results.at(-1)?.value
  if (!client) throw new Error('Missing socket')
  connected(client)
  await advance(50)
  return client
}

beforeEach(() => {
  vi.useFakeTimers({
    toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'performance'],
  })
  network.onLine = true
  vi.stubGlobal('navigator', network)
  vi.stubGlobal('window', Object.assign(browser, { setTimeout, clearTimeout }))
  vi.stubGlobal('document', Object.assign(new EventTarget(), { visibilityState: 'visible' }))
  openSocket.mockClear()
})

afterEach(() => {
  for (const cleanup of cleanups.splice(0).reverse()) cleanup()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

test.each(['server first', 'peer first'])(
  'a ledger refresh keeps its scope with %s',
  async (order) => {
    const ledger = listen().refresh
    const grant = listen('teacher', true).refresh
    const forward = vi.fn()
    cleanups.push(onServerChange(forward))
    const client = await startConnected()
    ledger.mockClear()
    grant.mockClear()

    if (order === 'server first') {
      client.emit('workspace:changed', 'ledger')
      await advance(60)
      expect(ledger).toHaveBeenCalledTimes(1)
      requestPeerRefresh('teacher')
    } else {
      requestPeerRefresh('teacher')
      await advance(60)
      expect(ledger).not.toHaveBeenCalled()
      client.emit('workspace:changed', 'ledger')
    }
    requestPeerRefresh('teacher')
    await advance(250)

    expect(ledger).toHaveBeenCalledTimes(1)
    expect(grant).not.toHaveBeenCalled()
    expect(forward.mock.calls).toEqual([['teacher']])
    expect(client.connect).toHaveBeenCalledTimes(1)
  },
)

test('a peer burst refreshes once within a bounded wait when the direct event is missing', async () => {
  const { refresh } = listen()
  const forward = vi.fn()
  cleanups.push(onServerChange(forward))
  const client = await startConnected()
  refresh.mockClear()

  requestPeerRefresh('teacher')
  await advance(60)
  expect(refresh).not.toHaveBeenCalled()
  requestPeerRefresh('teacher')
  await advance(60)
  requestPeerRefresh('teacher')
  await advance(80)
  expect(refresh).toHaveBeenCalledTimes(1)

  await advance(250)
  expect(refresh).toHaveBeenCalledTimes(1)
  expect(forward).not.toHaveBeenCalled()
  expect(client.connect).toHaveBeenCalledTimes(1)
})

test('an online peer hint refreshes promptly after socket denial without retrying the handshake', async () => {
  const { refresh } = listen()
  await vi.dynamicImportSettled()
  const client = openSocket.mock.results[0].value
  client.emit('connect_error', new Error('Unauthorized'))
  await advance(50)
  refresh.mockClear()

  requestPeerRefresh('teacher')
  requestPeerRefresh('teacher')
  await advance(50)
  expect(refresh).toHaveBeenCalledTimes(1)
  requestPeerRefresh('teacher')
  await advance(250)
  expect(refresh).toHaveBeenCalledTimes(1)
  expect(client.connect).toHaveBeenCalledTimes(1)
  expect(openSocket).toHaveBeenCalledTimes(1)
})

test('a disconnect releases a pending peer refresh and reconnect still refreshes independently', async () => {
  const { refresh } = listen()
  const reconnect = vi.fn()
  cleanups.push(subscribeWorkspaceReconnect('teacher', reconnect))
  const client = await startConnected()
  refresh.mockClear()

  requestPeerRefresh('teacher')
  client.connected = false
  client.emit('disconnect')
  await advance(50)
  expect(refresh).toHaveBeenCalledTimes(1)
  expect(client.connect).toHaveBeenCalledTimes(1)

  connected(client)
  await advance(50)
  expect(refresh).toHaveBeenCalledTimes(2)
  expect(reconnect).toHaveBeenCalledTimes(1)
})

test('going offline cancels peer-only reads before the grace period or a queued read runs', async () => {
  const { refresh } = listen()
  const client = await startConnected()
  refresh.mockClear()

  requestPeerRefresh('teacher')
  network.onLine = false
  browser.dispatchEvent(new Event('offline'))
  requestPeerRefresh('teacher')
  await advance(250)
  expect(refresh).not.toHaveBeenCalled()

  client.connected = false
  network.onLine = true
  requestPeerRefresh('teacher')
  network.onLine = false
  browser.dispatchEvent(new Event('offline'))
  await advance(250)
  expect(refresh).not.toHaveBeenCalled()
  expect(client.connect).toHaveBeenCalledTimes(1)
})

test('peer work is discarded on account change and teardown', async () => {
  const teacher = listen()
  await startConnected()
  teacher.refresh.mockClear()
  requestPeerRefresh('teacher')

  const student = listen('student')
  await startConnected()
  student.refresh.mockClear()
  requestPeerRefresh('teacher')
  await advance(250)
  expect(teacher.refresh).not.toHaveBeenCalled()
  expect(student.refresh).not.toHaveBeenCalled()

  requestPeerRefresh('student')
  student.stop()
  requestPeerRefresh('student')
  await advance(250)
  expect(student.refresh).not.toHaveBeenCalled()
  expect(openSocket).toHaveBeenCalledTimes(2)
})

test('rapid direct updates still notify peers and schedule a trailing read', async () => {
  const ledger = listen().refresh
  const grant = listen('teacher', true).refresh
  const forward = vi.fn()
  cleanups.push(onServerChange(forward))
  const client = await startConnected()
  const first = Promise.withResolvers<void>()
  ledger.mockClear().mockReturnValueOnce(first.promise)
  grant.mockClear()

  client.emit('workspace:changed', 'ledger')
  await advance(50)
  requestPeerRefresh('teacher')
  client.emit('workspace:changed', 'ledger')
  await advance(50)
  expect(ledger).toHaveBeenCalledTimes(1)
  expect(grant).not.toHaveBeenCalled()
  expect(forward.mock.calls).toEqual([['teacher'], ['teacher']])

  first.resolve()
  await advance(40)
  expect(ledger).toHaveBeenCalledTimes(2)

  client.emit('workspace:changed')
  await advance(50)
  expect(ledger).toHaveBeenCalledTimes(3)
  expect(grant).toHaveBeenCalledTimes(1)

  browser.dispatchEvent(new Event('focus'))
  await advance(50)
  expect(ledger).toHaveBeenCalledTimes(4)
  expect(grant).toHaveBeenCalledTimes(2)
})

test('a peer fallback leaves the connected repair deadline intact', async () => {
  const { refresh } = listen()
  await startConnected()
  refresh.mockClear()

  await advance(119_700)
  requestPeerRefresh('teacher')
  await advance(200)
  expect(refresh).toHaveBeenCalledTimes(1)
  await advance(100)
  expect(refresh).toHaveBeenCalledTimes(2)
})
