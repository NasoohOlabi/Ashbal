import { studentNameKeys } from '../shared/studentNameKey'
import type { NeonRosterStudent } from '../shared/neon'

// A shared name is a reason to compare profiles, never an identity decision.
export function possibleDuplicateStudents(students: NeonRosterStudent[]) {
  const groups = new Map<string, NeonRosterStudent[]>()
  for (const student of students) {
    if (!student.active) continue
    for (const key of studentNameKeys(student.name, student.firstName, student.lastName)) {
      const group = groups.get(key)
      if (group) group.push(student)
      else groups.set(key, [student])
    }
  }
  // Legacy display names can match both the full and the split name.
  const matches = new Map<string, NeonRosterStudent>()
  for (const group of groups.values()) {
    if (group.length > 1) {
      for (const student of group) matches.set(student.studentId, student)
    }
  }
  return [...matches.values()]
}
