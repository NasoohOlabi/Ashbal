import { Button } from '@base-ui/react/button'
import { ChevronDown, ChevronUp, RefreshCw, Save, Trash2, X } from 'lucide-react'
import { Fragment, useCallback, useEffect, useState, type FormEvent } from 'react'
import { z } from 'zod'
import { adjacentPageGroups, pageRange, pageRanges } from './pageRanges'
import { NeonRequestError, request } from './neon'
import { today, setQuery, useQueryState } from './queryState'
import { studentDisplayName } from './studentSearch'
import { useLanguage } from './useLanguage'
import { WorkspaceBackButton } from './WorkspaceBackButton'
import { WorkspacePageHeader } from './WorkspacePageHeader'
import { MemorizationBrowser } from './MemorizationBrowser'
import { studentSchema } from './memorizationModel'
import './memorization.css'
import './memorizationBrowser.css'

const courseSchema = z.object({
  students: z.array(
    z.object({
      id: z.string(),
      name: z.string(),
      nameQualifier: z.string().nullable().optional(),
      pages: z.array(z.number().int()),
    }),
  ),
})
const recordSchema = z.object({
  id: z.string(),
  studentId: z.string(),
  surah: z.number().int().min(1).max(114).optional(),
  fromPage: z.number().int(),
  toPage: z.number().int(),
  memorizedOn: z.string(),
  enrollmentId: z.string().nullable(),
})
const correctionSchema = z.discriminatedUnion('kind', [
  z.object({ id: z.uuid(), studentId: z.uuid(), eventId: z.uuid(), kind: z.literal('undo') }),
  z.object({
    id: z.string(),
    studentId: z.string(),
    eventId: z.string(),
    surah: z.number().int().min(1).max(114).optional(),
    kind: z.literal('remove'),
  }),
  z.object({
    id: z.string(),
    studentId: z.string(),
    eventId: z.string(),
    surah: z.number().int().min(1).max(114).optional(),
    kind: z.literal('credit'),
    enrollmentId: z.string().nullable(),
  }),
])
const pendingSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('record'), body: recordSchema }),
  z.object({ type: z.literal('correct'), body: correctionSchema }),
])
export type Pending = z.infer<typeof pendingSchema>

