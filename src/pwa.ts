let initialized = false
let registration: ServiceWorkerRegistration | undefined
let checking = false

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
  void navigator.serviceWorker
    .register(`${import.meta.env.BASE_URL}sw.js`)
    .then((registered) => {
      registration = registered
      document.addEventListener('visibilitychange', checkForPwaUpdate)
      window.addEventListener('online', checkForPwaUpdate)
      window.setInterval(checkForPwaUpdate, 60 * 60 * 1000)
    })
    .catch(() => {})
}
