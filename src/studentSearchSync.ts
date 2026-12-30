import { z } from 'zod'
import { accountFetch } from './accountRequest'

const path = '/api/student-search'
const votePrefix = 'ashbal-student-search:votes:v1:'
const hintPrefix = 'ashbal-student-search:hints:v1:'
const retention = 90 * 24 * 60 * 60 * 1000
const hintRetention = 24 * 60 * 60 * 1000
const foregroundInterval = 60 * 1000
const maximumPending = 256
const batchSize = 50
const queryHash = z.string().regex(/^[a-f0-9]{64}$/)
const selectionSchema = z.object({ queryHash, studentId: z.uuid() })
const voteSchema = selectionSchema.extend({ observedAt: z.number().int().positive() })
const hintsSchema = z.object({
  hints: z.array(selectionSchema.extend({ weight: z.number().min(0).max(1) })).max(2_000),
})
const hintCacheSchema = hintsSchema.extend({ fetchedAt: z.number().int().positive() })
const ackSchema = z.object({ accepted: z.literal(true) })

type Vote = z.infer<typeof voteSchema>
type Hints = Map<string, Map<string, number>>

const activeAccounts = new Map<string, ReturnType<typeof accountSync>>()

export async function hashStudentSearch(term: string) {
  try {
    const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(term))
    return Array.from(new Uint8Array(bytes), (byte) => byte.toString(16).padStart(2, '0')).join('')
  } catch {
    return undefined
  }
}

function accountPrefix(userId: string) {
  return `${votePrefix}${encodeURIComponent(userId)}:`
}

function parseStoredVote(value: string) {
  try {
    return voteSchema.safeParse(JSON.parse(value)).data
  } catch {
    return undefined
  }
}

function pendingVotes(userId: string) {
  const prefix = accountPrefix(userId)
  const cutoff = Date.now() - retention
  const entries: { key: string; vote: Vote }[] = []
  for (const key of Object.keys(localStorage)) {
    if (!key.startsWith(votePrefix)) continue
    const encoded = localStorage.getItem(key)
    if (!encoded) continue
    const vote = parseStoredVote(encoded)
    if (!vote || vote.observedAt < cutoff) localStorage.removeItem(key)
    else if (key.startsWith(prefix)) entries.push({ key, vote })
  }
  entries.sort((a, b) => b.vote.observedAt - a.vote.observedAt || a.key.localeCompare(b.key))
  for (const { key } of entries.slice(maximumPending)) localStorage.removeItem(key)
  return entries.slice(0, maximumPending)
}

export function queueStudentSearchVote(userId: string, value: Vote) {
  const vote = voteSchema.safeParse(value).data
  if (!vote) return
  try {
    // An acknowledgment removes only the keys it read, even if a newer choice arrives meanwhile.
    localStorage.setItem(`${accountPrefix(userId)}${crypto.randomUUID()}`, JSON.stringify(vote))
    activeAccounts.get(userId)?.schedule(250)
    pendingVotes(userId)
  } catch {
    // Device search still works when browser storage is unavailable.
  }
}

function indexHints({ hints, fetchedAt }: z.infer<typeof hintCacheSchema>) {
  const index: Hints = new Map()
  for (const { queryHash, studentId, weight } of hints) {
    const students = index.get(queryHash) ?? new Map<string, number>()
    students.set(studentId, weight)
    index.set(queryHash, students)
  }
  return { index, fetchedAt }
}

function freshHints(fetchedAt: number) {
  const age = Date.now() - fetchedAt
  return age >= 0 && age < hintRetention
}

function readHintCache(key: string) {
  try {
    const cached = hintCacheSchema.safeParse(JSON.parse(localStorage.getItem(key) ?? 'null')).data
    if (cached && freshHints(cached.fetchedAt)) return indexHints(cached)
  } catch {
    // A damaged or inaccessible cache can be replaced on the next authorized read.
  }
  removeHintCache(key)
  return undefined
}

function removeHintCache(key: string) {
  try {
    localStorage.removeItem(key)
  } catch {
    // Memory still follows the current session.
  }
}

