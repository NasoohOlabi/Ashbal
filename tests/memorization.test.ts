import { expect, test } from 'vitest-runner'
import counts from '../shared/verseCounts.json'
import { divisions, projectHistory, searchMushaf } from '../src/memorizationModel'

const entry = { id: 'saved', memorizedOn: '2026-01-03', enrollmentId: 'winter' }

test('the 30 map sections cover every page once, and every verse maps to one page', () => {
  const pages = Array.from({ length: 604 }, (_, i) => ({ ...entry, page: i + 1 }))
  const model = projectHistory({ pages, partials: [], enrollments: [] }, '')
  expect(divisions).toHaveLength(30)
  expect(
    divisions.flatMap((d) => Array.from({ length: d.last - d.first + 1 }, (_, i) => d.first + i)),
  ).toEqual(pages.map((p) => p.page))
  expect(model.surahs.map((s) => s.covered)).toEqual(counts)
  for (const s of model.surahs) {
    expect(
      s.parts.flatMap((p) => Array.from({ length: p.to - p.from + 1 }, (_, i) => p.from + i)),
    ).toEqual(Array.from({ length: s.verses }, (_, i) => i + 1))
  }
  expect(searchMushaf(model, '٥٩٢').pages.map((p) => p.page)).toEqual([592])
  expect(searchMushaf(model, 'الأعلى').surahs[0].number).toBe(87)
})
test('a shared page counts once globally and never for a course covering just part', () => {
  const data = {
    pages: [
      { ...entry, page: 591 },
      {
        ...entry,
        page: 592,
        enrollmentId: null,
        parts: [
          { ...entry, surah: 87 },
          { ...entry, surah: 88, enrollmentId: 'summer' },
        ],
      },
    ],
    partials: [],
    enrollments: [],
  }
  const all = projectHistory(data, '')
  expect(all.pages.filter((p) => p.complete)).toHaveLength(2)
  expect(all.surahs.filter((s) => s.complete).map((s) => s.number)).toEqual([86, 87, 88])
  const winter = projectHistory(data, 'winter')
  expect(winter.pages.filter((p) => p.complete)).toHaveLength(1)
  expect(winter.surahs.filter((s) => s.complete).map((s) => s.number)).toEqual([86, 87])
})
