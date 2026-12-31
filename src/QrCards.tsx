import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { z } from 'zod'
import { projectEvents } from '../shared/ledger'
import type { neonAdminBoardSchema } from '../shared/neon'
import { studentDisplayName } from '../shared/studentSearch'
import { courseNameEn } from './brand/names'
import { QrCardPicker } from './QrCardPicker'
import { QrPrintConfirmation } from './QrPrintConfirmation'
import { pendingBatches, storeBatch, statusResponseSchema, type PrintBatch } from './qrPrintBatch'
import { request } from './neon'
import { QrCardPrintOptions } from './QrCardPrintOptions'
import { createQrCardPdf } from './qrCardPdf'
import { defaultQrCardPrintSettings, qrCardLayout, type QrCardPrintSettings } from './qrCardPrint'
import { setQuery, useQueryState } from './queryState'
import { useStaffReplica } from './staffReplicaContext'

const cardSchema = z.object({
  studentId: z.uuid(),
  name: z.string(),
  qr: z.string().regex(/^ABQ1\.[A-Za-z0-9_-]{22}$/),
  revision: z.string().regex(/^\d+$/),
})
const responseSchema = z.object({ cards: z.array(cardSchema) })
type StatusResult = { key: string } & (
  ({ kind: 'loaded' } & z.infer<typeof statusResponseSchema>) | { kind: 'error' }
)
const exportBatchSize = 250
type Student = Pick<
  z.infer<typeof neonAdminBoardSchema>['students'][number],
  'studentId' | 'active' | 'groupName' | 'name' | 'nameQualifier'
>

