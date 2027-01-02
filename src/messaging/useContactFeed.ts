import { useEffect, useEffectEvent, useState, useSyncExternalStore } from 'react'
import { NeonRequestError } from '../neon'
import { accessDenied } from './directMessagesApi'

function subscribeOnline(update: () => void) {
  window.addEventListener('online', update)
  window.addEventListener('offline', update)
  return () => {
    window.removeEventListener('online', update)
    window.removeEventListener('offline', update)
  }
}
export function useMessagesOnline() {
  return useSyncExternalStore(subscribeOnline, () => navigator.onLine)
}

export function unavailable(error: unknown) {
  return accessDenied(error) || (error instanceof NeonRequestError && error.status === 404)
}

// Scope changes remount the caller. Pause during writes so an earlier read
// cannot replace the committed transcript or a newer review.
export function useContactFeed<T>(
  read: (signal: AbortSignal) => Promise<T>,
  receive: (data: T) => void,
  deny: () => void,
  interval: number,
  paused = false,
  scope?: object | null,
) {
  const [version, setVersion] = useState(0)
  const [failed, setFailed] = useState(false)
  const load = useEffectEvent(read)
  const accept = useEffectEvent(receive)
  const invalidate = useEffectEvent(deny)
  useEffect(() => {
    if (paused) return
    const request = new AbortController()
    const { signal } = request
    let timer: ReturnType<typeof setTimeout>
    async function refresh() {
      try {
        const data = await load(signal)
        if (signal.aborted) return
        setFailed(false)
        accept(data)
      } catch (error) {
        if (signal.aborted) return
        if (unavailable(error)) {
          invalidate()
          return
        }
        setFailed(true)
      }
      timer = setTimeout(() => void refresh(), interval)
    }
    void refresh()
    return () => {
      request.abort()
      clearTimeout(timer)
    }
  }, [version, interval, paused, scope])
  return { failed, reload: () => setVersion((value) => value + 1) }
}
