import type { Capture } from './scans'
import { metric } from './metrics'

type StationScope = Pick<Capture, 'pairingId' | 'date'>
type Listener = (scans: readonly Capture[]) => void

const listeners = new Set<{ scope: StationScope; receive: Listener }>()

export function subscribeStationCaptures(
  scope: StationScope,
  receive: Listener,
  signal: AbortSignal,
) {
  if (signal.aborted) return
  const listener = { scope, receive }
  listeners.add(listener)
  signal.addEventListener('abort', () => listeners.delete(listener), { once: true })
}

export function notifyStationCapture(scope: StationScope, scans: readonly Capture[]) {
  let ready = false
  for (const listener of listeners) {
    if (listener.scope.pairingId !== scope.pairingId || listener.scope.date !== scope.date) continue
    ready = true
    try {
      listener.receive(scans)
    } catch {
      // Peer failures must never interrupt the station's durable delivery queue.
    }
  }
  // One newly queued scan per notice. The array also includes older pending scans.
  metric(ready ? 'capturesReady' : 'capturesWaiting')
}
