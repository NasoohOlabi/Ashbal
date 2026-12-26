import { Check, Copy, UserRoundPlus } from 'lucide-react'
import { useState } from 'react'
import {
  offlineProfileOperationSchema,
  offlineStudentOutcomeSchema,
} from '../shared/offlineStudent'
import { rankStudents, studentDisplayName } from '../shared/studentSearch'
import type { Contact } from './communityDiff'
import { request } from './neon'
import { PhoneNumber } from './PhoneNumber'
import { internationalPhone } from './phoneFormat'

type Props = {
  extra: { number: string; names: string[] }[]
  candidates: Contact[]
  refresh?: () => void
  userId: string
  t: (en: string, ar: string) => string
}

function CopyPhone({ number, t }: { number: string; t: Props['t'] }) {
  const [result, setResult] = useState('')
  const copied = t('Copied', 'تم النسخ')
  const label = t('Copy number', 'نسخ الرقم')
  return (
    <>
      <button
        type="button"
        className="secondary"
        title={result || label}
        aria-label={label + ' ' + number}
        onBlur={() => setResult('')}
        onClick={async () => {
          try {
            await navigator.clipboard.writeText(number)
            setResult(copied)
          } catch {
            setResult(t('Select the number to copy it manually.', 'حدّد الرقم لنسخه يدويًا.'))
          }
        }}
      >
        {result === copied ? (
          <Check size={18} aria-hidden="true" />
        ) : (
          <Copy size={18} aria-hidden="true" />
        )}
      </button>
      <span
        role="status"
        className={result === copied || !result ? 'sr-only' : 'order-last w-full'}
      >
        {result}
      </span>
    </>
  )
}

export function OutsideRoster({ extra, candidates, refresh, userId, t }: Props) {
  const [editing, edit] = useState('')
  const [notice, notify] = useState('')
  const [busy, setBusy] = useState(false)
  const assign = t('Assign to student', 'ربط بطالب')
  return (
    <section>
      <h3>
        {t('Outside this roster', 'خارج هذه القائمة')} · {extra.length}
      </h3>
      <div role="status">{notice}</div>
      {!extra.length && <p>{t('No extra numbers', 'لا توجد أرقام إضافية')}</p>}
      {extra.map(({ number, names }) => (
        <div key={number} className="border-b py-2">
          <div className="flex flex-wrap items-center justify-between gap-1">
            <div className="min-w-0 flex-1 basis-40">
              <PhoneNumber value={number} part="dial" />
              <div className="text-sm">
                {names.join('، ') || t('Unknown number', 'رقم غير مسجل')}
              </div>
            </div>
            <CopyPhone number={number} t={t} />
            {!names.length && refresh && candidates.length > 0 && internationalPhone(number) && (
              <button
                type="button"
                className="secondary"
                title={assign}
                aria-label={assign + ' ' + number}
                aria-expanded={editing === number}
                disabled={busy}
                onClick={() => {
                  notify('')
                  edit(editing === number ? '' : number)
                }}
              >
                <UserRoundPlus size={18} aria-hidden="true" />
              </button>
            )}
          </div>
          {editing === number && !names.length && refresh && (
            <AssignContact
              {...{ candidates, number, userId, t, busy, setBusy, refresh }}
              close={(message) => {
                edit('')
                notify(message)
              }}
            />
          )}
        </div>
      ))}
    </section>
  )
}

