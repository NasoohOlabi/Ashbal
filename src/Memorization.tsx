import { Button } from '@base-ui/react/button'
import { ChevronDown, ChevronUp, RefreshCw, Save, Trash2, X } from 'lucide-react'
import { Fragment, useEffect, useMemo, useState, type FormEvent } from 'react'
import { z } from 'zod'
import { adjacentPageGroups, pageRange, pageRanges } from './pageRanges'
import { NeonRequestError, request } from './neon'
import { today, setQuery, useQueryState } from './queryState'
import { studentDisplayName } from './studentSearch'
import { useLanguage } from './useLanguage'
import { WorkspaceBackButton } from './WorkspaceBackButton'
import { WorkspacePageHeader } from './WorkspacePageHeader'
import { MemorizationBrowser } from './MemorizationBrowser'
import { projectRecord, studentMemorizationReplica } from './memorizationModel'
import { memorizationRecordSchema } from '../shared/workspaceEdits'
import { useRoleReplica } from './useRoleReplica'
import { useWorkspaceEdits } from './useWorkspaceEdits'
import { useWorkspaceToastManager, type ToastRequest } from './useWorkspaceToast'
import { visibleEdit } from './workspaceProjection'
import './memorization.css'
import './memorizationBrowser.css'

const courseSchema = z.object({
  students: z.array(
    z.object({
      id: z.string(),
      name: z.string(),
      firstName: z.string().nullable().optional(),
      lastName: z.string().nullable().optional(),
      nameQualifier: z.string().nullable().optional(),
      pages: z.array(z.number().int()),
    }),
  ),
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
  z.object({ type: z.literal('record'), body: memorizationRecordSchema }),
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
  administrator,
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
  administrator: boolean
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
  const definition = useMemo(() => studentMemorizationReplica(studentId), [studentId])
  const { data: confirmed, error: readError, refresh: load } = useRoleReplica(definition, userId)
  const { entries, delivery } = useWorkspaceEdits()
  const data = useMemo(() => {
    let history = confirmed
    if (history)
      for (const entry of entries) {
        if (visibleEdit(entry, definition.kind) && entry.change.path === '/api/memorization/record')
          history = projectRecord(history, entry.change.body)
      }
    return history
  }, [confirmed, entries, definition.kind])
  const [writeError, setError] = useState('')
  const error = writeError || (!data && readError ? 'load' : '')
  const { show, dismiss } = useWorkspaceToastManager()
  const [busy, setBusy] = useState(false)
  const [from, setFrom] = useState('')
  const [to, setTo] = useState('')
  const [date, setDate] = useState(today)
  const [credit, setCredit] = useState<string | null>(null)
  const [undo, setUndo] = useState<(ToastRequest & { id: string }) | null>(null)
  useEffect(() => {
    if (!undo || !canWrite) return
    show(undo)
    return () => dismiss(undo.id)
  }, [undo, canWrite, show, dismiss])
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
  const { memoScope } = useQueryState()
  const selected = data?.enrollments.find((item) => item.courseId === courseId)
  const initialCredit =
    data?.enrollments.find((e) => e.id === memoScope && e.active && e.open)?.id ??
    (preselectCourse && selected?.active && selected.open ? selected.id : '')
  const creditValue = administrator
    ? (credit ?? initialCredit)
    : selected?.active && selected.open
      ? selected.id
      : ''
  async function send(item: Pending, saved = false) {
    if (busy || !canWrite) return
    setError('')
    setUndo(null)
    const local = delivery && item.type === 'record'
    if (!saved && !local) {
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
      const queued =
        delivery && item.type === 'record'
          ? await delivery.save({ path: '/api/memorization/record', body: item.body })
          : await request(`/api/memorization/${item.type}`, userId, item.body, false).then(
              () => false,
            )
      if (!local || saved) sessionStorage.removeItem(key)
      setPending(null)
      if (!local) await load()
      const message = tr('Saved.', 'تم الحفظ.')
      if (item.type === 'record' && !queued) {
        const eventId = item.body.id
        setUndo({
          id: eventId,
          kind: 'success',
          message,
          action: {
            label: tr('Undo', 'تراجع'),
            onClick: () =>
              void send({
                type: 'correct',
                body: { id: crypto.randomUUID(), studentId, eventId, kind: 'undo' },
              }),
          },
        })
      } else {
        show({ id: item.body.id, kind: 'success', message })
      }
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
        if (cause.status === 409) await load()
        setError(cause.status === 409 && item.type === 'record' ? 'duplicate' : 'rejected')
      } else {
        setError(local ? 'storage' : 'save')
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
  const historyGroups = adjacentPageGroups(
    visible,
    (page) => page.page,
    (a, b) => a.memorizedOn === b.memorizedOn && a.enrollmentId === b.enrollmentId,
  )
  // Keep the latest work visible on return, including a backdated local
  // save, even when there are older ranges under the same course.
  const currentDay = today()
  const showHistory =
    historyGroups.length === 1 ||
    visible.some((page) => page.id.startsWith('pending:') || page.memorizedOn === currentDay)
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
                placeholder={tr('1–604', '١ إلى ٦٠٤')}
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
            <select
              disabled={!administrator}
              value={creditValue}
              onChange={(event) => setCredit(event.target.value)}
            >
              <option value="" disabled={!administrator}>
                {tr('Without a course', 'بلا دورة')}
              </option>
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
              disabled={!canWrite || busy || !!pending || (!administrator && !creditValue)}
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
            {...{ data, studentId, studentName, administrator, onBack }}
            initial={creditValue}
            onRange={onRecord}
            write={
              canWrite && (administrator || !!creditValue) && !pending && !busy
                ? (item) => void send(item)
                : undefined
            }
          />
          <details className="memo-history" open={showHistory}>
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
                    {historyGroups.map((group) => {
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
                                    disabled={
                                      !administrator ||
                                      !canWrite ||
                                      busy ||
                                      !!pending ||
                                      page.id.startsWith('pending:') ||
                                      !navigator.onLine
                                    }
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
                                    <option value="" disabled={!administrator}>
                                      {tr('Without a course', 'بلا دورة')}
                                    </option>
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
                                    disabled={
                                      !canWrite ||
                                      busy ||
                                      !!pending ||
                                      page.id.startsWith('pending:') ||
                                      !navigator.onLine
                                    }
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
  const definition = useMemo(
    () => ({
      kind: 'course-memo:' + courseId,
      role: 'administrator' as const,
      path: '/api/memorization?' + new URLSearchParams({ courseId }),
      schema: courseSchema,
    }),
    [courseId],
  )
  const { data, error, refresh: load } = useRoleReplica(definition, userId)
  return (
    <section className="panel memorization">
      {error && !data ? (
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
