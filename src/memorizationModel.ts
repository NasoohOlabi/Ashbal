import { z } from 'zod'
import offsets from '../shared/mushaf.json'
import { rankStudents } from '../shared/studentSearch'
import { surahChoices, pointDigits } from './pointPages'

const credit = z.object({ memorizedOn: z.iso.date(), enrollmentId: z.string().nullable() })
const storedPage = credit.extend({
  id: z.string(),
  page: z.number().int().min(1).max(604),
  parts: z.array(credit.extend({ surah: z.number().int().min(1).max(114) })).nullish(),
})
export const studentSchema = z.object({
  pages: z.array(storedPage),
  partials: z.array(storedPage).default([]),
  enrollments: z.array(
    z.object({
      id: z.string(),
      courseId: z.string(),
      name: z.string(),
      active: z.boolean(),
      open: z.boolean(),
    }),
  ),
})
export type HistoryData = z.infer<typeof studentSchema>
type Credit = z.infer<typeof credit> & { id: string }
export type Selection = { kind: 'surah' | 'page'; number: number }

export const chapters = surahChoices.map((s, i) => ({
  ...s,
  number: i + 1,
  english: offsets.names[i],
  verses: offsets.surahs[i + 1] - offsets.surahs[i],
}))
const leaves = offsets.pages.slice(0, -1).map((start, i) => {
  const page = i + 1
  const parts = chapters
    .filter((s) => s.firstPage <= page && s.lastPage >= page)
    .map((s) => {
      const first = offsets.surahs[s.number - 1]
      return {
        page,
        surah: s.number,
        from: Math.max(1, start - first + 1),
        to: Math.min(s.verses, offsets.pages[i + 1] - first),
      }
    })
  return { page, parts }
})
export const divisions = offsets.juz.slice(0, -1).map((start, i) => ({
  number: i + 1,
  first: offsets.pages.findLastIndex((n) => n <= start) + 1,
  // A boundary inside a page belongs to the new juz in the page map.
  last: offsets.pages.findLastIndex((n) => n <= offsets.juz[i + 1]),
}))

export function projectHistory(data: HistoryData, scope: string) {
  const stored = new Map([...data.pages, ...data.partials].map((row) => [row.page, row]))
  const pages = leaves.map((p) => {
    const entry = stored.get(p.page)
    const parts = p.parts.map((part) => {
      const info = entry?.parts ? entry.parts.find((s) => s.surah === part.surah) : entry
      const record: Credit | undefined =
        entry && info
          ? { id: entry.id, memorizedOn: info.memorizedOn, enrollmentId: info.enrollmentId }
          : undefined
      return {
        ...part,
        record,
        visible: Boolean(record && (!scope || record.enrollmentId === scope)),
      }
    })
    return {
      ...p,
      parts,
      complete: parts.every((x) => x.visible),
      some: parts.some((x) => x.visible),
    }
  })
  const surahs = chapters.map((s) => {
    const parts = pages
      .slice(s.firstPage - 1, s.lastPage)
      .flatMap((p) => p.parts.filter((x) => x.surah === s.number))
    const covered = parts.reduce((n, x) => (x.visible ? n + x.to - x.from + 1 : n), 0)
    return { ...s, parts, covered, complete: covered === s.verses }
  })
  return { pages, surahs }
}
export type Projection = ReturnType<typeof projectHistory>
export function searchMushaf(model: Projection, value: string) {
  const term = pointDigits(value.trim()).replace(/^سورة\s+/, '')
  if (!term) return model
  const numeric = /^\d+$/.test(term)
  const surahs = numeric
    ? model.surahs.filter(
        (s) => s.number === Number(term) || s.parts.some((p) => p.page === Number(term)),
      )
    : rankStudents(
        model.surahs.map((s) => ({ ...s, name: s.name + ' ' + s.english })),
        term,
      ).map((s) => model.surahs[s.number - 1])
  const ids = new Set(surahs.map((s) => s.number))
  return {
    surahs,
    pages: model.pages.filter((p) =>
      numeric ? p.page === Number(term) : p.parts.some((x) => ids.has(x.surah)),
    ),
  }
}
