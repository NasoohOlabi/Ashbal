import { afterEach, expect, test, vi } from 'vitest-runner'

const sockets = [] as Array<{
  options: { auth: { userId: string } }
  active: boolean
  connected: boolean
  io: { on: ReturnType<typeof vi.fn>; off: ReturnType<typeof vi.fn> }
  on: ReturnType<typeof vi.fn>
  off: ReturnType<typeof vi.fn>
  connect: ReturnType<typeof vi.fn>
  disconnect: ReturnType<typeof vi.fn>
  emit: (name: string, value?: unknown) => void
}>

function mockSockets() {
  vi.doMock('socket.io-client', () => ({
    io(options: { auth: { userId: string } }) {
      const handlers = new Map<string, (value?: unknown) => void>()
      const socket = {
        options,
        active: false,
        connected: false,
        io: { on: vi.fn(), off: vi.fn() },
        on: vi.fn((name: string, handler: (value?: unknown) => void) =>
          handlers.set(name, handler),
        ),
        off: vi.fn((name: string) => handlers.delete(name)),
        connect: vi.fn(() => {
          socket.active = true
        }),
        disconnect: vi.fn(() => {
          socket.active = false
          socket.connected = false
        }),
        emit: (name: string, value?: unknown) => handlers.get(name)?.(value),
      }
      sockets.push(socket)
      return socket
    },
  }))
}

async function setup(online = true) {
  vi.resetModules()
  mockSockets()
  sockets.length = 0
  vi.useFakeTimers()
  const browser = new EventTarget()
  const document = Object.assign(new EventTarget(), { visibilityState: 'visible' })
  const navigator = { onLine: online }
  vi.stubGlobal('window', browser)
  vi.stubGlobal('document', document)
  vi.stubGlobal('navigator', navigator)
  const sync = await import('../src/syncStream')
  return { ...sync, browser, document, navigator }
}

async function settle() {
  vi.runAllTicks()
  await vi.dynamicImportSettled()
  for (let i = 0; i < 10; i++) await Promise.resolve()
}

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

test('shares a transport, scopes subscriptions across accounts and ignores old events', async () => {
  const page = await setup()
  const oldRefresh = vi.fn()
  const newRefresh = vi.fn()
  const oldStop = page.subscribeWorkspaceChanges('old', oldRefresh, { skipInitial: true })
  const oldReconnect = page.subscribeWorkspaceReconnect('old', vi.fn())
  await settle()
  expect(sockets).toHaveLength(1)
  const old = sockets[0]
  const newStop = page.subscribeWorkspaceChanges('new', newRefresh, { skipInitial: true })
  await settle()
  expect(old.disconnect).toHaveBeenCalledOnce()
  expect(sockets).toHaveLength(2)
  expect(sockets[1].options.auth.userId).toBe('new')
  old.emit('workspace:changed')
  oldStop()
  oldReconnect()
  sockets[1].emit('workspace:changed')
  await vi.advanceTimersByTimeAsync(40)
  expect(oldRefresh).not.toHaveBeenCalled()
  expect(newRefresh).toHaveBeenCalledOnce()
  newStop()
  expect(sockets[1].disconnect).toHaveBeenCalledOnce()
})

test('filters ledger hints, retains one trailing refresh, and repairs after offline recovery', async () => {
  const page = await setup(false)
  let finish: (() => void) | undefined
  const refresh = vi.fn(
    () =>
      new Promise<void>((resolve) => {
        finish = resolve
      }),
  )
  const stop = page.subscribeWorkspaceChanges('user', refresh, {
    skipInitial: true,
    skipLedger: true,
  })
  await settle()
  const socket = sockets[0]
  socket.emit('workspace:changed', 'ledger')
  await vi.advanceTimersByTimeAsync(40)
  expect(refresh).not.toHaveBeenCalled()
  socket.emit('workspace:changed')
  await vi.advanceTimersByTimeAsync(40)
  expect(refresh).toHaveBeenCalledOnce()
  socket.emit('workspace:changed')
  socket.emit('workspace:changed')
  finish?.()
  await vi.advanceTimersByTimeAsync(40)
  expect(refresh).toHaveBeenCalledTimes(2)
  finish?.()
  await settle()
  page.navigator.onLine = true
  await vi.advanceTimersByTimeAsync(500)
  await vi.advanceTimersByTimeAsync(40)
  expect(refresh).toHaveBeenCalledTimes(3)
  stop()
  finish?.()
  await settle()
  page.browser.dispatchEvent(new Event('online'))
  await vi.advanceTimersByTimeAsync(1000)
  expect(refresh).toHaveBeenCalledTimes(3)
})

test('ledger hints do not postpone a connected full repair', async () => {
  const page = await setup()
  const refresh = vi.fn()
  const stop = page.subscribeWorkspaceChanges('user', refresh, { skipInitial: true })
  await settle()
  const socket = sockets[0]
  socket.connected = true
  socket.emit('connect')
  await vi.advanceTimersByTimeAsync(40)
  refresh.mockClear()
  await vi.advanceTimersByTimeAsync(119_000)
  socket.emit('workspace:changed', 'ledger')
  await vi.advanceTimersByTimeAsync(40)
  expect(refresh).toHaveBeenCalledOnce()
  await vi.advanceTimersByTimeAsync(1_000)
  expect(refresh).toHaveBeenCalledTimes(2)
  stop()
})

test('a rejected refresh does not block a later hint or leak after unsubscribe', async () => {
  const page = await setup()
  const refresh = vi
    .fn()
    .mockRejectedValueOnce(new Error('unavailable'))
    .mockResolvedValue(undefined)
  const stop = page.subscribeWorkspaceChanges('user', refresh, { skipInitial: true })
  await settle()
  const socket = sockets[0]
  socket.emit('workspace:changed')
  await vi.advanceTimersByTimeAsync(40)
  expect(refresh).toHaveBeenCalledOnce()
  socket.emit('workspace:changed')
  await vi.advanceTimersByTimeAsync(40)
  expect(refresh).toHaveBeenCalledTimes(2)
  stop()
  socket.emit('workspace:changed')
  await vi.advanceTimersByTimeAsync(40)
  expect(refresh).toHaveBeenCalledTimes(2)
})
