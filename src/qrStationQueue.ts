import { useCallback, useEffect, useRef, useState } from 'react'
import { z } from 'zod'
import { notifyStationCapture } from './peers/capture'
import { metric } from './peers/metrics'
import { purgeStationIdentity } from './peers/purge'
import { observePeerSupport } from './peers/support'

const sequenceLimit = 2147483647
const maxPendingScans = 1000
const sequenceSchema = z.number().int().positive().max(sequenceLimit)
const pairingIdSchema = z.string().regex(/^[A-Za-z0-9_-]{43}$/)
const cardSchema = z.string().regex(/^ABQ1\.[A-Za-z0-9_-]{21}[AQgw]$/)
const scopeSchema = z.object({
  pairingId: pairingIdSchema,
  date: z.iso.date(),
})
const stationStatusSchema = scopeSchema.extend({
  courseName: z.string(),
  expiresAt: z.iso.datetime(),
  nextSequence: sequenceSchema,
  name: z.string().optional(),
  enabled: z.boolean(),
})
const scanSchema = scopeSchema.extend({
  sequence: sequenceSchema.lt(sequenceLimit),
  qr: cardSchema,
})
const outcomeSchema = z.object({
  outcome: z.enum(['submitted', 'saved', 'already_present', 'ask_staff']),
})
const queueSchema = z.object({
  revision: z.number().int().nonnegative(),
  authorityRevision: z.number().int().nonnegative(),
  station: stationStatusSchema.nullable(),
  scans: z.array(scanSchema),
  needsReview: z.number().int().nonnegative(),
})
type StationStatus = z.infer<typeof stationStatusSchema>
type StationScan = z.infer<typeof scanSchema>
type Scope = z.infer<typeof scopeSchema>
type Queue = z.infer<typeof queueSchema>
type Outcome = z.infer<typeof outcomeSchema>['outcome']
type Feedback = {
  scan: Pick<StationScan, 'sequence' | 'pairingId' | 'date'>
  outcome: Outcome | 'queued'
}

const emptyQueue: Queue = {
  revision: 0,
  authorityRevision: 0,
  station: null,
  scans: [],
  needsReview: 0,
}
const storeName = 'station'
const queueKey = 'queue'

function openQueue(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open('ashbal-qr-station', 1)
    request.onupgradeneeded = () => request.result.createObjectStore(storeName)
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
}

async function stationQueue(update?: (queue: Queue) => Queue): Promise<Queue> {
  const db = await openQueue()
  try {
    return await new Promise((resolve, reject) => {
      const tx = update
        ? db.transaction(storeName, 'readwrite', { durability: 'strict' })
        : db.transaction(storeName)
      const store = tx.objectStore(storeName)
      const request = store.get(queueKey)
      let next = emptyQueue
      let retired: Scope | undefined
      request.onsuccess = () => {
        const parsed = queueSchema.safeParse(request.result ?? emptyQueue)
        if (!parsed.success) {
          tx.abort()
          return
        }
        const current = parsed.data
        next = update?.(current) ?? current
        if (next !== current) {
          if (
            current.station &&
            (!sameScope(current.station, next.station) ||
              (current.station.enabled && !next.station?.enabled))
          ) {
            const { pairingId, date } = current.station
            retired = { pairingId, date }
          }
          next = { ...next, revision: current.revision + 1 }
          store.put(next, queueKey)
        }
      }
      tx.oncomplete = () => {
        if (retired) void purgeStationIdentity({ role: 'station', ...retired }).catch(() => {})
        resolve(next)
      }
      tx.onabort = () => reject(tx.error ?? new Error('Station storage unavailable'))
    })
  } finally {
    db.close()
  }
}

function sameScope(left: Scope | null, right: Scope | null) {
  return left?.pairingId === right?.pairingId && left?.date === right?.date
}

function sameHead(queue: Queue, scan: StationScan) {
  const first = queue.scans[0]
  return first?.sequence === scan.sequence && first.qr === scan.qr && sameScope(first, scan)
}

function updateAuthority(queue: Queue, station: StationStatus | null): Queue {
  const changedScope = !sameScope(queue.station, station)
  return {
    ...queue,
    authorityRevision: queue.authorityRevision + 1,
    station,
    scans: changedScope ? [] : queue.scans,
    needsReview: queue.needsReview + (changedScope ? queue.scans.length : 0),
  }
}

function observeAuthority(queue: Queue, station: StationStatus | null): Queue {
  if (!queue.station || !station || !sameScope(queue.station, station)) {
    return queue.station || station ? updateAuthority(queue, station) : queue
  }
  const nextSequence = queue.scans.length
    ? queue.station.nextSequence
    : Math.max(queue.station.nextSequence, station.nextSequence)
  const previous = queue.station
  if (
    previous.nextSequence === nextSequence &&
    previous.enabled === station.enabled &&
    previous.expiresAt === station.expiresAt &&
    previous.name === station.name &&
    previous.courseName === station.courseName
  )
    return queue
  return updateAuthority(queue, { ...station, nextSequence })
}

