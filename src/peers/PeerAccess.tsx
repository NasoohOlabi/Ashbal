import { useEffect, useMemo, useState, useSyncExternalStore, type ReactNode } from 'react'
import { grantChangeEvent, localGrant } from '../offlineAccess'
import { useLanguage } from '../useLanguage'
import type { IdentityScope } from './identity'
import type { PeerView } from './model'
import { subscribeDiscovery, supportsDiscovery } from './support'
import { Access } from './usePeers'

type Network = ReturnType<typeof import('./network').createNetwork>
function subscribeGrant(change: () => void) {
  window.addEventListener(grantChangeEvent, change)
  window.addEventListener('storage', change)
  return () => {
    window.removeEventListener(grantChangeEvent, change)
    window.removeEventListener('storage', change)
  }
}

// Import the transport only after a normal authorized response advertises it.
// Never put a scanner or notebook render behind a network promise.
function useAutomaticPeers(scope: IdentityScope) {
  const supported = useSyncExternalStore(subscribeDiscovery, supportsDiscovery)
  const [active, setActive] = useState<{ scope: IdentityScope; view: PeerView }>()
  const eligible =
    supported && scope.role !== 'student' && (scope.role === 'station' || !!scope.generation)
  useEffect(() => {
    if (!eligible) return
    let disposed = false
    let network: Network | undefined
    const timer = window.setTimeout(() => {
      void import('./network')
        .then(({ createNetwork }) => {
          if (disposed) return
          network = createNetwork(scope, (view) => {
            if (disposed) return
            const connected = view.devices.some((device) => device.phase === 'connected')
            setActive(connected ? { scope, view } : undefined)
          })
          network.discover()
        })
        .catch(() => {
          if (!disposed) setActive(undefined)
        })
    }, 1000)
    return () => {
      disposed = true
      clearTimeout(timer)
      network?.close()
      setActive(undefined)
    }
  }, [scope, eligible])
  return eligible && active?.scope === scope ? active.view : null
}

export function WorkspacePeers({
  userId,
  role,
  canWrite,
  children,
}: {
  userId: string
  role: Exclude<PeerView['role'], 'station'>
  canWrite: boolean
  children: ReactNode
}) {
  const generation = useSyncExternalStore(
    subscribeGrant,
    () => localGrant(userId)?.generation ?? '',
    () => '',
  )
  const scope = useMemo(
    () => ({ role, userId, canWrite, generation }),
    [role, userId, canWrite, generation],
  )

  const view = useAutomaticPeers(scope)
  return <Access.Provider value={view}>{children}</Access.Provider>
}

export function StationNetwork({
  pairingId,
  date,
  scanning,
}: {
  pairingId: string
  date: string
  scanning: boolean
}) {
  const scope = useMemo(() => ({ role: 'station' as const, pairingId, date }), [pairingId, date])
  const view = useAutomaticPeers(scope)
  const { language } = useLanguage()
  const total = view?.totals[0]
  if (!scanning || !total) return null
  return (
    <span role="status">
      {language === 'ar' ? 'فريدة محليًا' : 'Local unique'}{' '}
      {total.unique.toLocaleString(language === 'ar' ? 'ar-SY' : 'en')}
    </span>
  )
}