function digits(value: string) {
  return value.replace(/[٠-٩۰-۹]/g, (digit) =>
    String(
      '٠١٢٣٤٥٦٧٨٩'.indexOf(digit) >= 0 ? '٠١٢٣٤٥٦٧٨٩'.indexOf(digit) : '۰۱۲۳۴۵۶۷۸۹'.indexOf(digit),
    ),
  )
}
export function StudentMemorization({
  studentId,
  studentName,
  userId,
  courseId = '',
  canWrite,
  preselectCourse = false,
  mode,
  onRecord,
  onBack,
}: {
  studentId: string
  studentName: string
  userId: string
  courseId?: string
  canWrite: boolean
  preselectCourse?: boolean
  mode: 'list' | 'record'
  onRecord: () => void
  onBack: () => void
}) {
  const { language } = useLanguage()
  const tr = (en: string, ar: string) => (language === 'ar' ? ar : en)
  const [data, setData] = useState<z.infer<typeof studentSchema> | null>(null)
  const [error, setError] = useState('')
  const [message, setMessage] = useState('')
  const [busy, setBusy] = useState(false)
  const [from, setFrom] = useState('')
  const [to, setTo] = useState('')
  const [date, setDate] = useState(today)
  const [credit, setCredit] = useState<string | null>(null)
  const [undo, setUndo] = useState('')
  const [expanded, setExpanded] = useState<string[]>([])
  const key = `ashbal-memorization-pending:${userId}:${studentId}`
  const [pending, setPending] = useState<Pending | null>(() => {
    try {
      const stored = sessionStorage.getItem(key)
      return stored ? pendingSchema.parse(JSON.parse(stored)) : null
    } catch {
      return null
    }
  })
  const load = useCallback(
    async (signal?: AbortSignal) => {
      try {
        const result = await request(
          `/api/memorization?${new URLSearchParams({ studentId })}`,
          userId,
          undefined,
          false,
          undefined,
          signal,
        )
        if (!signal?.aborted) {
          setData(studentSchema.parse(result))
          setError('')
        }
      } catch {
        if (!signal?.aborted) {
          setData(null)
          setError('load')
        }
      }
    },
    [studentId, userId],
  )
  useEffect(() => {
    const abort = new AbortController()
    // oxlint-disable-next-line react/set-state-in-effect -- Publish the asynchronous network result.
    void load(abort.signal)
    return () => abort.abort()
  }, [load])
  const { memoScope } = useQueryState()
  const selected = data?.enrollments.find((item) => item.courseId === courseId)
  const initialCredit =
    data?.enrollments.find((e) => e.id === memoScope && e.active && e.open)?.id ??
    (preselectCourse && selected?.active && selected.open ? selected.id : '')
  const creditValue = credit ?? initialCredit
  async function send(item: Pending, saved = false) {
    if (busy || !canWrite) return
    setError('')
    setMessage('')
    if (!saved) {
      try {
        sessionStorage.setItem(key, JSON.stringify(item))
        setPending(item)
      } catch {
        setError('storage')
        return
      }
    }
    setBusy(true)
    try {
      await request(`/api/memorization/${item.type}`, userId, item.body, false)
      sessionStorage.removeItem(key)
      setPending(null)
      await load()
      setUndo(item.type === 'record' ? item.body.id : '')
      setMessage(tr('Saved.', 'تم الحفظ.'))
      if (mode === 'list' && item.type === 'record') window.scrollTo(0, 0)
      if (item.type === 'record') {
        if (mode === 'list')
          setQuery({
            memoPage: String(item.body.fromPage),
            memoSearch: '',
            ...(memoScope && memoScope !== item.body.enrollmentId ? { memoScope: '' } : {}),
          })
        setFrom('')
        setTo('')
        setCredit(null)
        if (mode === 'record') onBack()
      }
    } catch (cause) {
      if (cause instanceof NeonRequestError && [400, 401, 403, 404, 409].includes(cause.status)) {
        sessionStorage.removeItem(key)
        setPending(null)
        if (cause.status === 409) {
          setUndo('')
          await load()
        }
        if (cause.status === 401 || cause.status === 403) setData(null)
        setError(cause.status === 409 && item.type === 'record' ? 'duplicate' : 'rejected')
      } else {
        setError('save')
      }
    } finally {
      setBusy(false)
    }
  }
  function submit(event: FormEvent) {
    event.preventDefault()
    const a = digits(from).trim(),
      b = digits(to).trim()
    const first = Number(a),
      last = b ? Number(b) : first
    if (
      !/^\d+$/.test(a) ||
      (b && !/^\d+$/.test(b)) ||
      first < 1 ||
      last > 604 ||
      last < first ||
      !date
    ) {
      setError('validation')
      return
    }
    void send({
      type: 'record',
      body: {
        id: crypto.randomUUID(),
        studentId,
        fromPage: first,
        toPage: last,
        memorizedOn: date,
        enrollmentId: creditValue || null,
      },
    })
  }
  const visible = data?.pages.filter((p) => !memoScope || p.enrollmentId === memoScope) ?? []
  const errorText =
    error === 'duplicate'
      ? tr('Already recorded.', 'هذا الحفظ مسجّل مسبقاً.')
      : error === 'rejected'
        ? tr(
            'The request was rejected. Check access, enrollment, and the current record.',
            'رُفض الطلب. تحقق من الصلاحية والتسجيل والسجل الحالي.',
          )
        : error === 'validation'
          ? tr(
              'Enter a valid page range from 1 to 604 and a date.',
              'أدخل نطاق صفحات صحيحاً من ١ إلى ٦٠٤ وتاريخاً.',
            )
          : error === 'storage'
            ? tr(
                'Could not save the pending request on this device. No changes were sent.',
                'تعذر حفظ الطلب المعلق على هذا الجهاز. لم تُرسل أي تغييرات.',
              )
            : error === 'save'
              ? tr(
                  'The save may have reached the server. Retry the same request.',
                  'قد يكون الحفظ وصل إلى الخادم. أعد محاولة الطلب نفسه.',
                )
              : tr('Could not load memorization. Try again.', 'تعذر تحميل سجل الحفظ. حاول مجدداً.')
  const back = <WorkspaceBackButton label={tr('Back', 'رجوع')} onClick={onBack} />
  return (
    <div className="memorization">
      {mode === 'record' || !data ? (
        <WorkspacePageHeader
          title={
            mode === 'record' ? tr('Record pages', 'تسجيل صفحات') : tr('Memorization', 'سجل الحفظ')
          }
          parent={back}
        >
          <p>{studentName}</p>
        </WorkspacePageHeader>
      ) : null}
      {message && (
        <div role="status" className="memo-feedback">
          {message}
          {undo && canWrite && (
            <button
              disabled={busy || !!pending}
              onClick={() =>
                void send({
                  type: 'correct',
                  body: { id: crypto.randomUUID(), studentId, eventId: undo, kind: 'undo' },
                })
              }
            >
              {tr('Undo', 'تراجع')}
            </button>
          )}
        </div>
      )}
      {error && (
        <p role="alert">
          {errorText}{' '}
          {!data && (
            <button
              className="secondary icon-button"
              onClick={() => void load()}
              aria-label={tr('Try again', 'حاول مجدداً')}
              title={tr('Try again', 'حاول مجدداً')}
            >
              <RefreshCw size={18} aria-hidden="true" />
            </button>
          )}
        </p>
      )}
      {pending && (
        <div className="panel">
          <p>
            {tr(
              'A request is pending. Retry it before making another change.',
              'يوجد طلب معلق. أعد محاولته قبل إجراء تغيير آخر.',
            )}
          </p>
          <button
            className="secondary icon-button"
            disabled={busy}
            onClick={() => void send(pending, true)}
            aria-label={tr('Retry pending request', 'إعادة محاولة الطلب المعلق')}
            title={tr('Retry pending request', 'إعادة محاولة الطلب المعلق')}
          >
            <RefreshCw size={18} aria-hidden="true" />
          </button>
        </div>
      )}
      {!data ? (
        !error && <p role="status">{tr('Loading…', 'جارٍ التحميل…')}</p>
      ) : mode === 'record' ? (
        <form className="panel memorization-form" onSubmit={submit}>
          <div className="memorization-fields">
            <label>
              {tr('From page', 'من الصفحة')}
              <input
                inputMode="numeric"
                value={from}
                onChange={(event) => setFrom(event.target.value)}
                required
              />
            </label>
            <label>
              {tr('To page', 'إلى الصفحة')}
              <input
                inputMode="numeric"
                value={to}
                onChange={(event) => setTo(event.target.value)}
                placeholder={tr('Optional', 'اختياري')}
              />
            </label>
          </div>
          <p>
            {tr(
              'Madani mushaf, pages 1–604. Leave the second field blank for one page.',
              'مصحف المدينة، من ١ إلى ٦٠٤. اترك الحقل الثاني فارغاً لتسجيل صفحة واحدة.',
            )}
          </p>
          <label>
            {tr('Memorized on', 'تاريخ الحفظ')}
            <input
              type="date"
              value={date}
              onChange={(event) => setDate(event.target.value)}
              required
            />
          </label>
          <label>
            {tr('Course credit', 'احتساب الدورة')}
            <select value={creditValue} onChange={(event) => setCredit(event.target.value)}>
              <option value="">{tr('Without a course', 'بلا دورة')}</option>
              {data.enrollments
                .filter((item) => item.active && item.open)
                .map((item) => (
                  <option value={item.id} key={item.id}>
                    {item.name}
                  </option>
                ))}
            </select>
          </label>
          <div className="memorization-actions">
            <button
              className="primary icon-button"
              disabled={!canWrite || busy || !!pending}
              aria-label={tr('Save pages', 'حفظ الصفحات')}
              title={tr('Save pages', 'حفظ الصفحات')}
            >
              <Save size={18} aria-hidden="true" />
            </button>
            <button
              type="button"
              className="secondary icon-button"
              onClick={onBack}
              aria-label={tr('Cancel', 'إلغاء')}
              title={tr('Cancel', 'إلغاء')}
            >
              <X size={18} aria-hidden="true" />
            </button>
          </div>
        </form>
      ) : (
        <>
          <MemorizationBrowser
            {...{ data, studentId, studentName, onBack }}
            initial={initialCredit}
            onRange={onRecord}
            write={canWrite && !pending && !busy ? (item) => void send(item) : undefined}
          />
          <details className="memo-history">
            <summary>{tr('Page history and corrections', 'سجل الصفحات والتصحيحات')}</summary>
            <section className="panel">
              {visible.length === 0 ? (
                <p>{tr('No pages recorded yet.', 'لا توجد صفحات مسجلة بعد.')}</p>
              ) : (
                <table className="memorization-pages-table">
                  <thead>
                    <tr>
                      <th>{tr('Page', 'الصفحة')}</th>
                      <th>{tr('Memorized on', 'تاريخ الحفظ')}</th>
                      <th>{tr('Course credit', 'احتساب الدورة')}</th>
                      <th>{tr('Actions', 'الإجراءات')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {adjacentPageGroups(
                      visible,
                      (page) => page.page,
                      (a, b) =>
                        a.memorizedOn === b.memorizedOn && a.enrollmentId === b.enrollmentId,
                    ).map((group) => {
                      const first = group[0]
                      const range = pageRange(first.page, group[group.length - 1].page)
                      const isExpanded = expanded.includes(first.id)
                      return (
                        <Fragment key={first.id}>
                          {group.length > 1 && (
                            <tr>
                              <td data-label={tr('Page', 'الصفحة')}>
                                <bdi dir="ltr">{range}</bdi>
                              </td>
                              <td data-label={tr('Memorized on', 'تاريخ الحفظ')}>
                                <bdi>{first.memorizedOn}</bdi>
                              </td>
                              <td data-label={tr('Course credit', 'احتساب الدورة')}>
                                {data.enrollments.find((item) => item.id === first.enrollmentId)
                                  ?.name ?? tr('Without a course', 'بلا دورة')}
                              </td>
                              <td data-label={tr('Actions', 'الإجراءات')}>
                                <Button
                                  type="button"
                                  className="secondary icon-button"
                                  aria-expanded={isExpanded}
                                  aria-label={`${isExpanded ? tr('Collapse pages', 'طي الصفحات') : tr('Expand pages', 'عرض الصفحات')} ${range}`}
                                  title={`${isExpanded ? tr('Collapse pages', 'طي الصفحات') : tr('Expand pages', 'عرض الصفحات')} ${range}`}
                                  onClick={() =>
                                    setExpanded((items) =>
                                      isExpanded
                                        ? items.filter((id) => id !== first.id)
                                        : [...items, first.id],
                                    )
                                  }
                                >
                                  {isExpanded ? (
                                    <ChevronUp size={18} aria-hidden="true" />
                                  ) : (
                                    <ChevronDown size={18} aria-hidden="true" />
                                  )}
                                </Button>
                              </td>
                            </tr>
                          )}
                          {(group.length === 1 || isExpanded) &&
                            group.map((page) => (
                              <tr key={page.id}>
                                <td data-label={tr('Page', 'الصفحة')}>
                                  <bdi>{page.page}</bdi>
                                </td>
                                <td data-label={tr('Memorized on', 'تاريخ الحفظ')}>
                                  <bdi>{page.memorizedOn}</bdi>
                                </td>
                                <td data-label={tr('Course credit', 'احتساب الدورة')}>
                                  <select
                                    aria-label={`${tr('Course credit for page', 'احتساب الصفحة')} ${page.page}`}
                                    value={page.enrollmentId ?? ''}
                                    disabled={!canWrite || busy || !!pending}
                                    onChange={(event) =>
                                      void send({
                                        type: 'correct',
                                        body: {
                                          id: crypto.randomUUID(),
                                          studentId,
                                          eventId: page.id,
                                          kind: 'credit',
                                          enrollmentId: event.target.value || null,
                                        },
                                      })
                                    }
                                  >
                                    <option value="">{tr('Without a course', 'بلا دورة')}</option>
                                    {data.enrollments
                                      .filter(
                                        (item) =>
                                          (item.active && item.open) ||
                                          item.id === page.enrollmentId,
                                      )
                                      .map((item) => (
                                        <option key={item.id} value={item.id}>
                                          {item.name}
                                        </option>
                                      ))}
                                  </select>
                                </td>
                                <td data-label={tr('Actions', 'الإجراءات')}>
                                  <button
                                    className="secondary icon-button"
                                    disabled={!canWrite || busy || !!pending}
                                    onClick={() => {
                                      if (
                                        !window.confirm(
                                          tr(
                                            `Remove page ${page.page}?`,
                                            `إزالة الصفحة ${page.page}؟`,
                                          ),
                                        )
                                      )
                                        return
                                      void send({
                                        type: 'correct',
                                        body: {
                                          id: crypto.randomUUID(),
                                          studentId,
                                          eventId: page.id,
                                          kind: 'remove',
                                        },
                                      })
                                    }}
                                    aria-label={`${tr('Remove page', 'إزالة الصفحة')} ${page.page}`}
                                    title={`${tr('Remove page', 'إزالة الصفحة')} ${page.page}`}
                                  >
                                    <Trash2 size={18} aria-hidden="true" />
                                  </button>
                                </td>
                              </tr>
                            ))}
                        </Fragment>
                      )
                    })}
                  </tbody>
                </table>
              )}
            </section>
          </details>
        </>
      )}
    </div>
  )
}

export function CourseMemorization({
  courseId,
  userId,
  onStudent,
}: {
  courseId: string
  userId: string
  onStudent: (studentId: string, studentName: string) => void
}) {
  const { language } = useLanguage()
  const tr = (en: string, ar: string) => (language === 'ar' ? ar : en)
  const [data, setData] = useState<z.infer<typeof courseSchema> | null>(null)
  const [error, setError] = useState(false)
  const load = useCallback(
    async (signal?: AbortSignal) => {
      try {
        const result = await request(
          `/api/memorization?${new URLSearchParams({ courseId })}`,
          userId,
          undefined,
          false,
          undefined,
          signal,
        )
        if (!signal?.aborted) {
          setData(courseSchema.parse(result))
          setError(false)
        }
      } catch {
        if (!signal?.aborted) {
          setData(null)
          setError(true)
        }
      }
    },
    [courseId, userId],
  )
  useEffect(() => {
    const abort = new AbortController()
    // oxlint-disable-next-line react/set-state-in-effect -- Publish the asynchronous network result.
    void load(abort.signal)
    return () => abort.abort()
  }, [load])
  return (
    <section className="panel memorization">
      {error ? (
        <p role="alert">
          {tr('Could not load memorization.', 'تعذر تحميل سجل الحفظ.')}{' '}
          <button
            className="secondary icon-button"
            onClick={() => void load()}
            aria-label={tr('Try again', 'حاول مجدداً')}
            title={tr('Try again', 'حاول مجدداً')}
          >
            <RefreshCw size={18} aria-hidden="true" />
          </button>
        </p>
      ) : !data ? (
        <p role="status">{tr('Loading…', 'جارٍ التحميل…')}</p>
      ) : data.students.length === 0 ? (
        <p>{tr('No students in this course.', 'لا يوجد طلاب في هذه الدورة.')}</p>
      ) : (
        <table className="memorization-summary-table">
          <thead>
            <tr>
              <th>{tr('Student', 'الطالب')}</th>
              <th>{tr('Credited pages', 'الصفحات المحتسبة')}</th>
              <th>{tr('Count', 'العدد')}</th>
            </tr>
          </thead>
          <tbody>
            {data.students.map((student) => (
              <tr key={student.id}>
                <td data-label={tr('Student', 'الطالب')}>
                  <button
                    className="memorization-link"
                    onClick={() => onStudent(student.id, studentDisplayName(student))}
                  >
                    {studentDisplayName(student)}
                  </button>
                </td>
                <td data-label={tr('Credited pages', 'الصفحات المحتسبة')}>
                  <bdi dir="ltr">
                    {pageRanges(student.pages, language === 'ar' ? '، ' : ', ') || '—'}
                  </bdi>
                </td>
                <td data-label={tr('Count', 'العدد')}>{new Set(student.pages).size}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  )
}
