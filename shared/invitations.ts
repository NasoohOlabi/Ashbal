import { z } from 'zod'
import { userIdSchema } from './ids'
import { site } from './site'

export const phoneSchema = z
  .string()
  .trim()
  .max(40)
  .transform((value) => {
    const digits = value.replace(/[\u0660-\u0669\u06f0-\u06f9]/g, (digit) => {
      const code = digit.charCodeAt(0)
      return String(code < 0x06f0 ? code - 0x0660 : code - 0x06f0)
    })
    const compact = digits.replace(/[ ()-]/g, '')
    return compact.startsWith('00')
      ? '+' + compact.slice(2)
      : /^09[0-9]{8}$/.test(compact)
        ? '+963' + compact.slice(1)
        : compact
  })
  .pipe(z.string().regex(/^\+[1-9][0-9]{6,14}$/))

export const verifiedPhoneInputSchema = z.strictObject({
  authUserId: userIdSchema,
  phone: phoneSchema,
  phoneConfirmed: z.literal(true),
})

const name = z.string().trim().min(1).max(49)
const role = z.enum(['administrator', 'teacher', 'student'])
export const invitationRequestSchema = z.strictObject({
  requestId: z.uuid(),
  people: z
    .array(
      z.strictObject({
        firstName: name,
        lastName: name,
        fatherName: z.string().trim().min(1).max(200).optional(),
        birthYear: z.number().int().min(1900).max(new Date().getFullYear()).optional(),
        role,
        phone: phoneSchema,
        phoneConfirmed: z.literal(true),
        allowDuplicate: z.boolean().optional(),
      }),
    )
    .min(1)
    .max(50),
})
export const invitationProfileSchema = z.object({
  verifiedPhone: z.string().nullable(),
  phone: z.string().nullable(),
  requiresSetup: z.boolean(),
  hasPassword: z.boolean().optional(),
})
const newPassword = z.string().min(8).max(128)
export const invitationSetupInputSchema = z.strictObject({ newPassword })
const contactPhone = z
  .string()
  .trim()
  .max(40)
  .regex(/^\+?[0-9 ()-]+$/)
  .refine((value) => {
    const digits = value.replace(/\D/g, '').length
    return digits >= 7 && digits <= 15
  })
export const invitationProfileInputSchema = z.strictObject({
  phone: contactPhone,
  currentPassword: z.string().min(1).max(128),
  newPassword: newPassword.optional(),
})
export const invitationPasswordlessProfileInputSchema = z.union([
  z.strictObject({ phone: contactPhone, newPassword: newPassword.optional() }),
  invitationSetupInputSchema,
])
export const invitationCodeSchema = z.string().regex(/^[A-Za-z0-9]{32}$/)
export const invitationResponseSchema = z.object({
  invitations: z.array(
    z.object({
      firstName: z.string().trim().min(1).max(120),
      lastName: z.string().trim().max(120),
      role,
      phone: z.union([phoneSchema, z.literal('')]),
      code: invitationCodeSchema,
    }),
  ),
})

export function invitationMessage(code: string, ar: boolean, origin: string, courseId?: string) {
  const course = courseId ? `&course=${encodeURIComponent(courseId)}` : ''
  const url = `${origin}/?page=app#invite=${code}${course}`
  return ar
    ? `استخدم هذا الرابط للدخول إلى حسابك في ${site.nameAr}.\n${url}`
    : `Use this link to sign in to your ${site.nameEn} account.\n${url}`
}