export function QrCards({
  students,
  userId,
  ar,
}: {
  students: Student[]
  userId: string
  ar: boolean
}) {
  const { qrScope: scope, qrGroup: group, qrCourse, qrCourseStudents } = useQueryState()
  const ledger = useStaffReplica()
  const { courses, enrollments, focus, confirmedEvents } = ledger
  const course = courses.some((item) => item.id === qrCourse) ? qrCourse : ''
  const [print, setPrint] = useState<QrCardPrintSettings>(() =>
    scope === 'selection'
      ? { ...defaultQrCardPrintSettings, size: 'wallet' }
      : defaultQrCardPrintSettings,
  )
  const [batches, setBatches] = useState(() => pendingBatches(userId))
  const pendingIds = useMemo(
    () => new Set(batches.flatMap((batch) => batch.cards.map((card) => card.studentId))),
    [batches],
  )
  const [notice, setNotice] = useState('')
  const confirmations = useRef<HTMLDivElement>(null)
  const names = useMemo(
    () => new Map(students.map((s) => [s.studentId, studentDisplayName(s)])),
    [students],
  )
  const courseGroups = useMemo(
    () =>
      new Map(
        enrollments
          .filter((e) => e.courseId === course && e.active && !e.provisional && e.groupId)
          .map((e) => [e.studentId, e]),
      ),
    [enrollments, course],
  )
  const groupNames = useMemo(
    () => new Map([...courseGroups].map(([id, e]) => [id, e.groupName ?? ''])),
    [courseGroups],
  )
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [status, setStatus] = useState<StatusResult | null>(null)
  const [statusTry, setStatusTry] = useState(0)
  const [selection, setSelection] = useState<{ key: string; copies: Map<string, number> } | null>(
    null,
  )
  const pendingExport = useRef<AbortController | null>(null)
  useLayoutEffect(() => () => pendingExport.current?.abort(), [])
  const choosingStudents = scope === 'selection'
  const canLoadStatus = choosingStudents && (!qrCourse || !!course)
  const selectionKey = JSON.stringify([userId, course])
  const statusKey = JSON.stringify([selectionKey, ar, statusTry])
  useEffect(() => {
    if (!canLoadStatus) return
    const controller = new AbortController()
    const { signal } = controller
    void request(
      '/api/admin/qr-cards/status',
      userId,
      {
        courseId: course || undefined,
        activeOnly: false,
        missingCardOnly: false,
        language: ar ? 'ar' : 'en',
      },
      true,
      undefined,
      signal,
    )
      .then((response) => {
        const parsed = statusResponseSchema.parse(response)
        if (!signal.aborted) setStatus({ kind: 'loaded', key: statusKey, ...parsed })
      })
      .catch(() => {
        if (!signal.aborted) setStatus({ kind: 'error', key: statusKey })
      })
    return () => controller.abort()
  }, [ar, canLoadStatus, course, statusKey, students, userId])
  const currentStatus = canLoadStatus && status?.key === statusKey ? status : null
  const rosterReady = ledger.loaded && !ledger.offline && !ledger.invalidSnapshot
  const ready = choosingStudents ? currentStatus?.kind === 'loaded' : rosterReady
  const byAttendance = scope === 'all' || (scope === 'course' && qrCourseStudents === 'active')
  const eligible = useMemo(() => {
    const ids = new Set<string>()
    if (
      !rosterReady ||
      scope === 'selection' ||
      scope === 'group' ||
      (scope === 'course' && !course)
    )
      return ids
    const membership = new Map<string, string>()
    for (const entry of enrollments) {
      if (scope === 'course' && entry.courseId !== course) continue
      if (byAttendance) membership.set(entry.id, entry.studentId)
      else if (entry.active && !entry.provisional) ids.add(entry.studentId)
    }
    if (byAttendance) {
      const attendance =
        focus?.kind === 'summary' || focus?.kind === 'register'
          ? focus.summary.attendance
          : projectEvents(confirmedEvents).attendance
      for (const { value } of attendance) {
        if (
          value.status === 'present' &&
          value.enrollmentId &&
          membership.get(value.enrollmentId) === value.studentId
        )
          ids.add(value.studentId)
      }
    }
    return ids
  }, [byAttendance, confirmedEvents, course, enrollments, focus, rosterReady, scope])
  const statusStudents = currentStatus?.kind === 'loaded' ? currentStatus.students : []
  const copies = new Map<string, number>()
  if (choosingStudents && selection?.key === selectionKey) {
    for (const student of statusStudents) {
      const count = selection.copies.get(student.studentId)
      if (count && student.active) copies.set(student.studentId, count)
    }
  }
  const selected = choosingStudents
    ? [...copies.keys()]
    : [
        ...new Set(
          students
            .filter(
              (student) =>
                student.active &&
                (scope === 'group'
                  ? group !== '' && courseGroups.get(student.studentId)?.groupId === group
                  : eligible.has(student.studentId)),
            )
            .map((student) => student.studentId),
        ),
      ]
  const selectedIds = new Set(selected)
  const selectedWithTwinCard = statusStudents.filter(
    (student) => student.inactiveTwinHasCard && selectedIds.has(student.studentId),
  )
  const groups = [
    ...new Map([...courseGroups.values()].map((e) => [e.groupId, e.groupName])).entries(),
  ].sort((a, b) => (a[1] ?? '').localeCompare(b[1] ?? ''))
  const total = selected.reduce((sum, id) => sum + (copies.get(id) ?? 1), 0)
  const { pages, columns, rows } = qrCardLayout(print, total)
  function updateFilters(values: Record<string, string>) {
    setSelection(null)
    setStatus(null)
    setError('')
    setQuery(values)
  }
  function finish(batch: PrintBatch, changed?: number) {
    storeBatch(userId, batch, true)
    setBatches((current) => current.filter((item) => item.created !== batch.created))
    if (changed === undefined) return
    const printed = new Set(batch.cards.map((card) => card.studentId))
    setSelection(
      (current) =>
        current && {
          ...current,
          copies: new Map([...current.copies].filter(([id]) => !printed.has(id))),
        },
    )
    setNotice(
      ar
        ? `تم تأكيد الطباعة. عدد الطلاب المعلّمين لأول مرة ${changed}.`
        : `Printing confirmed. Newly marked students: ${changed}.`,
    )
    setStatusTry((attempt) => attempt + 1)
  }
  async function download() {
    if (pendingExport.current || !ready || !selected.length) return
    const controller = new AbortController()
    const { signal } = controller
    pendingExport.current = controller
    setBusy(true)
    setError('')
    try {
      const cards: z.infer<typeof cardSchema>[] = []
      for (let offset = 0; offset < selected.length; offset += exportBatchSize) {
        const studentIds = selected.slice(offset, offset + exportBatchSize)
        const expected = new Set(studentIds)
        const batch = responseSchema.parse(
          await request(
            '/api/admin/qr-cards/export',
            userId,
            { studentIds },
            true,
            undefined,
            signal,
          ),
        ).cards
        if (batch.some((card) => !expected.delete(card.studentId)) || expected.size)
          throw new Error('Selection changed')
        cards.push(...batch)
      }
      signal.throwIfAborted()
      const sheets = cards.flatMap((card) =>
        Array.from({ length: copies.get(card.studentId) ?? 1 }, () => card),
      )
      const blob = await createQrCardPdf({ cards: sheets, print, ar, signal })
      signal.throwIfAborted()
      const url = URL.createObjectURL(blob)
      const link = document.createElement('a')
      link.href = url
      const created = Date.now()
      const timestamp = new Date(created).toISOString().replace('T', '_').replaceAll(':', '-')
      link.download = `${courseNameEn.toLowerCase().replace(/[^a-z0-9]+/g, '-')}-cards-${timestamp}.pdf`
      link.click()
      const batch = {
        created,
        cards: cards.map(({ studentId, revision }) => ({
          studentId,
          revision,
          copies: copies.get(studentId) ?? 1,
        })),
      }
      const saved = storeBatch(userId, batch)
      setNotice(
        saved
          ? ''
          : ar
            ? 'أكّد قبل إغلاق الصفحة. تعذر حفظ الدفعة في هذا المتصفح.'
            : 'Confirm before leaving. This browser could not save the pending batch.',
      )
      setBatches((current) => [batch, ...current])
      requestAnimationFrame(() => confirmations.current?.focus())
      setTimeout(() => URL.revokeObjectURL(url), 1000)
    } catch {
      if (!signal.aborted)
        setError(
          ar
            ? 'تعذر تصدير البطاقات. تحقق من اختيار الطلاب وحاول مجدداً.'
            : 'Could not export cards. Check the selected students and try again.',
        )
    } finally {
      pendingExport.current = null
      if (!signal.aborted) setBusy(false)
    }
  }
  return (
    <section className="panel role-section grid grid-cols-1 gap-4">
      {(batches.length > 0 || notice) && (
        <div ref={confirmations} tabIndex={-1} className="grid min-w-0 gap-2">
          {notice && <p role="status">{notice}</p>}
          {batches.map((batch) => (
            <QrPrintConfirmation
              key={batch.created}
              batch={batch}
              names={names}
              userId={userId}
              ar={ar}
              onFinish={(changed) => finish(batch, changed)}
            />
          ))}
        </div>
      )}
      <div
        className={
          choosingStudents
            ? 'grid min-w-0 grid-cols-1 gap-5 xl:grid-cols-[minmax(0,1.65fr)_minmax(18rem,1fr)] xl:gap-8'
            : 'grid min-w-0 gap-3'
        }
      >
        <div className="min-w-0">
          <fieldset disabled={busy} className="mb-3 flex min-w-0 flex-wrap gap-3">
            <label className="max-w-full flex-[1_1_11rem]">
              {ar ? 'الطلاب' : 'Students'}
              <select
                value={scope}
                onChange={(event) => {
                  const value = event.target.value
                  if (
                    value === 'all' ||
                    value === 'group' ||
                    value === 'course' ||
                    value === 'selection'
                  )
                    updateFilters({ qrScope: value })
                }}
              >
                <option value="selection">
                  {ar ? 'اختيار بطاقات للطباعة' : 'Choose cards to print'}
                </option>
                <option value="all">{ar ? 'كل الطلاب النشطين' : 'All active students'}</option>
                <option value="course">{ar ? 'طلاب دورة' : 'Students in a course'}</option>
                <option value="group">{ar ? 'طلاب مجموعة' : 'Students in a group'}</option>
              </select>
            </label>
            {scope === 'group' && course && (
              <label className="max-w-full flex-[1_1_11rem]">
                {ar ? 'المجموعة' : 'Group'}
                <select
                  value={group}
                  onChange={(event) => setQuery({ qrGroup: event.target.value })}
                >
                  <option value="">{ar ? 'اختر مجموعة' : 'Choose a group'}</option>
                  {groups.map(([id, item]) => (
                    <option key={id} value={id ?? ''}>
                      {item}
                    </option>
                  ))}
                </select>
              </label>
            )}
            {(scope === 'course' || scope === 'group' || choosingStudents) && (
              <label className="max-w-full flex-[1_1_11rem]">
                {ar ? 'الدورة' : 'Course'}
                <select
                  value={course}
                  onChange={(event) => updateFilters({ qrCourse: event.target.value, qrGroup: '' })}
                >
                  <option value="">
                    {choosingStudents
                      ? ar
                        ? 'كل الطلاب'
                        : 'All students'
                      : ar
                        ? 'اختر دورة'
                        : 'Choose a course'}
                  </option>
                  {courses.map((item) => (
                    <option key={item.id} value={item.id}>
                      {item.name}
                    </option>
                  ))}
                </select>
              </label>
            )}
            {scope === 'course' && course && (
              <label className="max-w-full flex-[1_1_11rem]">
                {ar ? 'طلاب الدورة' : 'Course students'}
                <select
                  value={qrCourseStudents}
                  onChange={(event) =>
                    setQuery({
                      qrCourseStudents: event.target.value === 'enrolled' ? 'enrolled' : '',
                    })
                  }
                >
                  <option value="active">{ar ? 'الطلاب النشطون' : 'Active students'}</option>
                  <option value="enrolled">
                    {ar ? 'كل الطلاب المسجلين' : 'All enrolled students'}
                  </option>
                </select>
              </label>
            )}
          </fieldset>
          {(scope === 'all' || (course && byAttendance)) && (
            <p>
              {scope === 'all'
                ? ar
                  ? 'يشمل الطلاب النشطين في السجل ممن سُجّل لهم حضور يوم واحد على الأقل في إحدى الدورات.'
                  : 'Includes students on the active roster with at least one day marked Present in any course.'
                : ar
                  ? 'يشمل الطلاب النشطين في السجل ممن سُجّل لهم حضور يوم واحد على الأقل في هذه الدورة.'
                  : 'Includes students on the active roster with at least one day marked Present in this course.'}
            </p>
          )}
          {choosingStudents ? (
            currentStatus?.kind === 'loaded' ? (
              <fieldset disabled={busy} className="min-w-0">
                <QrCardPicker
                  key={selectionKey}
                  students={statusStudents}
                  groups={groupNames}
                  pendingIds={pendingIds}
                  copies={copies}
                  ar={ar}
                  perPage={columns * rows}
                  onChange={(next) => {
                    setError('')
                    setSelection({ key: selectionKey, copies: next })
                  }}
                />
              </fieldset>
            ) : currentStatus?.kind === 'error' ||
              (!canLoadStatus && (ledger.error || ledger.loaded)) ? (
              <div className="flex flex-wrap items-center gap-2">
                <p role="alert">
                  {ar ? 'تعذر تحميل حالة بطاقات الطلاب.' : 'Could not load student card status.'}
                </p>
                <button
                  type="button"
                  className="secondary"
                  onClick={() => {
                    if (canLoadStatus) setStatusTry((attempt) => attempt + 1)
                    else if (ledger.loaded) updateFilters({ qrCourse: '' })
                    else void ledger.refresh()
                  }}
                >
                  {!canLoadStatus && ledger.loaded
                    ? ar
                      ? 'كل الطلاب'
                      : 'All students'
                    : ar
                      ? 'إعادة المحاولة'
                      : 'Retry'}
                </button>
              </div>
            ) : (
              <p role="status">{ar ? 'جارٍ تحميل حالة البطاقات…' : 'Loading card status…'}</p>
            )
          ) : ready ? (
            <p aria-live="polite">
              {selected.length} {ar ? 'طالب' : selected.length === 1 ? 'student' : 'students'}
            </p>
          ) : ledger.error ? (
            <p role="alert">
              {ar
                ? 'تعذر تحميل سجلات الطلاب. اضغط على تحديث للمحاولة مجدداً.'
                : 'Could not load student records. Use Refresh to try again.'}
            </p>
          ) : (
            <p role="status">{ar ? 'جارٍ تحميل سجلات الطلاب…' : 'Loading student records…'}</p>
          )}
        </div>
        <div className="grid min-w-0 content-start gap-3">
          {choosingStudents && (
            <div
              className="flex flex-wrap items-baseline justify-between gap-2 border-b border-[var(--table-border)] pb-2"
              aria-live="polite"
            >
              <span>
                {ar ? 'عدد الطلاب المحددين' : 'Selected students'} {selected.length}
              </span>
              <strong className="text-xl tabular-nums">
                {ar ? `البطاقات ${total}` : `${total} ${total === 1 ? 'card' : 'cards'}`}
              </strong>
            </div>
          )}
          <fieldset disabled={busy} className="min-w-0">
            <QrCardPrintOptions value={print} onChange={setPrint} ar={ar} />
          </fieldset>
          {ready && choosingStudents && print.paper !== 'card' && (
            <SheetCapacity print={print} total={total} ar={ar} />
          )}
          {ready && total > 0 && (
            <p>
              {pages}{' '}
              {ar
                ? 'صفحة. اطبع بالحجم الفعلي 100٪.'
                : `${pages === 1 ? 'page' : 'pages'}. Print at actual size (100%).`}
            </p>
          )}
          {error && <p role="alert">{error}</p>}
          {selectedWithTwinCard.length > 0 && (
            <div role="status">
              <p>
                {ar
                  ? 'توجد بطاقات مطبوعة لسجلات غير نشطة تحمل أسماء الطلاب المحددين أدناه.'
                  : 'Printed cards exist for inactive records with the same names as these selected students.'}
              </p>
              <ul>
                {selectedWithTwinCard.map((student) => (
                  <li key={student.studentId} className="font-medium">
                    <bdi>{student.displayName}</bdi>
                  </li>
                ))}
              </ul>
            </div>
          )}
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              className="primary w-full sm:w-auto xl:w-full"
              disabled={busy || !ready || !selected.length}
              onClick={() => void download()}
            >
              {ar ? 'تنزيل PDF' : 'Download PDF'}
            </button>
            {busy && <p role="status">{ar ? 'جارٍ إعداد PDF…' : 'Preparing PDF…'}</p>}
          </div>
        </div>
      </div>
    </section>
  )
}