function AssignContact({
  candidates,
  number,
  userId,
  t,
  busy,
  setBusy,
  refresh,
  close,
}: Pick<Props, 'candidates' | 'userId' | 't'> & {
  number: string
  busy: boolean
  setBusy: (value: boolean) => void
  refresh: () => void
  close: (message: string) => void
}) {
  const [search, find] = useState('')
  const [id, select] = useState('')
  const [field, choose] = useState('')
  const [error, fail] = useState('')
  const student = candidates.find((s) => s.studentId === id)
  const matches = rankStudents(candidates, search)
  const fields = [
    ['whatsapp', t('Primary WhatsApp', 'واتساب الأساسي')],
    ['personalPhone', t('Student', 'الطالب')],
    ['fatherPhone', t('Father', 'الأب')],
    ['motherPhone', t('Mother', 'الأم')],
    ['otherPhone', t('Other', 'آخر')],
  ] as const
  const available = fields.filter(([key]) => !student?.[key])
  const target = available.find(([key]) => key === field)?.[0]
  async function save() {
    if (busy || !student || !target) return
    setBusy(true)
    fail('')
    try {
      const operation = offlineProfileOperationSchema.parse({
        kind: 'profile-v1',
        id: crypto.randomUUID(),
        studentId: student.studentId,
        clientTime: new Date().toISOString(),
        expected: { [target]: null },
        changes: { [target]: number },
      })
      const result = offlineStudentOutcomeSchema.parse(
        await request('/api/student/sync', userId, { accountId: userId, operation }, false),
      )
      if (result.id !== operation.id) throw new Error()
      if (result.kind === 'conflict') {
        choose('')
        fail(
          t(
            'This field changed. Check the contact and choose an empty field.',
            'تغيّر هذا الحقل. راجع جهة الاتصال واختر حقلاً فارغاً.',
          ),
        )
        refresh()
        return
      }
      if (result.kind !== 'saved' || result.profile?.[target] !== number) throw new Error()
      close(t('Number saved for ', 'تم حفظ الرقم للطالب ') + studentDisplayName(student))
      refresh()
    } catch {
      fail(
        t(
          'Could not confirm the save. Check the student profile before retrying.',
          'تعذّر تأكيد الحفظ. تحقق من ملف الطالب قبل إعادة المحاولة.',
        ),
      )
    } finally {
      setBusy(false)
    }
  }
  return (
    <fieldset disabled={busy} className="wa-assign">
      <legend>{t('Assign to student', 'ربط بطالب')}</legend>
      {!student ? (
        <>
          <label>
            {t('Search this roster', 'البحث في القائمة')}
            <input type="search" value={search} onChange={(e) => find(e.target.value)} />
          </label>
          <div className="wa-candidates">
            {!matches.length && <p>{t('No students found', 'لا يوجد طلاب مطابقون')}</p>}
            {matches.map((s) => (
              <button
                key={s.studentId}
                type="button"
                className="secondary"
                onClick={() => {
                  select(s.studentId)
                  choose('')
                  fail('')
                }}
              >
                <bdi>{studentDisplayName(s)}</bdi>
                <small>{s.groupName || t('Unassigned', 'بلا حلقة')}</small>
              </button>
            ))}
          </div>
        </>
      ) : (
        <>
          <button
            type="button"
            className="secondary"
            onClick={() => {
              select('')
              fail('')
            }}
          >
            <bdi>{studentDisplayName(student)}</bdi> ·{' '}
            {student.groupName || t('Unassigned', 'بلا حلقة')} · {t('Change', 'تغيير')}
          </button>
          {available.length ? (
            <label>
              {t('Save number as', 'حفظ الرقم بصفة')}
              <select
                value={target ?? ''}
                onChange={(e) => {
                  choose(e.target.value)
                  fail('')
                }}
              >
                <option value="" disabled>
                  {t('Choose an empty field', 'اختر حقلاً فارغاً')}
                </option>
                {available.map(([key, label]) => (
                  <option key={key} value={key}>
                    {label}
                  </option>
                ))}
              </select>
            </label>
          ) : (
            <p>{t('All phone fields are in use.', 'جميع حقول الهاتف مستخدمة.')}</p>
          )}
        </>
      )}
      {error && <p role="alert">{error}</p>}
      <div className="flex flex-wrap gap-2">
        {student && (
          <button type="button" disabled={!target} onClick={() => void save()}>
            {busy ? t('Saving…', 'جار الحفظ…') : t('Save number', 'حفظ الرقم')}
          </button>
        )}
        <button type="button" className="secondary" onClick={() => close('')}>
          {t('Cancel', 'إلغاء')}
        </button>
      </div>
    </fieldset>
  )
}