function accountSync(userId: string) {
  const controller = new AbortController()
  const { signal } = controller
  const hintKey = `${hintPrefix}${encodeURIComponent(userId)}`
  let hints = readHintCache(hintKey)
  let loadingHints: Promise<void> | undefined
  let lastRefreshAt = 0
  let denialVersion = 0
  let timer: ReturnType<typeof setTimeout> | undefined
  let flushing = false
  let flushAgain = false

  function schedule(delay: number) {
    if (signal.aborted || !navigator.onLine) return
    clearTimeout(timer)
    timer = setTimeout(() => void flush(), delay)
  }

  async function flush() {
    if (flushing) {
      flushAgain = true
      return
    }
    flushing = true
    try {
      if (signal.aborted || !navigator.onLine) return
      const byQuery = new Map<string, { vote: Vote; keys: string[] }>()
      for (const { key, vote } of pendingVotes(userId)) {
        const existing = byQuery.get(vote.queryHash)
        if (existing) existing.keys.push(key)
        else byQuery.set(vote.queryHash, { vote, keys: [key] })
      }
      const pending = [...byQuery.values()]
      for (let index = 0; index < pending.length; index += batchSize) {
        if (signal.aborted || !navigator.onLine) return
        const batch = pending.slice(index, index + batchSize)
        const response = await accountFetch(
          path,
          userId,
          { votes: batch.map(({ vote }) => vote) },
          undefined,
          undefined,
          signal,
        )
        if (clearDeniedHints(response) || !response.ok) return
        if (!ackSchema.safeParse(await response.json()).success) return
        for (const { keys } of batch) for (const key of keys) localStorage.removeItem(key)
      }
    } catch {
      // The next reconnect, selection or workspace load can retry the same votes.
    } finally {
      flushing = false
      if (flushAgain) {
        flushAgain = false
        schedule(0)
      }
    }
  }

  function clearDeniedHints(response: Response) {
    if (signal.aborted || (response.status !== 401 && response.status !== 403)) return false
    denialVersion++
    hints = undefined
    removeHintCache(hintKey)
    return true
  }

  async function loadHints() {
    lastRefreshAt = Date.now()
    const version = denialVersion
    try {
      const response = await accountFetch(path, userId, undefined, undefined, undefined, signal)
      if (clearDeniedHints(response) || !response.ok) return
      const payload = hintsSchema.parse(await response.json())
      if (signal.aborted || version !== denialVersion) return
      const cached = { ...payload, fetchedAt: Date.now() }
      hints = indexHints(cached)
      localStorage.setItem(hintKey, JSON.stringify(cached))
    } catch {
      // Keep using the last successful hint set when a refresh fails.
    }
  }

  function reconnect() {
    if (signal.aborted || !navigator.onLine) return
    schedule(0)
    loadingHints ??= loadHints().finally(() => {
      loadingHints = undefined
    })
  }

  function foreground() {
    if (!document.hidden && Date.now() - lastRefreshAt >= foregroundInterval) reconnect()
  }

  function currentWeights(hash: string) {
    if (signal.aborted) return undefined
    if (hints && !freshHints(hints.fetchedAt)) hints = readHintCache(hintKey)
    return hints?.index.get(hash)
  }

  window.addEventListener('online', reconnect)
  window.addEventListener('focus', foreground)
  document.addEventListener('visibilitychange', foreground)
  queueMicrotask(reconnect)
  return {
    schedule,
    async weights(hash: string) {
      const cached = currentWeights(hash)
      if (cached) return cached
      await loadingHints
      return currentWeights(hash)
    },
    stop() {
      clearTimeout(timer)
      window.removeEventListener('online', reconnect)
      window.removeEventListener('focus', foreground)
      document.removeEventListener('visibilitychange', foreground)
      controller.abort()
    },
  }
}

export function startStudentSearchSync(userId: string) {
  const sync = accountSync(userId)
  activeAccounts.set(userId, sync)
  return () => {
    sync.stop()
    if (activeAccounts.get(userId) === sync) activeAccounts.delete(userId)
  }
}

export function sharedStudentSearchWeights(userId: string, hash: string) {
  return activeAccounts.get(userId)?.weights(hash)
}
