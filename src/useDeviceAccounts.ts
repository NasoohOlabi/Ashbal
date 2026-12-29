import { useEffect, useMemo, useState } from 'react'
import { createDeviceAccounts, type DeviceAccount } from '@nasooholabi/sanad-core/session'
import { resetWorkspace } from './neon'
import { clearOfflineAccess, offlineAccess } from './offlineAccess'
import { sessionFetch } from './sessionFetch'

export function useDeviceAccounts(currentUserId?: string, enabled = true) {
  const [accounts, setAccounts] = useState<DeviceAccount[]>([])
  const [error, setError] = useState(false)
  const [busy, setBusy] = useState(false)
  const device = useMemo(
    () =>
      createDeviceAccounts({
        origin: window.location.origin,
        fetch: sessionFetch,
        listPath: '/api/device-accounts',
        switchPath: '/api/device-accounts/switch',
        currentUserId: () => currentUserId,
        enabled: () => enabled,
        // Preserve the existing failed-switch error when the browser is offline.
        online: () => true,
        onSwitch: (userId) => {
          if (offlineAccess()?.userId !== userId) clearOfflineAccess()
          resetWorkspace()
        },
      }),
    [currentUserId, enabled],
  )
  useEffect(() => {
    if (!enabled) return
    let active = true
    const controller = new AbortController()
    void device
      .list(controller.signal)
      .then((result) => {
        if (active) setAccounts(result)
      })
      .catch(() => {
        if (active && currentUserId) setError(true)
      })
    return () => {
      active = false
      controller.abort()
    }
  }, [currentUserId, device, enabled])

  async function switchAccount(userId: string) {
    setBusy(true)
    setError(false)
    try {
      const switched = await device.switchAccount(userId)
      if (!switched) setBusy(false)
    } catch {
      setError(true)
      setBusy(false)
    }
  }
  return { accounts, error, busy, switchAccount }
}