function resolveSequenceConflict(queue: Queue, scan: StationScan, station: StationStatus) {
  if (!sameHead(queue, scan) || !sameScope(station, scan) || station.nextSequence <= scan.sequence)
    return observeAuthority(queue, station)
  // This head was refused and its sequence is already occupied. Nothing behind it has been sent.
  const remaining = queue.scans.slice(1)
  const nextSequence = station.nextSequence + remaining.length
  if (nextSequence > sequenceLimit) return queue
  return {
    ...updateAuthority(queue, { ...station, nextSequence }),
    scans: remaining.map((item, index) => ({ ...item, sequence: station.nextSequence + index })),
    needsReview: queue.needsReview + 1,
  }
}

class StationRequestError extends Error {
  constructor(readonly status: number) {
    super(String(status))
  }
}

async function request(path: 'pair' | 'status' | 'scan', body?: StationScan | { code: string }) {
  const response = await fetch(`/attendance-station/${path}`, {
    ...(body
      ? {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        }
      : {}),
    cache: 'no-store',
    signal: AbortSignal.timeout(15000),
  })
  if (!response.ok) throw new StationRequestError(response.status)
  if (path !== 'scan') observePeerSupport(response)
  return response.json()
}

function denied(error: unknown) {
  return error instanceof StationRequestError && [401, 403, 410].includes(error.status)
}

function accepting(station: StationStatus | null) {
  return !!station?.enabled && Date.parse(station.expiresAt) > Date.now()
}

export async function readPendingStationScans(scope: Scope) {
  const { station, scans } = await stationQueue()
  return sameScope(station, scope) && accepting(station) ? scans : []
}

