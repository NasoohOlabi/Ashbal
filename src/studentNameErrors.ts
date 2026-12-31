import type { StudentNameError, StudentNameIssue } from '../shared/neon'
import { fatherNamesCompatible, normalizeNameKey, studentNameKeys } from '../shared/studentNameKey'
import type { StudentDuplicatePreview } from './StudentDuplicateWarning'

const messages = {
  student_last_name_required: ['Last name is required.', 'اسم العائلة مطلوب.'],
  student_father_name_required: [
    'A student with this first and last name is already registered. Enter the father’s name.',
    'يوجد طالب مسجّل بهذا الاسم الأول واسم العائلة. أدخل اسم الأب.',
  ],
  student_birth_year_required: [
    'A student with these names is already registered. Enter the birth year.',
    'يوجد طالب مسجّل بهذه الأسماء. أدخل سنة الميلاد.',
  ],
  student_name_duplicate: [
    'A student with this name is already registered. Review the details before saving.',
    'يوجد طالب مسجّل بهذا الاسم. راجع البيانات قبل الحفظ.',
  ],
} satisfies Record<StudentNameError, [string, string]>

export function studentNameErrorMessage(error: StudentNameError, ar: boolean) {
  return messages[error][ar ? 1 : 0]
}

export function hasActiveDuplicate(issue?: StudentNameIssue) {
  return issue?.duplicateCandidates?.some((candidate) => candidate.active) === true
}

export type StudentNameInput = {
  firstName: string
  lastName: string
  studentId?: string
  fatherName?: string | null
}

export type InactiveStudentMatches = (name: StudentNameInput) => StudentDuplicatePreview[]

export function inactiveStudentMatches<
  T extends {
    studentId: string
    name: string
    active: boolean
    firstName?: string
    lastName?: string
    fatherName?: string | null
  },
>(
  students: T[],
  { firstName, lastName, studentId, fatherName }: StudentNameInput,
  describe: (student: T) => StudentDuplicatePreview,
) {
  const keys = studentNameKeys([firstName, lastName].filter(Boolean).join(' '), firstName, lastName)
  if (!firstName.trim() || !keys.length) return []
  const fatherKey = normalizeNameKey(fatherName ?? '')
  return students
    .filter(
      (student) =>
        !student.active &&
        student.studentId !== studentId &&
        fatherNamesCompatible(fatherKey, normalizeNameKey(student.fatherName ?? '')) &&
        studentNameKeys(student.name, student.firstName, student.lastName).some((key) =>
          keys.includes(key),
        ),
    )
    .map(describe)
}
