let initialized = false
let registration: ServiceWorkerRegistration | undefined
let checking = false
let nextNavigationCheck = 0
let readyWorker: ServiceWorker | undefined

export function supportsPwaUpdates() {
  return import.meta.env.PROD && 'serviceWorker' in navigator
}

export function hasReadyPwaUpdate(): boolean {
  return (
    readyWorker !== undefined &&
    readyWorker === registration?.active &&
    readyWorker.state === 'activated' &&
    document.visibilityState === 'visible' &&
    navigator.onLine
  )
}

export function checkForPwaUpdateOnNavigation() {
  const now = performance.now()
  if (now < nextNavigationCheck || hasReadyPwaUpdate()) return
  if (startUpdateCheck()) nextNavigationCheck = now + 60_000
}

export function checkForPwaUpdate() {
  startUpdateCheck()
}

function startUpdateCheck() {
  if (!registration || checking || document.visibilityState !== 'visible' || !navigator.onLine)
    return
  checking = true
  void registration
    .update()
    .catch(() => {})
    .finally(() => {
      checking = false
    })
  return true
}

function trackPwaUpdates(registered: ServiceWorkerRegistration, controller: ServiceWorker | null) {
  const version = document.querySelector<HTMLMetaElement>('meta[name="ashbal-pwa-build"]')?.content
  if (!version) return
  const observed = new WeakSet<ServiceWorker>()
  let initialWorker = controller ?? registered.active

  navigator.serviceWorker.addEventListener('message', (event) => {
    const active = registered.active
    if (active && event.source === active && event.data?.type === 'ashbal-pwa-update-ready') {
      readyWorker = active
    }
  })

  function observe(worker: ServiceWorker | null) {
    if (!worker || observed.has(worker)) return
    observed.add(worker)
    const stateChanged = () => {
      if (worker.state === 'redundant' || worker.state === 'activated') {
        worker.removeEventListener('statechange', stateChanged)
      }
      if (worker.state !== 'activated' || worker !== registered.active) return
      // The first successful install is the baseline even in an uncontrolled tab.
      initialWorker ??= worker
      if (worker !== initialWorker) {
        worker.postMessage({ type: 'ashbal-pwa-build-check', version })
      }
    }
    worker.addEventListener('statechange', stateChanged)
    stateChanged()
  }

  function observeRegistration() {
    observe(registered.active)
    observe(registered.waiting)
    observe(registered.installing)
  }
  registered.addEventListener('updatefound', observeRegistration)
  observeRegistration()
}

export function registerPwa() {
  if (initialized || !supportsPwaUpdates()) return
  initialized = true
  const controller = navigator.serviceWorker.controller
  void navigator.serviceWorker
    .register(`${import.meta.env.BASE_URL}sw.js`)
    .then((registered) => {
      registration = registered
      trackPwaUpdates(registered, controller)
      document.addEventListener('visibilitychange', checkForPwaUpdate)
      window.addEventListener('online', checkForPwaUpdate)
      window.setInterval(checkForPwaUpdate, 60 * 60 * 1000)
    })
    .catch(() => {})
}
