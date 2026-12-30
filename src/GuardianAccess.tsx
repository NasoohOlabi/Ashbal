import { useState } from 'react'
import { z } from 'zod'
import { invitationCodeSchema } from '../shared/invitations'
import type { neonAdminBoardSchema } from '../shared/neon'
import { CopyableInvitation } from './InviteAccounts'
import { request } from './neon'
import { internationalPhone } from './phoneFormat'
import { useLanguage } from './useLanguage'

type Student = z.infer<typeof neonAdminBoardSchema>['students'][number]
const path = '/api/admin/accounts/family'
const reviewSchema = z.object({
  revision: z.uuid().nullable(),
  candidates: z.array(z.uuid()),
  linked: z.array(z.uuid()),
})
const issuedSchema = z.object({ revision: z.uuid(), code: invitationCodeSchema })
const revokedSchema = z.object({ revoked: z.literal(true) })

export function GuardianAccess({
  studentId,
  students,
  userId,
  disabled,
}: {
  studentId: string
  students: Student[]
  userId: string
  disabled: boolean
}) {
  const student = students.find((s) => s.studentId === studentId)
  const phone = internationalPhone(student?.whatsapp ?? '')
  if (!phone || !student?.active) return null
  const matches = students.filter((s) => s.active && internationalPhone(s.whatsapp ?? '') === phone)
  if (matches.length < 2) return null
  return (
    <FamilyEditor
      key={JSON.stringify([phone, matches.map((s) => s.studentId)])}
      phone={phone}
      students={matches}
      userId={userId}
      disabled={disabled}
    />
  )
}

function FamilyEditor({
  phone,
  students,
  userId,
  disabled,
}: {
  phone: string
  students: Student[]
  userId: string
  disabled: boolean
}) {
  const { language } = useLanguage()
  const ar = language === 'ar'
  const [review, setReview] = useState<z.infer<typeof reviewSchema>>()
  const [selected, setSelected] = useState<string[]>([])
  const [busy, setBusy] = useState(false)
  const [confirmed, setConfirmed] = useState(false)
  const [failed, setFailed] = useState(false)
  const [code, setCode] = useState('')
  const [revoked, setRevoked] = useState(false)
  const title = ar ? 'وصول ولي الأمر' : 'Guardian access'
  const blocked = busy || disabled
  async function submit(action: 'review' | 'invite' | 'revoke') {
    if (blocked) return
    if (
      action === 'revoke' &&
      !window.confirm(
        ar ? 'إلغاء وصول ولي الأمر لجميع الأبناء؟' : 'Revoke guardian access for all children?',
      )
    )
      return
    setBusy(true)
    setFailed(false)
    setRevoked(false)
    try {
      if (action === 'review') {
        const data = reviewSchema.parse(await request(path, userId, { action, phone }))
        setReview(data)
        setSelected(
          data.linked.filter(
            (id) => data.candidates.includes(id) && students.some((s) => s.studentId === id),
          ),
        )
      } else if (review && action === 'invite') {
        const result = issuedSchema.parse(
          await request(path, userId, {
            action,
            phone,
            studentIds: selected,
            confirmed,
            revision: review.revision,
          }),
        )
        setCode(result.code)
        setReview({ ...review, revision: result.revision, linked: selected })
      } else if (review) {
        revokedSchema.parse(
          await request(path, userId, { action, phone, revision: review.revision }),
        )
        setReview(undefined)
        setRevoked(true)
      }
    } catch {
      setReview(undefined)
      setFailed(true)
    } finally {
      setConfirmed(false)
      setBusy(false)
    }
  }
  const candidates = students.filter((s) => review?.candidates.includes(s.studentId))
  return (
    <section className="guardian-access space-y-3" aria-label={title}>
      <h3 className="font-semibold">{title}</h3>
      <p className="muted text-sm">
        {ar ? 'رقم واتساب مشترك' : 'Shared WhatsApp number'} · <bdi dir="ltr">{phone}</bdi>
      </p>
      {code ? (
        <CopyableInvitation
          ar={ar}
          invitation={{
            firstName: ar ? 'دعوة ولي الأمر' : 'Guardian invitation',
            lastName: '',
            code,
            role: 'guardian',
          }}
        >
          <button type="button" className="secondary" onClick={() => setCode('')}>
            {ar ? 'إغلاق' : 'Close'}
          </button>
        </CopyableInvitation>
      ) : !review ? (
        <button
          type="button"
          className="secondary"
          disabled={blocked}
          onClick={() => void submit('review')}
        >
          {ar ? 'مراجعة الطلاب' : 'Review students'}
        </button>
      ) : (
        <>
          {candidates.length < 2 ? (
            <p role="status">
              {ar
                ? 'تحقق من تفعيل حسابات الطلاب وأن الرقم غير مستخدم للدخول.'
                : 'Check that both student accounts are active and the number is free for sign-in.'}
            </p>
          ) : (
            <>
              <fieldset disabled={blocked}>
                <legend>
                  {ar
                    ? 'اختر الأبناء لعرض حضورهم فقط'
                    : 'Select children for read-only attendance access'}
                </legend>
                {candidates.map((s) => (
                  <label key={s.studentId} className="family-choice">
                    <input
                      type="checkbox"
                      checked={selected.includes(s.studentId)}
                      onChange={(event) => {
                        setConfirmed(false)
                        setSelected(
                          event.target.checked
                            ? [...selected, s.studentId]
                            : selected.filter((id) => id !== s.studentId),
                        )
                      }}
                    />
                    <span>
                      <bdi>{s.name}</bdi> · <bdi>{s.groupName || '—'}</bdi>
                      {review.linked.includes(s.studentId) && (ar ? ' (مرتبط)' : ' (linked)')}
                    </span>
                  </label>
                ))}
              </fieldset>
              {review.revision && (
                <p className="muted text-sm">
                  {ar
                    ? 'الدعوة الجديدة تستبدل الروابط السابقة وتلغي كلمة المرور والجلسات.'
                    : 'A new invitation replaces prior links, clears the password and signs the guardian out.'}
                </p>
              )}
              <label className="family-choice">
                <input
                  type="checkbox"
                  disabled={blocked || selected.length < 2}
                  checked={confirmed}
                  onChange={(event) => setConfirmed(event.target.checked)}
                />
                {ar
                  ? 'تحققت من رقم ولي الأمر وصلته بكل طالب محدد.'
                  : 'I verified the number and guardianship for each selected child.'}
              </label>
            </>
          )}
          <div className="flex flex-wrap gap-2">
            {candidates.length >= 2 && (
              <button
                type="button"
                className="primary"
                disabled={blocked || !confirmed || selected.length < 2}
                onClick={() => void submit('invite')}
              >
                {ar ? 'إنشاء دعوة ولي الأمر' : 'Create guardian invitation'}
              </button>
            )}
            {review.revision && (
              <button
                type="button"
                className="secondary"
                disabled={blocked}
                onClick={() => void submit('revoke')}
              >
                {ar ? 'إلغاء وصول ولي الأمر' : 'Revoke guardian access'}
              </button>
            )}
          </div>
        </>
      )}
      {revoked && <p role="status">{ar ? 'أُلغي وصول ولي الأمر.' : 'Guardian access revoked.'}</p>}
      {failed && (
        <p role="alert">
          {ar
            ? 'تعذّر تأكيد التغيير. راجع الطلاب من جديد.'
            : 'Could not confirm the change. Review students again.'}
        </p>
      )}
    </section>
  )
}
