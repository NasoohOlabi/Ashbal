import type { Socket } from 'socket.io-client'
import { createWorkspaceRefresh, startWorkspaceRepair } from '../shared/workspaceSync'

const websocketWaitMs = 2_000
const peerRefreshWindowMs = 150

function startStream(userId: string) {
  const listeners = new Set<{
    notify: (hint?: unknown) => void
    notifyPeer: () => void
    stop: () => void
  }>()
  const reconnectListeners = new Set<() => void>()
  let socket: Socket | undefined
  let watchdog: number | undefined
  let peerRefreshTimer: number | undefined
  let lastServerChange = -Infinity
  let lastPeerRefresh = -Infinity
  let connect = () => socket?.connect()
  let stopped = false
  let hasConnected = false
  const notify = (hint?: unknown) => {
    if (hint !== 'ledger') repair.requested()
    for (const listener of listeners) listener.notify(hint)
  }
  const cancelPeerRefresh = () => {
    window.clearTimeout(peerRefreshTimer)
    peerRefreshTimer = undefined
  }
  const refreshFromPeer = () => {
    cancelPeerRefresh()
    if (stopped || !navigator.onLine || listeners.size === 0) return
    lastPeerRefresh = performance.now()
    for (const listener of listeners) listener.notifyPeer()
  }
  const requestPeerRefresh = () => {
    if (!navigator.onLine || listeners.size === 0 || peerRefreshTimer !== undefined) return
    const now = performance.now()
    if (now - lastPeerRefresh < peerRefreshWindowMs) return
    if (!socket?.connected) {
      refreshFromPeer()
      return
    }
    // Both transports carry content-free hints. Give the scoped server event a brief lead.
    if (now - lastServerChange < peerRefreshWindowMs) return
    peerRefreshTimer = window.setTimeout(refreshFromPeer, peerRefreshWindowMs)
  }
  const foreground = () => {
    if (document.visibilityState !== 'visible') return
    if (socket && !socket.active) connect()
    notify()
  }
  const online = () => {
    connect()
    notify()
  }
  const repair = startWorkspaceRepair(() => socket?.connected ?? false, foreground)
  window.addEventListener('focus', foreground)
  window.addEventListener('online', online)
  window.addEventListener('offline', cancelPeerRefresh)
  document.addEventListener('visibilitychange', foreground)
  void import('socket.io-client')
    .then(({ io }) => {
      if (stopped) return
      const start = (pollingFirst: boolean) => {
        const client = io({
          path: '/socket.io',
          auth: { userId },
          autoConnect: false,
          forceNew: true,
          transports: pollingFirst ? ['polling', 'websocket'] : ['websocket', 'polling'],
          tryAllTransports: true,
        })
        socket = client
        const clearWatchdog = () => window.clearTimeout(watchdog)
        const armWatchdog = () => {
          if (pollingFirst) return
          clearWatchdog()
          watchdog = window.setTimeout(() => {
            client.removeAllListeners()
            client.io.removeAllListeners()
            client.disconnect()
            start(true)
          }, websocketWaitMs)
        }
        client.io.on('open', clearWatchdog)
        client.io.on('error', clearWatchdog)
        client.io.on('reconnect_attempt', armWatchdog)
        client.on('connect', () => {
          if (hasConnected) reconnectListeners.forEach((listener) => listener())
          hasConnected = true
          notify()
        })
        client.on('disconnect', () => {
          lastServerChange = -Infinity
          if (peerRefreshTimer !== undefined) refreshFromPeer()
        })
        client.on('workspace:changed', (hint: unknown) => {
          lastServerChange = performance.now()
          cancelPeerRefresh()
          notify(hint)
          for (const listener of serverChanges) listener(userId)
        })
        connect = () => {
          if (!client.active) armWatchdog()
          client.connect()
        }
        connect()
      }
      start(false)
    })
    .catch(() => {
      // Foreground and periodic repair also work without the socket transport.
    })
  return {
    userId,
    listeners,
    reconnectListeners,
    requestPeerRefresh,
    stop() {
      if (stopped) return
      stopped = true
      for (const listener of listeners) listener.stop()
      listeners.clear()
      reconnectListeners.clear()
      window.removeEventListener('focus', foreground)
      window.removeEventListener('online', online)
      window.removeEventListener('offline', cancelPeerRefresh)
      document.removeEventListener('visibilitychange', foreground)
      repair.stop()
      cancelPeerRefresh()
      window.clearTimeout(watchdog)
      socket?.removeAllListeners()
      socket?.disconnect()
    },
  }
}

let active: ReturnType<typeof startStream> | undefined
const serverChanges = new Set<(userId: string) => void>()

// Only an actual server event is forwarded. A local refresh must never
// generate another peer notification or open a second cloud connection.
export function onServerChange(listener: (userId: string) => void) {
  serverChanges.add(listener)
  return () => serverChanges.delete(listener)
}

export function requestPeerRefresh(userId: string) {
  if (active?.userId === userId) active.requestPeerRefresh()
}

function acquireStream(userId: string) {
  if (active?.userId !== userId) {
    active?.stop()
    active = startStream(userId)
  }
  return active
}

function releaseUnusedStream(stream: ReturnType<typeof startStream>) {
  if (active === stream && stream.listeners.size === 0 && stream.reconnectListeners.size === 0) {
    stream.stop()
    active = undefined
  }
}

export function subscribeWorkspaceReconnect(userId: string, onReconnect: () => void) {
  const stream = acquireStream(userId)
  const listener = () => onReconnect()
  stream.reconnectListeners.add(listener)
  return () => {
    stream.reconnectListeners.delete(listener)
    releaseUnusedStream(stream)
  }
}

export function subscribeWorkspaceChanges(
  userId: string,
  refresh: () => Promise<void> | void,
  options?: { skipLedger?: boolean },
): () => void {
  const stream = acquireStream(userId)
  let independentRefresh = false
  const { schedule, stop } = createWorkspaceRefresh(() => {
    const shouldRefresh = independentRefresh || navigator.onLine
    independentRefresh = false
    if (shouldRefresh) return refresh()
  })
  const listener = {
    notify(hint?: unknown) {
      if (hint === 'ledger' && options?.skipLedger) return
      independentRefresh = true
      schedule()
    },
    notifyPeer: schedule,
    stop,
  }
  stream.listeners.add(listener)
  listener.notify()
  return () => {
    stream.listeners.delete(listener)
    stop()
    releaseUnusedStream(stream)
  }
}
