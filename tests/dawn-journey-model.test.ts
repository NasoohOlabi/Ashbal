import assert from 'node:assert/strict'
import { planJourney } from '../src/dawnJourneyModel'

const { test }: { test: (name: string, run: () => void) => void } = await (process.versions.bun &&
!process.env.VITEST
  ? import('node:test')
  : import('vitest-runner'))

const dates = ['2026-11-06', '2026-11-07', '2026-11-08']

function journey(patterns: Record<string, number>, { ar = false, vertical = false } = {}) {
  return planJourney({
    data: {
      dates: dates.slice(0, Object.keys(patterns)[0]?.length ?? 0),
      students: Object.entries(patterns).flatMap(([pattern, count]) =>
        Array.from({ length: count }, (_, index) => ({ id: `${pattern}-${index}`, pattern })),
      ),
    },
    ar,
    vertical,
  })
}

test('dense stations shrink dots and leave room for every halo', () => {
  for (const vertical of [false, true]) {
    const small = journey({ '111': 7 }, { vertical }).days[2].dots
    assert.ok(small.every(({ dotRadius }) => dotRadius === 6.4))

    for (const count of [90, 150]) {
      const { dots } = journey({ '111': count }, { vertical }).days[2]
      assert.equal(dots.length, count)
      for (const [index, dot] of dots.entries()) {
        assert.ok(dot.dotRadius > 0 && dot.dotRadius < 6.4)
        assert.equal(dot.haloRadius, dot.dotRadius * 1.53)
        for (const other of dots.slice(index + 1)) {
          const distance = Math.hypot(dot.x - other.x, dot.y - other.y)
          assert.ok(distance + 1e-8 >= dot.haloRadius + other.haloRadius + 1.4)
        }
      }
    }
  }
})

test('held dots form compact bottom-aligned rows ordered in the reading direction', () => {
  for (const ar of [false, true]) {
    for (const vertical of [false, true]) {
      const { days, layout } = journey({ '101': 24, '111': 66 }, { ar, vertical })
      const [first, second, third] = days
      const spatialOrder = (a: { x: number; y: number }, b: { x: number; y: number }) =>
        a.y - b.y || (ar ? b.x - a.x : a.x - b.x)
      const held = second.dots
        .map((dot, index) => ({ ...dot, index }))
        .filter(({ status }) => status === 'held')
        .sort(spatialOrder)

      assert.equal(second.heldAtStop[0], 24)
      assert.equal(third.heldAtStop[0], 0)
      assert.equal(new Set(held.map(({ y }) => y)).size, 3)
      assert.equal(held.at(-1)?.y, first.y + layout.gridY + layout.gridHeight)
      assert.deepEqual(
        held.map(({ index }) => index),
        held.map(({ index }) => index).sort((a, b) => spatialOrder(first.dots[a], first.dots[b])),
      )
      for (const [index, dot] of held.entries()) {
        assert.equal(dot.stop, 0)
        assert.ok(dot.hitWidth > dot.dotRadius && dot.hitHeight > dot.dotRadius)
        for (const other of held.slice(index + 1)) {
          assert.ok(
            Math.hypot(dot.x - other.x, dot.y - other.y) > dot.dotRadius + other.dotRadius + 1.4,
          )
        }
      }
    }
  }
})

test('inflow counts new and returning attendees since the previous date', () => {
  const { days } = journey({ '110': 2, '101': 3, '011': 4, '001': 1 })
  assert.deepEqual(
    days.map(({ joinedAtStop }) => joinedAtStop),
    [0, 4, 4],
  )
  assert.deepEqual(
    days.map(({ present }) => present),
    [5, 6, 8],
  )
})

test('summary uses unique participants, peak attendance and latest-day retention', () => {
  assert.deepEqual(journey({ '110': 2, '101': 3, '011': 4, '001': 1 }).summary, {
    participants: 10,
    peakDay: 8,
    continuity: 4 / 6,
  })
  assert.deepEqual(journey({ '110': 2, '010': 4, '001': 1 }).summary, {
    participants: 7,
    peakDay: 6,
    continuity: 0,
  })
  assert.deepEqual(journey({ '1': 3 }).summary, { participants: 3, peakDay: 3, continuity: null })
})
