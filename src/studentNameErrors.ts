import type { StudentNameError } from '../shared/neon'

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
    'A student with these names and birth year is already registered. Review the details before saving.',
    'يوجد طالب مسجّل بهذه الأسماء وسنة الميلاد. راجع البيانات قبل الحفظ.',
  ],
} satisfies Record<StudentNameError, [string, string]>

export function studentNameErrorMessage(error: StudentNameError, ar: boolean) {
  return messages[error][ar ? 1 : 0]
}
