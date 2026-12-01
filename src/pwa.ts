let updateAvailable = false
let initialized = false
let registration: ServiceWorkerRegistration | undefined
let checking = false
const listeners = new Set<() => void>()

function markUpdateAvailable() {
  if (updateAvailable) return
  updateAvailable = true
  listeners.forEach((listener) => listener())
}

export function subscribeToPwaUpdate(listener: () => void) {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function hasActivatedPwaUpdate() {
  return updateAvailable
}

export function supportsPwaUpdates() {
  return import.meta.env.PROD && 'serviceWorker' in navigator
}

export function checkForPwaUpdate() {
  if (!registration || checking || document.visibilityState !== 'visible' || !navigator.onLine)
    return
  checking = true
  void registration
    .update()
    .catch(() => {})
    .finally(() => {
      checking = false
    })
}

export function registerPwa() {
  if (initialized || !supportsPwaUpdates()) return
  initialized = true
  const hadController = !!navigator.serviceWorker.controller
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (hadController && navigator.serviceWorker.controller) markUpdateAvailable()
  })
  void navigator.serviceWorker
    .register(`${import.meta.env.BASE_URL}sw.js`)
    .then((registered) => {
      registration = registered
      document.addEventListener('visibilitychange', checkForPwaUpdate)
      window.addEventListener('online', checkForPwaUpdate)
      window.setInterval(checkForPwaUpdate, 60 * 60 * 1000)
      if (!hadController) {
        let active = registered.active
        const watchInstalling = () => {
          const worker = registered.installing
          worker?.addEventListener('statechange', () => {
            if (worker.state !== 'activated') return
            if (active && active !== worker) markUpdateAvailable()
            active = worker
          })
        }
        registered.addEventListener('updatefound', watchInstalling)
        watchInstalling()
      }
    })
    .catch(() => {})
}
