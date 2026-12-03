import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { z } from 'zod'
import { projectEvents } from '../shared/ledger'
import type { neonAdminBoardSchema } from '../shared/neon'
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
  revision: z.string(),
})
const responseSchema = z.object({ cards: z.array(cardSchema) })
const statusResponseSchema = z.object({
  students: z.array(
    z.object({
      studentId: z.uuid(),
      displayName: z.string(),
      active: z.boolean(),
      cardPrinted: z.boolean(),
      inactiveTwinHasCard: z.boolean(),
    }),
  ),
})
type StatusResult = { key: string } & (
  ({ kind: 'loaded' } & z.infer<typeof statusResponseSchema>) | { kind: 'error' }
)
const exportBatchSize = 250
type Student = Pick<
  z.infer<typeof neonAdminBoardSchema>['students'][number],
  'studentId' | 'active' | 'groupName'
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
  const {
    qrScope: scope,
    qrGroup: group,
    qrCourse,
    qrCourseStudents,
    qrIncludeInactive,
    qrMissingCard,
  } = useQueryState()
  const ledger = useStaffReplica()
  const { courses, enrollments, focus, confirmedEvents } = ledger
  const course = courses.some((item) => item.id === qrCourse) ? qrCourse : ''
  const [print, setPrint] = useState<QrCardPrintSettings>(defaultQrCardPrintSettings)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [status, setStatus] = useState<StatusResult | null>(null)
  const [statusTry, setStatusTry] = useState(0)
  const [selection, setSelection] = useState<{ key: string; ids: Set<string> } | null>(null)
  const pendingExport = useRef<AbortController | null>(null)
  useLayoutEffect(() => () => pendingExport.current?.abort(), [])
  const choosingStudents = scope === 'selection'
  const canLoadStatus = choosingStudents && (!qrCourse || ledger.loaded)
  const selectionKey = JSON.stringify([userId, course, qrIncludeInactive, qrMissingCard])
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
        activeOnly: !qrIncludeInactive,
        missingCardOnly: qrMissingCard,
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
  }, [ar, canLoadStatus, course, qrIncludeInactive, qrMissingCard, statusKey, students, userId])
  const currentStatus = canLoadStatus && status?.key === statusKey ? status : null
  const rosterReady = ledger.loaded && !ledger.offline && !ledger.invalidSnapshot
  const ready = choosingStudents
    ? currentStatus?.kind === 'loaded'
    : scope === 'group' || rosterReady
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
  const selectableIds = statusStudents.filter((student) => student.active).map((s) => s.studentId)
  const chosenIds = selection?.key === selectionKey ? selection.ids : undefined
  const selected = choosingStudents
    ? selectableIds.filter((id) => chosenIds?.has(id))
    : [
        ...new Set(
          students
            .filter(
              (student) =>
                student.active &&
                (scope === 'group'
                  ? group !== '' && student.groupName === group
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
    ...new Set(
      students
        .map((student) => student.groupName)
        .filter((value): value is string => Boolean(value)),
    ),
  ].sort()
  const { pages } = qrCardLayout(print, selected.length)
  function updateFilters(values: Record<string, string>) {
    setSelection(null)
    setStatus(null)
    setError('')
    setQuery(values)
  }
  function choose(ids: Iterable<string>) {
    setError('')
    setSelection({ key: selectionKey, ids: new Set(ids) })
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
      const blob = await createQrCardPdf({ cards, print, ar, signal })
      signal.throwIfAborted()
      const url = URL.createObjectURL(blob)
      const link = document.createElement('a')
      link.href = url
      const timestamp = new Date().toISOString().replace('T', '_').replaceAll(':', '-')
      link.download = `al-bouti-mosque-youth-course-cards-${timestamp}.pdf`
      link.click()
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
    <section className="panel role-section grid gap-4">
      <h2>
        {ar
          ? '\u0628\u0637\u0627\u0642\u0627\u062a \u0627\u0644\u062d\u0636\u0648\u0631'
          : 'Attendance cards'}
      </h2>
      <fieldset disabled={busy} className="flex min-w-0 flex-wrap gap-3">
        <label className="max-w-full">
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
                updateFilters({ qrScope: value === 'all' ? '' : value })
            }}
          >
            <option value="all">{ar ? 'كل الطلاب النشطين' : 'All active students'}</option>
            <option value="course">{ar ? 'طلاب دورة' : 'Students in a course'}</option>
            <option value="group">{ar ? 'طلاب مجموعة' : 'Students in a group'}</option>
            <option value="selection">{ar ? 'اختيار طلاب' : 'Select students'}</option>
          </select>
        </label>
        {scope === 'group' && (
          <label className="max-w-full">
            {ar ? 'المجموعة' : 'Group'}
            <select value={group} onChange={(event) => setQuery({ qrGroup: event.target.value })}>
              <option value="">{ar ? 'اختر مجموعة' : 'Choose a group'}</option>
              {groups.map((item) => (
                <option key={item} value={item}>
                  {item}
                </option>
              ))}
            </select>
          </label>
        )}
        {(scope === 'course' || choosingStudents) && (
          <label className="max-w-full">
            {ar ? 'الدورة' : 'Course'}
            <select
              value={course}
              onChange={(event) => updateFilters({ qrCourse: event.target.value })}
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
          <label className="max-w-full">
            {ar ? 'طلاب الدورة' : 'Course students'}
            <select
              value={qrCourseStudents}
              onChange={(event) =>
                setQuery({ qrCourseStudents: event.target.value === 'enrolled' ? 'enrolled' : '' })
              }
            >
              <option value="active">{ar ? 'الطلاب النشطون' : 'Active students'}</option>
              <option value="enrolled">
                {ar ? 'كل الطلاب المسجلين' : 'All enrolled students'}
              </option>
            </select>
          </label>
        )}
        {choosingStudents && (
          <>
            <label className="min-h-11 flex-row items-center self-end">
              <input
                type="checkbox"
                checked={!qrIncludeInactive}
                onChange={(event) =>
                  updateFilters({ qrIncludeInactive: event.target.checked ? '' : '1' })
                }
              />
              {ar ? 'الطلاب النشطون فقط' : 'Active students only'}
            </label>
            <label className="min-h-11 flex-row items-center self-end">
              <input
                type="checkbox"
                checked={qrMissingCard}
                onChange={(event) =>
                  updateFilters({ qrMissingCard: event.target.checked ? '1' : '' })
                }
              />
              {ar ? 'بدون علامة طباعة البطاقة' : 'Missing printed-card flag'}
            </label>
          </>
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
          <fieldset disabled={busy} className="grid min-w-0 gap-2">
            <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
              <button
                type="button"
                className="secondary"
                disabled={!selectableIds.length || selected.length === selectableIds.length}
                onClick={() => choose(selectableIds)}
              >
                {ar ? 'تحديد كل النتائج' : 'Select all filtered'}
              </button>
              <button
                type="button"
                className="secondary"
                disabled={!selected.length}
                onClick={() => choose([])}
              >
                {ar ? 'مسح التحديد' : 'Clear selection'}
              </button>
              <p aria-live="polite">
                {ar ? 'عدد الطلاب المحددين' : 'Selected students'} {selected.length}
              </p>
            </div>
            {statusStudents.length ? (
              <ul className="max-h-72 overflow-y-auto divide-y divide-[var(--dark-border,#e6e2d2)]">
                {statusStudents.map((student) => (
                  <li key={student.studentId}>
                    <label className="flex min-h-11 flex-row items-center gap-3 px-1 py-2">
                      <input
                        type="checkbox"
                        aria-label={student.displayName}
                        aria-describedby={`qr-status-${student.studentId}`}
                        disabled={!student.active}
                        checked={selectedIds.has(student.studentId)}
                        onChange={(event) => {
                          const ids = new Set(selectedIds)
                          if (event.target.checked) ids.add(student.studentId)
                          else ids.delete(student.studentId)
                          choose(ids)
                        }}
                      />
                      <span className="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-3 gap-y-1">
                        <bdi>{student.displayName}</bdi>
                        <span
                          id={`qr-status-${student.studentId}`}
                          className="grid gap-1 font-normal"
                        >
                          <span>
                            {!student.active && (ar ? 'طالب غير نشط · ' : 'Inactive student · ')}
                            {student.cardPrinted
                              ? ar
                                ? 'البطاقة معلّمة كمطبوعة'
                                : 'Card marked as printed'
                              : ar
                                ? 'علامة الطباعة مفقودة'
                                : 'Print flag missing'}
                          </span>
                          {student.inactiveTwinHasCard && (
                            <strong>
                              {ar
                                ? 'توجد بطاقة مطبوعة لسجل غير نشط بالاسم نفسه.'
                                : 'An inactive record with the same name has a printed card.'}
                            </strong>
                          )}
                        </span>
                      </span>
                    </label>
                  </li>
                ))}
              </ul>
            ) : (
              <p>{ar ? 'لا يوجد طلاب مطابقون.' : 'No students match these filters.'}</p>
            )}
          </fieldset>
        ) : currentStatus?.kind === 'error' || (!canLoadStatus && ledger.error) ? (
          <div className="flex flex-wrap items-center gap-2">
            <p role="alert">
              {ar ? 'تعذر تحميل حالة بطاقات الطلاب.' : 'Could not load student card status.'}
            </p>
            <button
              type="button"
              className="secondary"
              onClick={() => {
                if (canLoadStatus) setStatusTry((attempt) => attempt + 1)
                else void ledger.refresh()
              }}
            >
              {ar ? 'إعادة المحاولة' : 'Retry'}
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
      <fieldset disabled={busy} className="min-w-0">
        <QrCardPrintOptions value={print} onChange={setPrint} ar={ar} />
      </fieldset>
      {ready && (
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
          className="primary"
          disabled={busy || !ready || !selected.length}
          onClick={() => void download()}
        >
          {ar ? 'تنزيل PDF' : 'Download PDF'}
        </button>
        {busy && <p role="status">{ar ? 'جارٍ إعداد PDF…' : 'Preparing PDF…'}</p>}
      </div>
    </section>
  )
}
