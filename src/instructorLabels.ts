import { withNameQualifier } from './studentSearch'

type Instructor = { id: string; name: string; role: 'administrator' | 'teacher' }

export function instructorLabels(people: Instructor[], ar: boolean) {
  const roles = {
    administrator: ar ? 'مسؤول' : 'Administrator',
    teacher: ar ? 'معلم' : 'Teacher',
  }
  const nameKey = (name: string) => name.trim().replace(/\s+/g, ' ').normalize().toLowerCase()
  const names = new Set<string>()
  const duplicates = new Set<string>()
  for (const person of people) {
    const key = nameKey(person.name)
    if (names.has(key)) duplicates.add(key)
    names.add(key)
  }
  return new Map(
    people.map(({ id, name, role }) => [
      id,
      withNameQualifier(name, duplicates.has(nameKey(name)) ? roles[role] : undefined),
    ]),
  )
}