function SheetCapacity({
  print,
  total,
  ar,
}: {
  print: QrCardPrintSettings
  total: number
  ar: boolean
}) {
  const { columns, rows, pages, width, height, pageWidth, pageHeight, left, top, gap } =
    qrCardLayout(print, total)
  const capacity = columns * rows
  const free = capacity * pages - total
  return (
    <div className="flex items-center gap-3 text-sm">
      <svg
        aria-hidden
        className="w-12 shrink-0 rounded-sm border border-[var(--table-border)]"
        viewBox={`0 0 ${pageWidth} ${pageHeight}`}
      >
        {Array.from({ length: capacity }, (_, i) => (
          <rect
            key={i}
            x={left + (i % columns) * (width + gap) + 2}
            y={top + Math.floor(i / columns) * (height + gap) + 2}
            width={width - 4}
            height={height - 4}
            rx="3"
            fill="currentColor"
            opacity={total && i < capacity - free ? 0.8 : 0.14}
          />
        ))}
      </svg>
      <div>
        <strong>{ar ? `سعة الورقة ${capacity} بطاقة` : `${capacity} cards per sheet`}</strong>
        {total > 0 && (
          <p className="muted">
            {free
              ? ar
                ? `أماكن فارغة في الورقة الأخيرة: ${free}`
                : `${free} empty ${free === 1 ? 'space' : 'spaces'} on the last sheet`
              : ar
                ? 'كل الأوراق مكتملة'
                : 'All sheets full'}
          </p>
        )}
      </div>
    </div>
  )
}
