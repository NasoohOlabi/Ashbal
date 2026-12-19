import { useEffect, useRef } from 'react'

function blank() {
  return {
    student: 0,
    teacher: 0,
    from: 0,
    to: 0,
    save: 0,
    other: 0,
    repeats: 0,
    deletes: 0,
    errors: 0,
    seconds: 0,
    selected: 0,
    saved: 0,
  }
}
export function pageUsage(userId: string) {
  let row = blank(),
    last: EventTarget | null = null,
    lastTap = -Infinity,
    lastActivity = -Infinity,
    tick = 0
  let replacements = 0
  function beat(now: number) {
    row.seconds += Math.max(0, Math.min(now, lastActivity + 15000) - tick) / 1000
    tick = now
  }
  function activity() {
    const now = performance.now()
    beat(now)
    lastActivity = now
    return now
  }
  function finish(saved = false) {
    if (lastActivity === -Infinity) return
    beat(performance.now())
    row.seconds = Math.round(row.seconds)
    row.saved = Number(saved)
    if (saved && row.to && !row.selected) replacements = row.deletes ? replacements + 1 : 0
    const body = JSON.stringify(row, (_, v: unknown) =>
      typeof v === 'number' ? Math.min(v, 65535) : v,
    )
    row = blank()
    lastActivity = -Infinity
    last = null
    if (navigator.onLine === false) return
    void fetch('/api/points/usage', {
      method: 'POST',
      keepalive: true,
      headers: { 'Content-Type': 'application/json', 'X-User-Id': userId },
      body,
    }).catch(() => {})
  }
  return {
    finish,
    beat,
    pause() {
      beat(performance.now())
      if (lastActivity !== -Infinity) lastActivity = -15000
    },
    error() {
      activity()
      row.errors++
    },
    input() {
      activity()
    },
    key(id: string, key: string) {
      activity()
      if (id === 'points-to' && (key === 'Backspace' || key === 'Delete')) row.deletes++
    },
    tap(target: Element) {
      const now = activity()
      if (target === last && now - lastTap < 600) row.repeats++
      last = target
      lastTap = now
      if (target.closest('.points-choice')?.querySelector('#points-student')) row.student++
      else if (target.closest('.points-choice')) row.teacher++
      else if (target.id === 'points-from') row.from++
      else if (target.id === 'points-to') {
        row.to++
      } else if (target.closest('button[type=submit]')) row.save++
      else row.other++
    },
    selectEnd(target: HTMLInputElement) {
      if (replacements >= 3 && row.to === 1 && target.value) {
        target.select()
        row.selected = 1
      }
    },
  }
}

export function usePageUsage(enabled: boolean, user: string) {
  const ref = useRef<ReturnType<typeof pageUsage> | null>(null)
  useEffect(() => {
    if (!enabled) return
    const usage = pageUsage(user)
    ref.current = usage
    const timer = setInterval(() => usage.beat(performance.now()), 5000)
    const visibility = () => {
      if (document.hidden) usage.pause()
    }
    const leave = () => usage.finish()
    document.addEventListener('visibilitychange', visibility)
    window.addEventListener('pagehide', leave)
    return () => {
      clearInterval(timer)
      document.removeEventListener('visibilitychange', visibility)
      window.removeEventListener('pagehide', leave)
      leave()
      ref.current = null
    }
  }, [enabled, user])
  return ref
}
