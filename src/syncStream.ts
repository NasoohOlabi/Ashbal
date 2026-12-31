import { createRealtimeStream } from '@nasooholabi/sanad-core/realtime'
import { onNetworkRecovery } from './networkRecovery'

// Create lazily so the stream observes the current document and shares one
// transport across every subscriber of the active account.
let stream: ReturnType<typeof createRealtimeStream> | undefined
function workspaceStream() {
  return (stream ??= createRealtimeStream({
    onRecovery: onNetworkRecovery,
    createSocket: async (options) => {
      const { io } = await import('socket.io-client')
      return io(options)
    },
  }))
}

// A ledger-only hint never postpones the periodic full workspace repair, even
// when every real subscriber accepts that hint.
function keepFullRepairOnLedger(userId: string) {
  return workspaceStream().subscribeChanges(userId, () => {}, {
    skipInitial: true,
    acceptsHint: (hint) => hint !== 'ledger',
  })
}

export function subscribeWorkspaceReconnect(userId: string, onReconnect: () => void) {
  const stop = workspaceStream().subscribeReconnect(userId, onReconnect)
  const stopGuard = keepFullRepairOnLedger(userId)
  return () => {
    stop()
    stopGuard()
  }
}

export function subscribeWorkspaceChanges(
  userId: string,
  refresh: () => Promise<void> | void,
  options?: { skipLedger?: boolean; skipInitial?: boolean },
): () => void {
  const stop = workspaceStream().subscribeChanges(userId, refresh, {
    ...(options?.skipInitial !== undefined ? { skipInitial: options.skipInitial } : {}),
    acceptsHint: (hint) => hint !== 'ledger' || !options?.skipLedger,
  })
  const stopGuard = keepFullRepairOnLedger(userId)
  return () => {
    stop()
    stopGuard()
  }
}
