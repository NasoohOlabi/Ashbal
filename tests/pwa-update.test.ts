/// <reference types="vite/client" />

import { afterEach, expect, test, vi } from 'vitest-runner'

const scope = 'https://ashbal.test/notebook/'

class Worker extends EventTarget {
  state: ServiceWorkerState = 'installing'
  postMessage = vi.fn()

  changeState(state: ServiceWorkerState) {
    this.state = state
    this.dispatchEvent(new Event('statechange'))
  }
}

async function openPage(controller: Worker | null, active: Worker | null) {
  vi.resetModules()
  vi.stubEnv('PROD', true)
  const registration = Object.assign(new EventTarget(), {
    scope,
    active,
    waiting: null,
    installing: active ? null : new Worker(),
    update: vi.fn(async () => {}),
  })
  const serviceWorker = Object.assign(new EventTarget(), {
    controller,
    register: vi.fn(async () => registration),
  })
  const document = Object.assign(new EventTarget(), {
    visibilityState: 'visible',
    querySelector: () => ({ content: 'one' }),
  })
  const navigator = { onLine: true, serviceWorker }
  vi.stubGlobal('navigator', navigator)
  vi.stubGlobal('document', document)
  vi.stubGlobal('window', Object.assign(new EventTarget(), { setInterval: vi.fn() }))

  const pwa = await import('../src/pwa')
  pwa.schedulePwaRegistration()
  await Promise.resolve()

  return {
    ...pwa,
    document,
    navigator,
    registration,
    install() {
      const worker = new Worker()
      registration.installing = worker
      registration.dispatchEvent(new Event('updatefound'))
      return worker
    },
    activate(worker: Worker) {
      registration.active?.changeState('redundant')
      registration.installing = null
      registration.active = worker
      worker.changeState('activated')
    },
    readyReply(worker: Worker) {
      serviceWorker.dispatchEvent(
        Object.assign(new Event('message'), {
          source: worker,
          data: { type: 'ashbal-pwa-update-ready' },
        }),
      )
    },
  }
}

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})

function mockFrames() {
  const frames: FrameRequestCallback[] = []
  vi.stubGlobal('requestAnimationFrame', (frame: FrameRequestCallback) => frames.push(frame))
  vi.stubGlobal('cancelAnimationFrame', () => {})
  return () => {
    for (const frame of frames.splice(0)) frame(performance.now())
  }
}

test('an uncontrolled page waits for a foreground paint and starts one install', async () => {
  vi.useFakeTimers()
  const paint = mockFrames()
  const page = await openPage(null, null)
  const { register } = page.navigator.serviceWorker
  page.schedulePwaRegistration()
  vi.advanceTimersByTime(14_000)
  expect(register).not.toHaveBeenCalled()
  page.foregroundReady()
  page.foregroundReady()
  paint()
  expect(register).not.toHaveBeenCalled()
  paint()
  expect(register).toHaveBeenCalledExactlyOnceWith(`${import.meta.env.BASE_URL}sw.js`, undefined)
  page.foregroundReady()
  vi.advanceTimersByTime(16_001)
  expect(register).toHaveBeenCalledOnce()
})

test.each([false, true])(
  'a stalled page installs even with a pending paint (%s)',
  async (ready) => {
    vi.useFakeTimers()
    const paint = mockFrames()
    const page = await openPage(null, null)
    const { register } = page.navigator.serviceWorker
    if (ready) page.foregroundReady()
    vi.advanceTimersByTime(15_999)
    expect(register).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1)
    expect(register).toHaveBeenCalledOnce()
    page.foregroundReady()
    paint()
    paint()
    expect(register).toHaveBeenCalledOnce()
  },
)

test('a controlled page immediately registers and can check for updates', async () => {
  vi.useFakeTimers()
  const active = new Worker()
  active.changeState('activated')
  const page = await openPage(active, active)
  expect(page.navigator.serviceWorker.register).toHaveBeenCalledOnce()
  page.checkForPwaUpdate()
  expect(page.registration.update).toHaveBeenCalledOnce()
  page.foregroundReady()
  page.schedulePwaRegistration()
  vi.advanceTimersByTime(16_001)
  expect(page.navigator.serviceWorker.register).toHaveBeenCalledOnce()
})

test('only navigation checks share the one-minute cooldown', async () => {
  const active = new Worker()
  active.changeState('activated')
  const page = await openPage(active, active)
  const clock = vi.spyOn(performance, 'now').mockReturnValue(0)
  page.navigator.onLine = false
  page.checkForPwaUpdateOnNavigation()
  expect(page.registration.update).not.toHaveBeenCalled()
  page.navigator.onLine = true
  page.checkForPwaUpdateOnNavigation()
  await new Promise((resolve) => setTimeout(resolve, 0))
  clock.mockReturnValue(59_999)
  page.checkForPwaUpdateOnNavigation()
  expect(page.registration.update).toHaveBeenCalledOnce()
  page.document.dispatchEvent(new Event('visibilitychange'))
  expect(page.registration.update).toHaveBeenCalledTimes(2)
  await new Promise((resolve) => setTimeout(resolve, 0))
  clock.mockReturnValue(60_000)
  page.checkForPwaUpdateOnNavigation()
  expect(page.registration.update).toHaveBeenCalledTimes(3)
})

test.each(['uncontrolled', 'controlled'] as const)(
  'reports an activated update on a %s page',
  async (mode) => {
    const initial = mode === 'controlled' ? new Worker() : null
    initial?.changeState('activated')
    const paint = mockFrames()
    const page = await openPage(initial, initial)
    page.foregroundReady()
    paint()
    paint()
    await Promise.resolve()
    const first = initial ?? page.registration.installing!
    if (!initial) page.activate(first)
    expect(first.postMessage).not.toHaveBeenCalled()
    expect(page.hasReadyPwaUpdate()).toBe(false)

    page.checkForPwaUpdate()
    expect(page.registration.update).toHaveBeenCalledOnce()

    const replacement = page.install()
    replacement.changeState('installed')
    expect(replacement.postMessage).not.toHaveBeenCalled()
    expect(page.hasReadyPwaUpdate()).toBe(false)

    page.activate(replacement)
    expect(replacement.postMessage).toHaveBeenCalledExactlyOnceWith({
      type: 'ashbal-pwa-build-check',
      version: 'one',
    })
    expect(page.hasReadyPwaUpdate()).toBe(false)
    page.readyReply(replacement)
    expect(page.hasReadyPwaUpdate()).toBe(true)

    page.document.visibilityState = 'hidden'
    expect(page.hasReadyPwaUpdate()).toBe(false)
    page.document.visibilityState = 'visible'
    page.navigator.onLine = false
    expect(page.hasReadyPwaUpdate()).toBe(false)
    page.navigator.onLine = true
    expect(page.hasReadyPwaUpdate()).toBe(true)

    page.activate(page.install())
    page.readyReply(replacement)
    expect(page.hasReadyPwaUpdate()).toBe(false)
  },
)

test('a fresh navigation takes the already active worker as its baseline', async () => {
  const active = new Worker()
  active.changeState('activated')
  const page = await openPage(active, active)
  expect(active.postMessage).not.toHaveBeenCalled()
  expect(page.hasReadyPwaUpdate()).toBe(false)
})

test('ignores a ready message from an active worker that was never checked', async () => {
  const active = new Worker()
  active.changeState('activated')
  const page = await openPage(active, active)
  page.readyReply(active)
  expect(page.hasReadyPwaUpdate()).toBe(false)
})
