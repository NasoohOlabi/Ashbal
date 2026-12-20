// A document opened while offline can miss the browser's online event even
// when navigator.onLine has changed. Check the flag only during an outage.
// Share one timer across the workspace, without sending probe requests.
const listeners = new Set<() => void>()
let timer: number | undefined
let delay = 100

function restored() {
  window.clearTimeout(timer)
  timer = undefined
  delay = 100
  for (const listener of listeners) listener()
}

function disconnected() {
  if (timer !== undefined) return
  timer = window.setTimeout(() => {
    timer = undefined
    if (navigator.onLine) restored()
    else {
      delay = Math.min(delay * 2, 5000)
      disconnected()
    }
  }, delay)
}

export function onNetworkRecovery(listener: () => void) {
  if (!listeners.size) {
    window.addEventListener('online', restored)
    window.addEventListener('offline', disconnected)
  }
  listeners.add(listener)
  if (!navigator.onLine) disconnected()
  return () => {
    listeners.delete(listener)
    if (listeners.size) return
    window.removeEventListener('online', restored)
    window.removeEventListener('offline', disconnected)
    window.clearTimeout(timer)
    timer = undefined
    delay = 100
  }
}
