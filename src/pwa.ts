let updateAvailable = false
let initialized = false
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

export function registerPwa() {
  if (initialized || !import.meta.env.PROD || !('serviceWorker' in navigator)) return
  initialized = true
  const hadController = !!navigator.serviceWorker.controller
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (hadController && navigator.serviceWorker.controller) markUpdateAvailable()
  })
  void navigator.serviceWorker
    .register(`${import.meta.env.BASE_URL}sw.js`)
    .then((registration) => {
      const checkForUpdates = () => {
        if (document.visibilityState === 'visible' && navigator.onLine) {
          void registration.update().catch(() => {})
        }
      }
      document.addEventListener('visibilitychange', checkForUpdates)
      window.setInterval(checkForUpdates, 60 * 60 * 1000)
      if (!hadController) {
        let active = registration.active
        const watchInstalling = () => {
          const worker = registration.installing
          worker?.addEventListener('statechange', () => {
            if (worker.state !== 'activated') return
            if (active && active !== worker) markUpdateAvailable()
            active = worker
          })
        }
        registration.addEventListener('updatefound', watchInstalling)
        watchInstalling()
      }
    })
    .catch(() => {})
}
