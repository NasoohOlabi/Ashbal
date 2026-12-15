import { Button } from '@base-ui/react/button'
import { RadioTower, Wifi } from 'lucide-react'
import { useEffect, useMemo, useState, useSyncExternalStore, type ReactNode } from 'react'
import { grantChangeEvent, localGrant } from '../offlineAccess'
import { useLanguage } from '../useLanguage'
import type { IdentityScope } from './identity'
import { idleView, type PeerView } from './model'
import type { Capture } from './scans'
import { subscribeDiscovery, supportsDiscovery } from './support'
import { Access, usePeers } from './usePeers'

type Network = ReturnType<typeof import('./network').createNetwork>
type Panel = typeof import('./PeerPanel').default

function subscribeGrant(change: () => void) {
  window.addEventListener(grantChangeEvent, change)
  window.addEventListener('storage', change)
  return () => {
    window.removeEventListener(grantChangeEvent, change)
    window.removeEventListener('storage', change)
  }
}

// The background link never opens a dialog or asks for camera access.
// Optional code or storage failures cannot unmount the workspace or stop a scan.
function Provider({
  scope,
  children,
  scans,
  hidden,
}: {
  scope: IdentityScope
  children: ReactNode
  scans?: readonly Capture[]
  hidden?: boolean
}) {
  const { language } = useLanguage()
  const [state, setState] = useState<{ scope: IdentityScope; view: PeerView; network: Network }>()
  const [panel, setPanel] = useState<{ component: Panel }>()
  const [open, setOpen] = useState(false)
  const [failed, setFailed] = useState(false)
  const [retry, setRetry] = useState(0)
  const active = state?.scope === scope ? state : undefined
  const supported = useSyncExternalStore(subscribeDiscovery, supportsDiscovery)
  if (hidden && open) setOpen(false)
  useEffect(() => {
    if (scope.role !== 'station' && !scope.generation) return
    let network: Network | undefined
    let disposed = false
    void import('./network')
      .then(({ createNetwork }) => {
        if (disposed) return
        const client = createNetwork(scope, (view) => {
          if (!disposed) setState({ scope, view, network: client })
        })
        network = client
        setState({ scope, view: idleView(scope.role), network: client })
      })
      .catch(() => {
        if (!disposed) setFailed(true)
      })
    return () => {
      disposed = true
      network?.close()
    }
  }, [scope, retry])
  const network = active?.network
  useEffect(() => {
    if (!supported || !network) return
    const timer = window.setTimeout(() => network.discover(), 1000)
    return () => clearTimeout(timer)
  }, [supported, network])
  useEffect(() => {
    if (scans) active?.network.scans(scans)
  }, [active?.network, scans])

  async function show() {
    setOpen(true)
    if (failed && !active) setRetry((n) => n + 1)
    setFailed(false)
    if (panel) return
    try {
      const { default: component } = await import('./PeerPanel')
      setPanel({ component })
    } catch {
      setFailed(true)
    }
  }

  const Dialog = panel?.component
  return (
    <Access.Provider
      value={{ view: active?.view ?? idleView(scope.role), open: () => void show() }}
    >
      {children}
      {open && !hidden && (failed || (scope.role !== 'station' && !scope.generation)) && (
        <p role="alert">
          {language === 'ar'
            ? 'الشبكة المحلية غير متاحة. أعد المحاولة عند الاتصال بالإنترنت.'
            : 'Local network unavailable. Try again when online.'}
        </p>
      )}
      {Dialog && active && open && !hidden && (
        <Dialog
          view={active.view}
          actions={active.network.actions}
          onClose={() => setOpen(false)}
        />
      )}
    </Access.Provider>
  )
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
  return <Provider scope={scope}>{children}</Provider>
}

export function NetworkButton({
  station = false,
  scanning = false,
}: {
  station?: boolean
  scanning?: boolean
}) {
  const peers = usePeers()
  const { language } = useLanguage()
  if (!peers) return null
  const ar = language === 'ar'
  const { devices, totals } = peers.view
  const count = devices.filter((item) => item.phase === 'connected').length
  const label = ar ? 'الشبكة المحلية' : 'Local network'
  const description = count ? (ar ? 'الأجهزة المتصلة' : 'Connected devices') + ' · ' + count : label
  const Icon = count ? Wifi : RadioTower
  if (scanning)
    return count ? (
      <span className="flex items-center gap-1" role="status" aria-label={description}>
        <Wifi size={18} aria-hidden />
        {totals[0] && (
          <span>
            {ar ? 'فريدة' : 'Unique'} {totals[0].unique.toLocaleString(language)}
          </span>
        )}
      </span>
    ) : null
  return (
    <Button
      type="button"
      className={station ? 'icon-button' : 'peer-link'}
      title={description}
      aria-label={label}
      aria-description={description}
      onClick={peers.open}
    >
      <Icon size={20} aria-hidden />
      {count > 0 && <bdi>{count.toLocaleString(language)}</bdi>}
    </Button>
  )
}

export function StationNetwork({
  pairingId,
  date,
  scans,
  scanning,
}: {
  pairingId: string
  date: string
  scans: readonly Capture[]
  scanning: boolean
}) {
  const scope = useMemo(() => ({ role: 'station' as const, pairingId, date }), [pairingId, date])
  return (
    <Provider scope={scope} scans={scans} hidden={scanning}>
      <NetworkButton station scanning={scanning} />
    </Provider>
  )
}
