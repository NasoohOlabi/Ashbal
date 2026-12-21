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
    register: async () => registration,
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
  pwa.registerPwa()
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
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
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
    const page = await openPage(initial, initial)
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