export function useQrStationQueue(mounted: boolean, pairingRequested: boolean) {
  const [queue, setQueue] = useState(emptyQueue)
  const [feedback, setFeedback] = useState<Feedback | null>(null)
  const [issue, setIssue] = useState<'storage' | 'conflict' | 'revoked' | null>(null)
  const [expired, setExpired] = useState<string>()
  const checking = useRef(false)
  const pairing = useRef(false)
  const flowing = useRef(false)
  const retryAt = useRef(0)
  const retryDelay = useRef(1000)

  const publish = useCallback((next: Queue) => {
    setQueue((current) => (next.revision > current.revision ? next : current))
  }, [])

  const checkStatus = useCallback(async () => {
    if (checking.current || pairing.current || !navigator.onLine) return
    checking.current = true
    try {
      const previous = await stationQueue()
      let station: StationStatus | null
      try {
        station = stationStatusSchema.parse(await request('status'))
      } catch (error) {
        if (!denied(error)) return
        station = null
      }
      if (pairing.current) return
      const next = await stationQueue((current) =>
        current.authorityRevision === previous.authorityRevision
          ? observeAuthority(current, station)
          : current,
      )
      publish(next)
      if (!next.station && previous.station) setIssue('revoked')
      else if (next.station) setIssue((current) => (current === 'storage' ? null : current))
    } catch {
      setIssue('storage')
    } finally {
      checking.current = false
    }
  }, [publish])

  const flush = useCallback(async () => {
    if (flowing.current || pairing.current || !navigator.onLine || Date.now() < retryAt.current)
      return
    flowing.current = true
    try {
      await navigator.locks.request(
        'ashbal-qr-station-delivery',
        { ifAvailable: true },
        async (lock) => {
          if (!lock) return
          while (!pairing.current && navigator.onLine) {
            const current = await stationQueue()
            publish(current)
            const scan = current.scans[0]
            if (!scan || !current.station?.enabled) return
            let outcome: Outcome
            const started = performance.now()
            try {
              outcome = outcomeSchema.parse(await request('scan', scan)).outcome
            } catch (error) {
              retryAt.current = Date.now() + retryDelay.current
              retryDelay.current = Math.min(15000, retryDelay.current * 2)
              if (denied(error) || (error instanceof StationRequestError && error.status === 423)) {
                const next = await stationQueue((queue) => {
                  if (
                    !sameHead(queue, scan) ||
                    queue.authorityRevision !== current.authorityRevision
                  )
                    return queue
                  if (denied(error)) return updateAuthority(queue, null)
                  return queue.station
                    ? updateAuthority(queue, { ...queue.station, enabled: false })
                    : queue
                })
                publish(next)
                if (!next.station) setIssue('revoked')
              } else if (error instanceof StationRequestError && error.status === 409) {
                setIssue('conflict')
                let station: StationStatus
                try {
                  station = stationStatusSchema.parse(await request('status'))
                } catch {
                  void checkStatus()
                  return
                }
                const next = await stationQueue((queue) =>
                  queue.authorityRevision === current.authorityRevision
                    ? resolveSequenceConflict(queue, scan, station)
                    : queue,
                )
                publish(next)
                if (!sameHead(next, scan)) setIssue(null)
              }
              return
            }
            const elapsed = performance.now() - started
            let acknowledged = false
            const next = await stationQueue((queue) => {
              if (!sameHead(queue, scan)) return queue
              acknowledged = true
              return { ...queue, scans: queue.scans.slice(1) }
            })
            publish(next)
            if (acknowledged) {
              metric('cloudWrites')
              metric('cloudMs', elapsed)
              retryDelay.current = 1000
              setIssue(null)
              const { date, pairingId, sequence } = scan
              setFeedback((previous) =>
                previous?.outcome === 'queued' &&
                next.scans.length > 0 &&
                (previous.scan.sequence !== sequence || !sameScope(previous.scan, scan))
                  ? previous
                  : { scan: { date, pairingId, sequence }, outcome },
              )
            }
          }
        },
      )
    } catch {
      setIssue('storage')
    } finally {
      flowing.current = false
    }
  }, [checkStatus, publish])

  useEffect(() => {
    if (!mounted || pairingRequested) return
    const refresh = () => {
      if (document.hidden) return
      void stationQueue().then(publish, () => setIssue('storage'))
      void checkStatus()
      void flush()
    }
    const reconnect = () => {
      retryAt.current = 0
      refresh()
    }
    refresh()
    const statusTimer = window.setInterval(refresh, 15000)
    window.addEventListener('online', reconnect)
    document.addEventListener('visibilitychange', refresh)
    return () => {
      window.clearInterval(statusTimer)
      window.removeEventListener('online', reconnect)
      document.removeEventListener('visibilitychange', refresh)
    }
  }, [mounted, pairingRequested, checkStatus, flush, publish])

  const hasWaitingScans = queue.scans.length > 0
  useEffect(() => {
    if (!mounted || pairingRequested || !hasWaitingScans) return
    const timer = window.setInterval(() => {
      if (!document.hidden) void flush()
    }, 1000)
    return () => window.clearInterval(timer)
  }, [mounted, pairingRequested, hasWaitingScans, flush])

  const expiresAt = queue.station?.expiresAt
  useEffect(() => {
    if (!expiresAt) return
    let timer: number
    const expire = () => {
      const remaining = Date.parse(expiresAt) - Date.now()
      if (remaining <= 0) setExpired(expiresAt)
      else timer = window.setTimeout(expire, Math.min(remaining, 2147483647))
    }
    timer = window.setTimeout(expire, 0)
    return () => window.clearTimeout(timer)
  }, [expiresAt])

  async function pair(code: string) {
    pairing.current = true
    try {
      const station = stationStatusSchema.parse(await request('pair', { code }))
      const next = await stationQueue((current) => observeAuthority(current, station))
      publish(next)
      setIssue(null)
      retryAt.current = 0
    } finally {
      pairing.current = false
    }
  }

  async function capture(station: StationStatus, qr: string) {
    if (pairing.current) return
    if (!cardSchema.safeParse(qr).success) {
      const { date, pairingId } = station
      setFeedback({ scan: { date, pairingId, sequence: 0 }, outcome: 'ask_staff' })
      return
    }
    try {
      let captured: Feedback['scan'] | undefined
      let enqueued = false
      const next = await stationQueue((queue) => {
        const current = queue.station
        if (!current || !sameScope(current, station) || !accepting(current)) return queue
        const { date, pairingId, nextSequence } = current
        const duplicate = queue.scans.find((scan) => scan.qr === qr)
        if (duplicate) {
          captured = { date, pairingId, sequence: duplicate.sequence }
          return queue
        }
        if (queue.scans.length >= maxPendingScans || nextSequence >= sequenceLimit) return queue
        captured = { date, pairingId, sequence: nextSequence }
        enqueued = true
        return {
          ...queue,
          station: { ...current, nextSequence: nextSequence + 1 },
          scans: [...queue.scans, { ...captured, qr }],
        }
      })
      if (captured && enqueued) notifyStationCapture(captured, next.scans)
      publish(next)
      if (captured) {
        setIssue((current) => (current === 'storage' ? null : current))
        setFeedback({ scan: captured, outcome: 'queued' })
        void flush()
      }
    } catch {
      setIssue('storage')
    }
  }

  return {
    station: queue.station,
    pendingScans: queue.scans,
    paused: !!queue.station && (!queue.station.enabled || expired === expiresAt),
    waiting: queue.scans.length,
    full: queue.scans.length >= maxPendingScans,
    needsReview: queue.needsReview,
    feedback: feedback && sameScope(feedback.scan, queue.station) ? feedback : null,
    issue,
    pair,
    capture,
    clearFeedback: () => setFeedback(null),
  }
}
