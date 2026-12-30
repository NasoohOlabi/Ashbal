import type { z } from 'zod'
import { studentContactPhoneFields, type studentContactPhoneSchema } from '../shared/neon'
import { internationalPhone } from './phoneFormat'

export const phoneFields = studentContactPhoneFields.filter((field) => field !== 'otherPhoneLabel')
export type PhoneField = (typeof phoneFields)[number]

export type StudentContactPhoneValues = z.infer<typeof studentContactPhoneSchema>

export const phoneLabels = {
  personalPhone: { en: 'Personal phone', ar: 'رقم الهاتف الشخصي' },
  fatherPhone: { en: 'Father’s phone', ar: 'رقم هاتف الأب' },
  motherPhone: { en: 'Mother’s phone', ar: 'رقم هاتف الأم' },
  otherPhone: { en: 'Other phone', ar: 'رقم هاتف آخر' },
  unspecifiedPhone: { en: 'Unspecified', ar: 'غير محدد' },
} as const

export function studentPhoneLabel(
  student: StudentContactPhoneValues,
  field: PhoneField,
  ar: boolean,
) {
  if (field === 'otherPhone') return student.otherPhoneLabel || (ar ? 'آخر' : 'Other')
  return phoneLabels[field][ar ? 'ar' : 'en']
}

export function studentContactPhoneValues(student: StudentContactPhoneValues | null) {
  const otherPhone = student?.otherPhone?.trim() || null
  return {
    personalPhone: student?.personalPhone?.trim() || null,
    fatherPhone: student?.fatherPhone?.trim() || null,
    motherPhone: student?.motherPhone?.trim() || null,
    otherPhone,
    otherPhoneLabel: (otherPhone && student?.otherPhoneLabel?.trim()) || null,
    unspecifiedPhone: student?.unspecifiedPhone?.trim() || null,
  }
}

export type ContactPhoneDraft = ReturnType<typeof studentContactPhoneValues>

type StudentPhones = StudentContactPhoneValues & { whatsapp?: string | null }
const fallbackOrder: PhoneField[] = [
  'personalPhone',
  'motherPhone',
  'fatherPhone',
  'otherPhone',
  'unspecifiedPhone',
]
const phoneKey = (phone: string) => internationalPhone(phone) ?? phone.trim()

export function studentPrimaryField(
  phones: StudentContactPhoneValues,
  preferred?: PhoneField | null,
) {
  if (preferred && phones[preferred]?.trim()) return preferred
  return fallbackOrder.find((field) => phones[field]?.trim()) ?? null
}

export function studentPrimaryPhone(
  phones: StudentContactPhoneValues,
  preferred?: PhoneField | null,
) {
  const field = studentPrimaryField(phones, preferred)
  return field ? phones[field]?.trim() || null : null
}

// An unlabeled primary already lives in whatsapp. Creating a second copy on
// an unrelated profile save would invalidate existing messaging permissions.
export function studentPhoneSaveValues(
  draft: ContactPhoneDraft,
  preferred?: PhoneField | null,
  saved?: StudentPhones | null,
) {
  const phones = studentContactPhoneValues(draft)
  if (studentPrimaryField(phones, preferred) === 'unspecifiedPhone') {
    // Moving the current primary out of a named field must be distinguishable
    // from deleting that field. Keep its explicit destination in this case.
    const current = saved?.whatsapp
    const relabeled =
      saved &&
      current &&
      phones.unspecifiedPhone === current &&
      phoneFields.some((field) => saved[field] && phoneKey(saved[field]) === phoneKey(current))
    if (!relabeled) phones.unspecifiedPhone = null
  }
  return phones
}

// Older records have only whatsapp. Keep that number when another row becomes primary.
export function studentPhoneDraft(student?: StudentPhones | null) {
  const phones = studentContactPhoneValues(student ?? null)
  const primary = student?.whatsapp?.trim()
  if (
    primary &&
    !phones.unspecifiedPhone &&
    !phoneFields.some((field) => phones[field] && phoneKey(phones[field]) === phoneKey(primary))
  ) {
    phones.unspecifiedPhone = primary
  }
  return phones
}

export function studentPhoneRows(student?: StudentPhones | null) {
  const phones = studentPhoneDraft(student)
  const primary = student?.whatsapp?.trim() || studentPrimaryPhone(phones)
  if (!primary) return []
  const key = phoneKey(primary)
  const seen = new Set<string>()
  const rows = fallbackOrder.flatMap((field) => {
    const value = phones[field]
    if (!value) return []
    const normalized = phoneKey(value)
    if (seen.has(normalized)) return []
    seen.add(normalized)
    return [{ field, value, primary: normalized === key }]
  })
  if (!seen.has(key)) rows.unshift({ field: 'unspecifiedPhone', value: primary, primary: true })
  return rows.sort((a, b) => Number(b.primary) - Number(a.primary))
}

export function studentContactPhoneChanges(draft: ContactPhoneDraft, saved: ContactPhoneDraft) {
  const values = studentContactPhoneValues(draft)
  const changes: StudentContactPhoneValues = {}
  for (const field of studentContactPhoneFields) {
    if (values[field] !== saved[field]) changes[field] = values[field]
  }
  return changes
}
