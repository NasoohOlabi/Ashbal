import Fuse from 'fuse.js'
import { normalizeNameKey, studentNameKeys } from './studentNameKey'

export function withNameQualifier(name: string, nameQualifier?: string | null) {
  return nameQualifier ? `${name} (${nameQualifier})` : name
}

export function studentDisplayName(student: { name: string; nameQualifier?: string | null }) {
  return withNameQualifier(student.name, student.nameQualifier)
}

export function normalizeSearchText(value: string) {
  return value
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .replace(/[أإآٱ]/g, 'ا')
    .toLocaleLowerCase()
    .trim()
    .replace(/\s+/g, ' ')
}

export function studentSearchOptions(term: string) {
  return { ignoreLocation: true, threshold: term.length < 3 ? 0 : 0.34 }
}

export function phoneDigits(value: string) {
  const normalized = value
    .replace(/[\u0660-\u0669\u06f0-\u06f9]/g, (digit) =>
      String(digit.charCodeAt(0) - (digit.charCodeAt(0) <= 0x669 ? 0x660 : 0x6f0)),
    )
    .replace(/[+\s()\-.]/g, '')
  return /^[0-9]+$/.test(normalized) ? normalized : ''
}

export function matchesText(value: string, query: string): boolean {
  const term = normalizeSearchText(query)
  if (!term) return true
  return Fuse.match(term, normalizeSearchText(value), studentSearchOptions(term)).isMatch
}

type NameSearchStudent = Parameters<typeof studentDisplayName>[0] & {
  firstName?: string | null
  lastName?: string | null
}

export function matchesStudentName(
  value: string,
  query: string,
  firstName?: string | null,
  lastName?: string | null,
): boolean {
  const key = normalizeNameKey(query)
  return key
    ? studentNameKeys(value, firstName, lastName).some((name) => name.includes(key)) ||
        matchesText(value, query)
    : matchesText(value, query)
}

export function rankByText<T extends Parameters<typeof studentDisplayName>[0]>(
  students: T[],
  query: string,
): T[] {
  const term = normalizeSearchText(query)
  if (!term) return students
  const entries = students.map((student) => ({
    student,
    name: normalizeSearchText(studentDisplayName(student)),
  }))
  return new Fuse(entries, { ...studentSearchOptions(term), keys: ['name'] })
    .search(term)
    .map(({ item }) => item.student)
}

export function rankStudents<T extends NameSearchStudent>(students: T[], query: string): T[] {
  const key = normalizeNameKey(query)
  if (!key) return query.trim() ? [] : students
  const exact: T[] = []
  const partial: T[] = []
  const remaining: T[] = []
  for (const student of students) {
    const keys = studentNameKeys(student.name, student.firstName, student.lastName)
    if (keys.includes(key) || normalizeNameKey(studentDisplayName(student)) === key)
      exact.push(student)
    else if (keys.some((name) => name.includes(key))) partial.push(student)
    else remaining.push(student)
  }
  return [...exact, ...partial, ...rankByText(remaining, query)]
}

export function rankRosterStudents<
  T extends { name: string; groupName?: string; whatsapp?: string | null },
>(students: T[], query: string): T[] {
  const term = query.trim()
  if (!term) return students
  const number = phoneDigits(term)
  if (number)
    return students.filter((student) => phoneDigits(student.whatsapp ?? '').includes(number))
  if (!/[\p{L}\p{N}]/u.test(term)) return []
  const names = rankStudents(students, term)
  return [
    ...names,
    ...students.filter(
      (student) =>
        !names.includes(student) && student.groupName && matchesText(student.groupName, term),
    ),
  ]
}
