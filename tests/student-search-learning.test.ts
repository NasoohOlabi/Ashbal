import { afterEach, beforeEach, expect, test, vi } from 'vitest-runner'
import { createSearchEpisode } from '../src/useStudentSearchLearning'

let data: Map<string, string>

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(new Date('2026-12-01T10:00:00Z'))
  data = new Map()
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => data.set(key, value),
  })
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

function counters() {
  const [encoded] = data.values()
  const stats: unknown = JSON.parse(encoded)
  return Object.values(stats ?? {})
}

test('a quick click records the displayed rank and only changes the next search', () => {
  const scope = 'teacher-a:course-a'
  const ordered = ['one', 'two', 'three', 'four']
  const episode = createSearchEpisode(scope, 'Mira')
  episode.observe(ordered)
  episode.select('four')
  episode.select('four')
  episode.select('two')
  vi.advanceTimersByTime(450)
  expect(episode.preference('four')).toBe(0)
  expect(counters()).toEqual([
    expect.objectContaining({
      searches: 1,
      empty: 0,
      converted: 1,
      selections: 2,
      rankSum: 6,
      reciprocalRankSum: 0.25,
    }),
  ])
  expect([...data.keys(), ...data.values()].join('')).not.toMatch(/Mira|teacher-a|four/)
  expect(createSearchEpisode(scope, '  MÍRA ').preference('four')).toBeCloseTo(0.25)
  expect(createSearchEpisode(scope, 'Mar').preference('four')).toBe(0)
  expect(createSearchEpisode('teacher-b:course-a', 'Mira').preference('four')).toBe(0)
})

test('the heartbeat counts one settled list and excludes literal phone lookups and cancelled typing', () => {
  const scope = 'teacher-a:roster'
  const incomplete = createSearchEpisode(scope, 'Mi')
  incomplete.observe(['one'])
  incomplete.cancel()
  const empty = createSearchEpisode(scope, 'Mira')
  empty.observe(['one'])
  vi.advanceTimersByTime(300)
  empty.observe([])
  vi.advanceTimersByTime(200)
  expect(data.size).toBe(0)
  empty.observe([])
  vi.advanceTimersByTime(200)
  const phone = createSearchEpisode(scope, '+٩٦٣ ٩٤٤')
  phone.observe(['one'])
  phone.select('one')
  vi.advanceTimersByTime(450)
  expect(counters()).toEqual([
    expect.objectContaining({
      searches: 1,
      empty: 1,
      converted: 0,
      selections: 0,
      reciprocalRankSum: 0,
    }),
  ])
})

test('preference fades and updates from independently created searches', () => {
  const scope = 'teacher-a:attendance'
  const first = createSearchEpisode(scope, 'Mira')
  const other = createSearchEpisode(scope, 'Mira')
  first.select('four', ['one', 'two', 'three', 'four'])
  other.select('one', ['one', 'two', 'three', 'four'])
  expect(counters()).toEqual([
    expect.objectContaining({
      searches: 2,
      converted: 2,
      selections: 2,
      rankSum: 5,
      reciprocalRankSum: 1.25,
    }),
  ])
  vi.setSystemTime(new Date('2026-12-15T10:00:00Z'))
  expect(createSearchEpisode(scope, 'Mira').preference('four')).toBeCloseTo(0.125)
  vi.setSystemTime(new Date('2027-03-15T10:00:00Z'))
  expect(createSearchEpisode(scope, 'Mira').preference('four')).toBe(0)
})

test('storage denial still learns in memory without throwing', () => {
  vi.stubGlobal('localStorage', {
    getItem: () => {
      throw new Error('Access denied')
    },
    setItem: () => {
      throw new Error('Access denied')
    },
  })
  const scope = 'denied:roster'
  createSearchEpisode(scope, 'Mira').select('four', ['four'])
  expect(createSearchEpisode(scope, 'Mira').preference('four')).toBeCloseTo(0.25)
})
