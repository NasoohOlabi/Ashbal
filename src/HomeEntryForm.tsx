import { Button } from '@base-ui/react/button'
import { Input } from '@base-ui/react/input'
import { Save } from 'lucide-react'
import { useRef, useState, type FormEvent } from 'react'
import { z } from 'zod'
import { normalizedNoteTags, payloadSchema } from '../shared/ledger'
import { accountFetch } from './accountRequest'
import { namedSurahNumber, pointDigits, resolvePointPage } from './pointPages'
import type { TeacherHomeContext } from './TeacherHomeActions'
import { useLanguage } from './useLanguage'
import { useWorkspaceToast } from './useWorkspaceToast'

const uuid = z.uuid()
const day = z.iso.date()
const page = z.number().int().min(1).max(604)
const positivePoints = z.number().int().min(1).max(2147483647)
const entryIds = { id: uuid, studentId: uuid, teacherId: uuid }
const course = { courseId: z.union([uuid, z.literal('')]), courseName: z.string() }
const pendingSchema = z.discriminatedUnion('action', [
  z.strictObject({
    ...course,
    action: z.literal('points'),
    body: z.strictObject({
      ...entryIds,
      date: day,
      points: positivePoints,
      reason: z.string().trim().min(1).max(1000),
      enrollmentId: uuid.optional(),
    }),
  }),
  z.strictObject({
    ...course,
    action: z.literal('pages'),
    body: z
      .strictObject({
        ...entryIds,
        memorizedOn: day,
        surah: z.number().int().min(1).max(114).optional(),
        fromPage: page,
        toPage: page,
        enrollmentId: uuid.nullable(),
      })
      .refine(({ fromPage, toPage }) => fromPage <= toPage),
  }),
])
type Pending = z.infer<typeof pendingSchema>
type Action = 'note' | Pending['action']
type PendingState = Pending | 'storage' | null

const savedSchema = z.object({ ok: z.literal(true) })
const errors = {
  access: ['Read-only access.', 'صلاحية للعرض فقط.'],
  credit: [
    'This student cannot receive credit in the selected course.',
    'لا يمكن احتساب هذا السجل للطالب في الدورة المحددة.',
  ],
  duplicate: ['The range includes pages already recorded.', 'يتضمن النطاق صفحات مسجلة من قبل.'],
  note: [
    'Enter a note and up to 20 tags of at most 60 characters each.',
    'أدخل ملاحظة وما يصل إلى ٢٠ وسماً، بحد أقصى ٦٠ حرفاً لكل وسم.',
  ],
  noteSave: ['Could not save this note. Try again.', 'تعذر حفظ هذه الملاحظة. حاول مجدداً.'],
  offline: ['Connect to the internet to save.', 'اتصل بالإنترنت للحفظ.'],
  pages: ['Enter a page or range from 1 to 604.', 'أدخل صفحة أو نطاقاً من ١ إلى ٦٠٤.'],
  points: ['Enter a positive whole number and a reason.', 'أدخل عدداً صحيحاً موجباً وسبباً.'],
  rejected: [
    'The request was rejected. Check the values and access.',
    'رُفض الطلب. تحقق من القيم والصلاحية.',
  ],
  storage: [
    'Could not access the pending save on this device.',
    'تعذر الوصول إلى الحفظ المعلق على هذا الجهاز.',
  ],
  uncertain: [
    'The save may have reached the server. Retry the same request.',
    'قد يكون الحفظ وصل إلى الخادم. أعد المحاولة بالطلب نفسه.',
  ],
} as const
type EntryError = keyof typeof errors

function readPending(key: string, studentId: string, action: Action): PendingState {
  if (action === 'note') return null
  try {
    const stored = sessionStorage.getItem(key)
    if (stored === null) return null
    const pending = pendingSchema.parse(JSON.parse(stored))
    return pending.body.studentId === studentId &&
      pending.action === action &&
      Boolean(pending.body.enrollmentId) === Boolean(pending.courseId)
      ? pending
      : 'storage'
  } catch {
    return 'storage'
  }
}

