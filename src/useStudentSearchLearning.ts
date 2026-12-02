import { useLayoutEffect, useMemo } from 'react'
import { z } from 'zod'
import { normalizeSearchText, phoneDigits } from '../shared/studentSearch'

const retention = 90 * 24 * 60 * 60 * 1000
const selectionHalfLife = 14 * 24 * 60 * 60 * 1000
const maximumQueries = 64
const maximumResults = 64
const count = z.number().int().nonnegative()
const resultSchema = z.object({ viewed: count, selected: count, lastSelectedAt: count.optional() })
const searchSchema = z.object({
  updatedAt: count,
  searches: count,
  empty: count,
  converted: count,
  selections: count,
  rankSum: count,
  reciprocalRankSum: z.number().nonnegative(),
  results: z.record(z.string(), resultSchema),
})
const historySchema = z.record(z.string(), searchSchema)
type History = z.infer<typeof historySchema>
const cache = new Map<string, { encoded: string | null; history: History }>()

function fingerprint(text: string) {
  let first = 2166136261
  let second = 5381
  for (let index = 0; index < text.length; index++) {
    const character = text.charCodeAt(index)
    first = Math.imul(first ^ character, 16777619)
    second = Math.imul(second, 33) ^ character
  }
  return `${(first >>> 0).toString(36)}-${(second >>> 0).toString(36)}`
}

function read(key: string) {
  const cached = cache.get(key)
  try {
    const encoded = localStorage.getItem(key)
    if (cached?.encoded === encoded) return cached.history
    const parsed: unknown = encoded === null ? {} : JSON.parse(encoded)
    const history = historySchema.safeParse(parsed).data ?? {}
    cache.set(key, { encoded, history })
    return history
  } catch {
    return cached?.history ?? {}
  }
}

function write(key: string, history: History) {
  const encoded = JSON.stringify(history)
  try {
    localStorage.setItem(key, encoded)
    cache.set(key, { encoded, history })
  } catch {
    cache.set(key, { encoded: cache.get(key)?.encoded ?? null, history })
  }
}

export function createSearchEpisode(scope: string, queryText: string) {
  const normalized = normalizeSearchText(queryText)
  const term =
    scope && normalized.length <= 256 && /\p{L}/u.test(normalized) && !phoneDigits(queryText)
      ? normalized
      : ''
  const key = `ashbal-student-search:v1:${fingerprint(scope)}`
  const query = fingerprint(`${scope}\0${term}`)
  const studentKey = (id: string) => fingerprint(`${scope}\0${id}`)
  const previous = term ? read(key)[query] : undefined
  const now = Date.now()
  const preference = (id: string) => {
    if (!previous || now - previous.updatedAt > retention) return 0
    const result = previous.results[studentKey(id)]
    if (!result?.selected || result.lastSelectedAt === undefined) return 0
    const conversion = result.selected / (Math.max(result.selected, result.viewed) + 3)
    const age = Math.max(0, now - result.lastSelectedAt)
    return Math.max(conversion, 0.25) * 0.5 ** (age / selectionHalfLife)
  }

  let visible: readonly string[] | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  let recorded = false
  const exposed = new Set<string>()
  const selected = new Set<string>()

  function cancel() {
    clearTimeout(timer)
    timer = undefined
  }

  function record(list: readonly string[], selection?: { id: string; rank: number }) {
    cancel()
    if (recorded && !selection) return
    const now = Date.now()
    const stored = read(key)
    const history = Object.fromEntries(
      Object.entries(stored)
        .filter(([id, value]) => id !== query && now - value.updatedAt <= retention)
        .sort(([, a], [, b]) => b.updatedAt - a.updatedAt)
        .slice(0, maximumQueries - 1),
    )
    const saved = stored[query]
    const current = saved && now - saved.updatedAt <= retention ? saved : undefined
    const stats = searchSchema.parse(
      current ?? {
        updatedAt: now,
        searches: 0,
        empty: 0,
        converted: 0,
        selections: 0,
        rankSum: 0,
        reciprocalRankSum: 0,
        results: {},
      },
    )
    stats.updatedAt = now
    if (!recorded) {
      stats.searches++
      if (!list.length) stats.empty++
      for (const id of list.slice(0, maximumResults)) {
        if (exposed.has(id)) continue
        exposed.add(id)
        const bucket = studentKey(id)
        const result = stats.results[bucket] ?? { viewed: 0, selected: 0 }
        stats.results[bucket] = { ...result, viewed: result.viewed + 1 }
      }
      recorded = true
    }
    if (selection) {
      if (selected.size === 1) {
        stats.converted++
        stats.reciprocalRankSum += 1 / selection.rank
      }
      stats.selections++
      stats.rankSum += selection.rank
      const bucket = studentKey(selection.id)
      const wasExposed = exposed.has(selection.id)
      const result = stats.results[bucket] ?? { viewed: Number(wasExposed), selected: 0 }
      stats.results[bucket] = {
        viewed: result.viewed + Number(!wasExposed),
        selected: result.selected + 1,
        lastSelectedAt: now,
      }
    }
    stats.results = Object.fromEntries(
      Object.entries(stats.results)
        .sort(([, a], [, b]) => b.selected - a.selected || b.viewed - a.viewed)
        .slice(0, maximumResults),
    )
    write(key, { ...history, [query]: stats })
  }

  return {
    preference,
    observe(ids: readonly string[]) {
      if (!term) return
      if (visible?.length === ids.length && visible.every((id, index) => id === ids[index])) {
        if (timer !== undefined || recorded) return
      }
      visible = ids
      if (recorded) return
      cancel()
      timer = setTimeout(() => record(ids), 400)
    },
    select(id: string, ids = visible) {
      if (!term || !ids || selected.has(id)) return
      const index = ids.indexOf(id)
      if (index < 0) return
      selected.add(id)
      record(ids, { id, rank: index + 1 })
    },
    cancel,
  }
}

export function useStudentSearchLearning(scope: string, query: string) {
  const text = query.trim()
  const search = useMemo(() => createSearchEpisode(scope, text), [scope, text])
  useLayoutEffect(() => search.cancel, [search])
  return search
}
