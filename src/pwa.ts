import { createPwaUpdates } from '@nasooholabi/sanad-core/pwa'
import { useEffect } from 'react'

let updates: ReturnType<typeof createPwaUpdates> | undefined
function coordinator() {
  const build = document.querySelector<HTMLMetaElement>('meta[name="ashbal-pwa-build"]')?.content
  return (updates ??= createPwaUpdates({
    enabled: supportsPwaUpdates(),
    scriptURL: `${import.meta.env.BASE_URL}sw.js`,
    ...(build !== undefined ? { build } : {}),
    protocol: { check: 'ashbal-pwa-build-check', ready: 'ashbal-pwa-update-ready' },
  }))
}

export function supportsPwaUpdates() {
  return import.meta.env.PROD && 'serviceWorker' in navigator
}

export function hasReadyPwaUpdate() {
  return updates?.hasReadyPwaUpdate() ?? false
}

export function checkForPwaUpdateOnNavigation() {
  updates?.checkForPwaUpdateOnNavigation()
}

export function checkForPwaUpdate() {
  updates?.checkForPwaUpdate()
}

export function schedulePwaRegistration() {
  if (supportsPwaUpdates()) coordinator().schedulePwaRegistration()
}

export function foregroundReady() {
  updates?.foregroundReady()
}

export function usePwaRegistration(ready = true) {
  useEffect(() => {
    if (ready) foregroundReady()
  }, [ready])
}