export function HomeEntryForm({
  action,
  studentId,
  date,
  context,
  onSaved,
  onBusyChange,
}: {
  action: Action
  studentId: string
  date: string
  context: TeacherHomeContext
  onSaved: () => void
  onBusyChange: (busy: boolean) => void
}) {
  const { language, t } = useLanguage()
  const tr = (en: string, ar: string) => (language === 'ar' ? ar : en)
  const notify = useWorkspaceToast()
  const { userId, teacherId, courseId, courseName, canWrite, offline, enrollments, save } = context
  const key = `ashbal-home-pending:${JSON.stringify([userId, studentId, action])}`
  const [stored, setPending] = useState(() => readPending(key, studentId, action))
  const [error, setError] = useState<EntryError | null>(null)
  const [busy, setBusy] = useState(false)
  const sending = useRef(false)
  const onlineEntry = action !== 'note'
  const enrollmentId = courseId
    ? enrollments.find((entry) => entry.studentId === studentId)?.id
    : undefined
  const pending = stored === 'storage' ? null : stored
  const pendingDate = pending?.action === 'pages' ? pending.body.memorizedOn : pending?.body.date
  const outOfScope =
    pending &&
    (pendingDate !== date || pending.courseId !== courseId || pending.body.teacherId !== teacherId)
  const needsCredit =
    onlineEntry && !pending && (!!courseId || action === 'points') && !enrollmentId
  const savingBlocked =
    !canWrite || (onlineEntry && offline) || stored === 'storage' || !!outOfScope || needsCredit
  const saveLabel = pending ? tr('Retry save', 'إعادة الحفظ') : tr('Save', 'حفظ')
  const creditLabel = courseId
    ? courseName || tr('Selected course', 'الدورة المحددة')
    : tr('Without a course', 'بلا دورة')
  const status =
    stored === 'storage'
      ? 'storage'
      : !canWrite
        ? 'access'
        : onlineEntry && offline
          ? 'offline'
          : needsCredit
            ? 'credit'
            : (error ?? (pending && !busy ? 'uncertain' : null))

  async function send(entry: Pending, retry: boolean): Promise<boolean> {
    if (!retry) {
      try {
        sessionStorage.setItem(key, JSON.stringify(entry))
      } catch {
        setError('storage')
        return false
      }
      setPending(entry)
    }
    const path = entry.action === 'pages' ? '/api/memorization/record' : '/api/points/manual'
    const response = await accountFetch(path, userId, entry.body)
    if (response.ok) {
      savedSchema.parse(await response.json())
    } else {
      const definiteRejection = [400, 409, 422].includes(response.status)
      const denied = [401, 403, 404].includes(response.status)
      // An access denial on retry cannot tell us whether the original request succeeded.
      if (!definiteRejection && (!denied || retry)) {
        setError(denied ? 'rejected' : 'uncertain')
        return false
      }
    }
    sessionStorage.removeItem(key)
    setPending(null)
    if (!response.ok) {
      setError(response.status === 409 && entry.action === 'pages' ? 'duplicate' : 'rejected')
      return false
    }
    notify({ kind: 'success', message: tr('Saved.', 'تم الحفظ.') })
    return true
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (sending.current || savingBlocked) return
    if (onlineEntry && !navigator.onLine) {
      setError('offline')
      return
    }
    const data = new FormData(event.currentTarget)
    const value = String(data.get('value') ?? '')
    const detail = String(data.get('detail') ?? '')
    sending.current = true
    setBusy(true)
    onBusyChange(true)
    setError(null)
    let saved = false
    try {
      if (action === 'note') {
        const note = payloadSchema.safeParse({
          kind: 'note',
          studentId,
          date,
          text: value,
          tags: normalizedNoteTags(detail),
        })
        if (note.success) {
          saved = await save([note.data])
          if (!saved) setError('noteSave')
        } else {
          setError('note')
        }
      } else if (pending) {
        saved = await send(pending, true)
      } else {
        const ids = { id: crypto.randomUUID(), studentId, teacherId }
        const digits = pointDigits(value.trim())
        const from = action === 'pages' ? resolvePointPage(value) : null
        const to = action === 'pages' && detail.trim() ? resolvePointPage(detail) : from
        const parsed = pendingSchema.safeParse({
          action,
          courseId,
          courseName,
          body:
            action === 'points'
              ? {
                  ...ids,
                  date,
                  points: /^\d+$/.test(digits) ? Number(digits) : 0,
                  reason: detail,
                  enrollmentId,
                }
              : {
                  ...ids,
                  memorizedOn: date,
                  surah: detail.trim() ? undefined : namedSurahNumber(value),
                  fromPage: from?.firstPage,
                  toPage: to?.lastPage,
                  enrollmentId: enrollmentId ?? null,
                },
        })
        if (!parsed.success) setError(action)
        else saved = await send(parsed.data, false)
      }
    } catch {
      setError(onlineEntry ? 'uncertain' : 'noteSave')
    } finally {
      sending.current = false
      setBusy(false)
      onBusyChange(false)
    }
    if (saved) onSaved()
  }

  return (
    <form className="grid min-w-0 gap-2" aria-busy={busy} noValidate onSubmit={submit}>
      <fieldset
        className={`grid min-w-0 items-start gap-2 ${action === 'note' ? 'sm:grid-cols-[2fr_1fr]' : 'grid-cols-2'}`}
        disabled={busy || savingBlocked || !!pending}
      >
        {action === 'note' ? (
          <>
            <label>
              {t('Note')}
              <textarea
                placeholder={tr('Write a note', 'اكتب ملاحظة')}
                name="value"
                rows={2}
                maxLength={10000}
                required
              />
            </label>
            <label>
              {t('Tags, separated by commas')}
              <Input
                placeholder={tr('e.g. Reading, Review', 'مثلاً قراءة, مراجعة')}
                className="min-h-11 w-full"
                name="detail"
              />
            </label>
          </>
        ) : (
          <>
            <label>
              {action === 'points' ? tr('Points', 'النقاط') : tr('From page', 'من الصفحة')}
              <Input
                placeholder={
                  action === 'points' ? tr('e.g. 5', 'مثلاً ٥') : tr('1–604', '١ إلى ٦٠٤')
                }
                className="min-h-11 w-full"
                name="value"
                inputMode="numeric"
                required
                defaultValue={
                  pending?.action === 'points' ? pending.body.points : pending?.body.fromPage
                }
              />
            </label>
            <label>
              {action === 'points' ? t('Reason') : tr('To page (optional)', 'إلى الصفحة (اختياري)')}
              <Input
                placeholder={
                  action === 'points'
                    ? tr('e.g. Helping a classmate', 'مثلاً مساعدة زميل')
                    : tr('Optional', 'اختياري')
                }
                className="min-h-11 w-full"
                name="detail"
                inputMode={action === 'pages' ? 'numeric' : undefined}
                required={action === 'points'}
                maxLength={action === 'points' ? 1000 : undefined}
                defaultValue={
                  pending?.action === 'points' ? pending.body.reason : pending?.body.toPage
                }
              />
            </label>
          </>
        )}
      </fieldset>
      {outOfScope ? (
        <p role="alert" className="text-sm">
          {tr(
            'An earlier save is awaiting confirmation. Return to this date and course to retry.',
            'هناك حفظ سابق بانتظار التأكيد. عد إلى هذا التاريخ وهذه الدورة لإعادة المحاولة.',
          )}{' '}
          <bdi>{pendingDate}</bdi> ·{' '}
          <bdi>{pending?.courseName || tr('Without a course', 'بلا دورة')}</bdi>
        </p>
      ) : status ? (
        <p role="alert" className="text-sm">
          {errors[status][language === 'ar' ? 1 : 0]}
        </p>
      ) : null}
      <div className="flex items-center justify-between gap-2">
        {onlineEntry && (
          <dl className="min-w-0 text-sm">
            <dt className="muted">{tr('Course credit', 'احتساب الدورة')}</dt>
            <dd>
              <bdi>{creditLabel}</bdi>
            </dd>
          </dl>
        )}
        <Button
          className="primary icon-button ms-auto shrink-0"
          type="submit"
          disabled={busy || savingBlocked}
          aria-label={saveLabel}
          title={saveLabel}
        >
          <Save size={20} aria-hidden="true" />
        </Button>
      </div>
    </form>
  )
}
