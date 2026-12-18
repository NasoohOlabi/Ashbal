// Negotiate discovery on a normal read. Older servers and offline starts
// must never receive speculative writes. This flag grants no permissions.
let supported = false
const listeners = new Set<() => void>()

export function observePeerSupport(response: Response) {
  const advertised = response.headers.get('x-ashbal-peers') === '1'
  if (supported === advertised) return
  supported = advertised
  for (const listener of listeners) listener()
}

export function supportsDiscovery() {
  return supported
}

export function subscribeDiscovery(listener: () => void) {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}
