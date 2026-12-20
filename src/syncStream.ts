import type { Socket } from 'socket.io-client'
import { onNetworkRecovery } from './networkRecovery'
import { createWorkspaceRefresh, startWorkspaceRepair } from '../shared/workspaceSync'

const websocketWaitMs = 2_000

function startStream(userId: string) {
  const listeners = new Set<{ notify: (hint?: unknown) => void; stop: () => void }>()
  const reconnectListeners = new Set<() => void>()
  let socket: Socket | undefined
  let watchdog: number | undefined
  let connect = () => socket?.connect()
  let stopped = false
  let hasConnected = false
  const notify = (hint?: unknown) => {
    if (hint !== 'ledger') repair.requested()
    for (const listener of listeners) listener.notify(hint)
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
  const stopRecovery = onNetworkRecovery(online)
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
        client.on('workspace:changed', notify)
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
    stop() {
      if (stopped) return
      stopped = true
      for (const listener of listeners) listener.stop()
      listeners.clear()
      reconnectListeners.clear()
      window.removeEventListener('focus', foreground)
      stopRecovery()
      document.removeEventListener('visibilitychange', foreground)
      repair.stop()
      window.clearTimeout(watchdog)
      socket?.removeAllListeners()
      socket?.disconnect()
    },
  }
}

let active: ReturnType<typeof startStream> | undefined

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
  options?: { skipLedger?: boolean; skipInitial?: boolean },
): () => void {
  const stream = acquireStream(userId)
  const { schedule, stop } = createWorkspaceRefresh(refresh)
  const listener = {
    notify(hint?: unknown) {
      if (hint === 'ledger' && options?.skipLedger) return
      schedule()
    },
    stop,
  }
  stream.listeners.add(listener)
  if (!options?.skipInitial) schedule()
  return () => {
    stream.listeners.delete(listener)
    stop()
    releaseUnusedStream(stream)
  }
}
