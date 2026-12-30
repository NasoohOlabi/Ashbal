type StudentName = {
  name: string
  firstName?: string | null | undefined
  lastName?: string | null | undefined
  nameQualifier?: string | null | undefined
}

const legacyFatherSuffix = /\s+\(([^()]+)\)$/
const qualifierYear = /(?:^|,\s*)(\d{4})$/
const legacyFamilyName = / (?:(?:أبو|ابو|أبي|ابي|آل) )?[^ ]+$/u

function nameParts(student: StudentName) {
  const legacy = legacyFatherSuffix.exec(student.name)
  const qualifier = student.nameQualifier?.trim()
  if (!legacy && !qualifier) return

  const name = student.name.slice(0, legacy?.index).trim().replace(/\s+/g, ' ')
  const year = qualifierYear.exec(qualifier ?? '')
  const father = qualifier?.slice(0, year?.index).trim() || legacy?.[1].trim()
  let first = student.firstName?.trim()
  let family = student.lastName?.replace(legacyFatherSuffix, '').trim()
  if (!first || !family || `${first} ${family}`.replace(/\s+/g, ' ') !== name) {
    // Older records may only have a full name. Keep common Syrian family-name prefixes together.
    const boundary = legacyFamilyName.exec(name)?.index ?? name.length
    first = name.slice(0, boundary)
    family = name.slice(boundary + 1)
  }
  const last = [father, family].filter(Boolean).join(' ')
  const suffix = year ? `, ${year[1]}` : ''
  return last ? { first, last: last + suffix } : { first: first + suffix, last: '' }
}

export function studentNameColumns(student: StudentName) {
  return (
    nameParts(student) ?? { first: student.firstName ?? student.name, last: student.lastName ?? '' }
  )
}

export function studentDisplayName(student: StudentName) {
  const parts = nameParts(student)
  return parts ? [parts.first, parts.last].filter(Boolean).join(' ') : student.name
}
