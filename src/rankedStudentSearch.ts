import Fuse from 'fuse.js'
import {
  normalizeSearchText,
  phoneDigits,
  studentDisplayName,
  studentSearchOptions,
} from '../shared/studentSearch'
import { normalizeNameKey, studentNameKeys } from '../shared/studentNameKey'

type SearchStudent = Parameters<typeof studentDisplayName>[0] & {
  groupName?: string
  whatsapp?: string | null
  firstName?: string | null
  lastName?: string | null
} & ({ studentId: string } | { id: string })

type Ranking = {
  preference?: (studentId: string) => number | undefined
  attendance?: (studentId: string) => number | undefined
}

const wordsIn = (text: string) => text.match(/[\p{L}\p{N}]+/gu) ?? []
const matchPriority = { exact: 0, name: 1, group: 2 }

function transposedPrefix(word: string, term: string) {
  if (term.length < 4 || word.length < term.length) return false
  let mismatch = 0
  while (mismatch < term.length && word[mismatch] === term[mismatch]) mismatch++
  return (
    mismatch < term.length - 1 &&
    word[mismatch] === term[mismatch + 1] &&
    word[mismatch + 1] === term[mismatch] &&
    word.startsWith(term.slice(mismatch + 2), mismatch + 2)
  )
}

function wordPrefixCost(words: string[], terms: string[], longestFirst: string[]) {
  if (terms.length === 1) {
    const [term] = terms
    if (words.some((word) => word.startsWith(term))) return 0.06
    if (words.some((word) => transposedPrefix(word, term))) return 0.26
    return undefined
  }
  if (terms.length > words.length) return undefined

  let matched = 0
  for (const word of words) {
    if (word.startsWith(terms[matched])) matched++
    if (matched === terms.length) return 0.08
  }

  // Match longer prefixes first so a short prefix cannot consume another term's only match.
  const used = new Set<number>()
  for (const term of longestFirst) {
    const index = words.findIndex((word, index) => !used.has(index) && word.startsWith(term))
    if (index === -1) return undefined
    used.add(index)
  }
  return 0.12
}

function bounded(value: number | undefined) {
  return typeof value === 'number' && Number.isFinite(value) ? Math.max(0, Math.min(1, value)) : 0
}

// Reuse the search while its input list and default order stay the same.
export function createStudentSearch<T extends SearchStudent>(
  students: T[],
  { roster = false }: { roster?: boolean } = {},
) {
  let search: ReturnType<typeof indexStudents<T>> | undefined
  return (query: string, ranking?: Ranking): T[] => {
    if (!query.trim()) return students
    search ??= indexStudents(students, roster)
    return search(query, ranking)
  }
}

function indexStudents<T extends SearchStudent>(students: T[], roster: boolean) {
  const labels: string[] = []
  const indexes = new Map<string, number>()
  function indexOf(label: string) {
    const previous = indexes.get(label)
    if (previous !== undefined) return previous
    const index = labels.length
    labels.push(label)
    indexes.set(label, index)
    return index
  }

  const entries = students.map((student, order) => {
    const name = normalizeSearchText(student.name)
    const label = student.nameQualifier ? normalizeSearchText(studentDisplayName(student)) : name
    const group = roster && student.groupName ? normalizeSearchText(student.groupName) : ''
    return {
      student,
      studentId: 'studentId' in student ? student.studentId : student.id,
      order,
      name,
      label,
      nameKeys: studentNameKeys(student.name, student.firstName, student.lastName),
      labelKey: normalizeNameKey(studentDisplayName(student)),
      words: wordsIn(label),
      labelIndex: indexOf(label),
      group,
      groupIndex: group ? indexOf(group) : -1,
      phone: roster && student.whatsapp ? phoneDigits(student.whatsapp) : '',
    }
  })
  let fuse: Fuse<string> | undefined

  type Match = { entry: (typeof entries)[number]; kind: keyof typeof matchPriority; cost: number }
  function textMatches(term: string, terms: string[], key: string) {
    const shortest = term.length < 3
    const longestFirst = [...terms].sort((a, b) => b.length - a.length)
    const numericTerms = terms.filter((word) => /^\p{N}+$/u.test(word))
    const scores = new Map<number, number>()
    if (!shortest) {
      fuse ??= new Fuse(labels, {
        ...studentSearchOptions(term),
        includeScore: true,
        ignoreFieldNorm: true,
        isCaseSensitive: true,
        shouldSort: false,
      })
      for (const { refIndex, score } of fuse.search(term)) {
        if (score !== undefined) scores.set(refIndex, score)
      }
    }

    const matches: Match[] = []
    for (const entry of entries) {
      const { name, label, nameKeys, labelKey, words, labelIndex, group, groupIndex } = entry
      const exact = nameKeys.includes(key) || labelKey === key || name === term || label === term
      const position = label.indexOf(term)
      let cost: number | undefined
      if (exact) cost = 0
      else if (position === 0) cost = 0.025
      else if (position > 0) cost = label[position - 1] === ' ' ? 0.06 : 0.12
      else if (nameKeys.some((name) => name.startsWith(key))) cost = 0.025
      else if (nameKeys.some((name) => name.includes(key)) || labelKey.includes(key)) cost = 0.12
      else if (
        !shortest &&
        numericTerms.every((number) => words.some((word) => word.includes(number)))
      ) {
        cost = wordPrefixCost(words, terms, longestFirst)
        const score = scores.get(labelIndex)
        if (score !== undefined) cost = Math.min(cost ?? Infinity, 0.22 + score * 0.8)
      }
      if (cost !== undefined) matches.push({ entry, kind: exact ? 'exact' : 'name', cost })
      else if (shortest ? group.includes(term) : scores.has(groupIndex))
        matches.push({ entry, kind: 'group', cost: 0 })
    }
    return matches
  }

  // Reuse text matches when an attendance mark or a selection changes the ranking signals.
  let last: { term: string; key: string; matches: ReturnType<typeof textMatches> } | undefined
  return (query: string, { preference, attendance }: Ranking = {}): T[] => {
    if (roster) {
      const number = phoneDigits(query)
      if (number)
        return entries.filter(({ phone }) => phone.includes(number)).map(({ student }) => student)
    }
    const term = normalizeSearchText(query)
    const terms = wordsIn(term)
    const key = normalizeNameKey(query)
    if (!key || !terms.length) return []
    if (last?.term !== term || last.key !== key)
      last = { term, key, matches: textMatches(term, terms, key) }
    const ranked = last.matches.map(({ entry, kind, cost }) => ({
      entry,
      kind,
      // These small boosts settle ambiguity within the same match tier.
      cost:
        cost -
        0.16 * bounded(preference?.(entry.studentId)) -
        (kind === 'group' ? 0 : 0.04 * bounded(attendance?.(entry.studentId))),
    }))
    ranked.sort(
      (a, b) =>
        matchPriority[a.kind] - matchPriority[b.kind] ||
        a.cost - b.cost ||
        a.entry.order - b.entry.order,
    )
    return ranked.map(({ entry }) => entry.student)
  }
}
