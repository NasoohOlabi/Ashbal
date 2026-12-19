import type { NeonRosterStudent } from '../shared/neon'

export {
  matchesText,
  rankStudents,
  rankRosterStudents,
  studentDisplayName,
  withNameQualifier,
} from '../shared/studentSearch'

const legacyFatherSuffix = /\s+\(([^()]+)\)$/

export function attendanceStudentName(
  student: Pick<NeonRosterStudent, 'name' | 'nameQualifier'> &
    Partial<Pick<NeonRosterStudent, 'firstName' | 'lastName'>>,
) {
  const legacy = legacyFatherSuffix.exec(student.name)
  const qualifier = student.nameQualifier?.trim()
  if (!legacy && !qualifier) return student.name

  const name = student.name.slice(0, legacy?.index).replace(/\s+/g, ' ')
  const year = /(?:^|,\s*)(\d{4})$/.exec(qualifier ?? '')
  const father = qualifier?.slice(0, year?.index).trim() || legacy?.[1].trim()
  const suffix = year ? `, ${year[1]}` : ''
  if (!father) return `${name}${suffix}`

  const first = student.firstName
  const family = student.lastName?.replace(legacyFatherSuffix, '')
  if (first && family && `${first} ${family}`.replace(/\s+/g, ' ') === name) {
    return `${first} ${father} ${family}${suffix}`
  }
  // An older full-name record may have no usable separate name fields.
  const familyStart = name.lastIndexOf(' ')
  return familyStart < 0
    ? `${name} ${father}${suffix}`
    : `${name.slice(0, familyStart)} ${father}${name.slice(familyStart)}${suffix}`
}
