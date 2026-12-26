import { Button } from '@base-ui/react/button'
import { usePeers } from './peers/usePeers'
import { TableHeader, TableToolbar } from './DataTable'
import { useDataTable } from './useDataTable'
import { attendanceStudentName, studentDisplayName } from './studentSearch'
import { createStudentSearch } from './rankedStudentSearch'
import { useStudentSearchLearning } from './useStudentSearchLearning'
import { RefreshCw, UserRoundPlus, X } from 'lucide-react'
import { useLanguage } from './useLanguage'
import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { attendanceExitDuration, AttendanceRows } from './AttendanceRows'
import type { Attendance, projectEvents, Payload, Status } from '../shared/ledger'
import { setQuery, useQueryState } from './queryState'
import { dawnCourseName } from './Courses'
import dawnLantern from './assets/dawn-lantern.png'
import type { Enrollment, NeonRosterStudent } from '../shared/neon'
import { createAttendanceSearch, countAttendance, studentGroup } from './workspaceStudentSearch'
import { Empty } from './WorkspaceEmpty'
import type { AttendanceMarks, EnrollmentStatus } from './useWorkspaceAttendance'
import { absenceHints } from './absenceHints'
export function AttendanceView({
  searchScope,
  searchReady,
  pendingMarks,
  onMark,
  confirmDate,
  students,
  projected,
  presentCountsByStudentId,
  date,
  save,
  enrollments,
  courseName,
  disabled,
  saveError,
  canCorrect,
  onOpenStudent,
  onAddStudent,
  enrollmentSearch,
}: {
  searchScope: string
  searchReady: boolean
  pendingMarks: AttendanceMarks
  onMark: (studentId: string, status: Status | null) => Promise<boolean>
  confirmDate: (action: () => void) => void
  canCorrect: boolean
  onOpenStudent: (studentId: string, element: HTMLElement) => void
  onAddStudent?: () => void
  disabled: boolean
  saveError: string
  courseName?: string
  enrollments: Enrollment[]
  students: NeonRosterStudent[]
  projected: Pick<ReturnType<typeof projectEvents>, 'attendance'> & {
    effectiveAttendance: { value: Attendance }[]
    isConfirmedEvent: (id: string) => boolean
  }
  presentCountsByStudentId?: Record<string, number>
  date: string
  save: (payloads: Payload[]) => Promise<boolean>
  enrollmentSearch?: {
    students: NeonRosterStudent[]
    status: (studentId: string) => EnrollmentStatus | undefined
    save: (studentId: string) => Promise<boolean>
  }
}) {
  const { t, language } = useLanguage()
  const peers = usePeers()
  const query = useQueryState()
  const [recordFilter, setRecordFilter] = useState(query.attendanceRecords)
  const showWithoutRecords = query.attendanceRecords === 'without'
  const [retainedRows, setRetainedRows] = useState<
    Partial<Record<string, { filterStatus: Status | null; exiting: boolean; daysPresent: number }>>
  >({})
  const rowHolds = useRef(new Map<string, { timer: number | undefined }>())
  if (recordFilter !== query.attendanceRecords) {
    setRecordFilter(query.attendanceRecords)
    setRetainedRows({})
  }
  const [correction, setCorrection] = useState<{ id: string; name: string } | null>(null)
  const [reason, setReason] = useState('')
  const correctionDialog = useRef<HTMLDialogElement>(null)
  const searchInput = useRef<HTMLInputElement>(null)
  const searchStart = useRef<HTMLDivElement>(null)
  const unenrolledHeading = useId()
  const previousSearch = useRef(query.q)
  useLayoutEffect(() => {
    if (previousSearch.current === query.q) return
    previousSearch.current = query.q
    // The pinned controls stay visible even when the start of the list is offscreen.
    searchStart.current?.scrollIntoView({ block: 'start', behavior: 'instant' })
  }, [query.q])
  function revealAttendanceResults(input: HTMLInputElement) {
    const row = input.closest('.attendance-session-controls')
    const top = row?.getBoundingClientRect().top ?? 0
    if (top > 16) window.scrollBy({ top: top - 8, behavior: 'instant' })
  }
  const clearSearch = language === 'ar' ? 'مسح البحث' : 'Clear search'
  const hints = useMemo(
    () => absenceHints(projected.effectiveAttendance, date),
    [projected.effectiveAttendance, date],
  )
  const current = useMemo(
    () =>
      new Map(
        projected.attendance
          .filter(({ value }) => value.date === date)
          .map((record) => [record.value.studentId, record]),
      ),
    [projected.attendance, date],
  )
  const effective = useMemo(
    () =>
      new Map(
        projected.effectiveAttendance
          .filter(({ value }) => value.date === date)
          .map(({ value }) => [value.studentId, value.status]),
      ),
    [projected.effectiveAttendance, date],
  )
  function correctable(id: string) {
    const record = current.get(id)
    return !!record && !pendingMarks[id] && projected.isConfirmedEvent(record.event.id)
  }
  function recordedStatus(id: string) {
    const pending = pendingMarks[id]
    return pending ? pending.status : (current.get(id)?.value.status ?? null)
  }
  const teacherNames = useMemo(
    () => new Map(enrollments.map((entry) => [entry.studentId, entry.teacherName ?? ''])),
    [enrollments],
  )
  const candidates = useMemo(() => {
    const collator = new Intl.Collator(language)
    return [...students].sort((a, b) =>
      collator.compare(studentDisplayName(a), studentDisplayName(b)),
    )
  }, [students, language])
  const walkInIds = useMemo(
    () => new Set(enrollments.filter((entry) => entry.provisional).map((entry) => entry.studentId)),
    [enrollments],
  )
  const savedEnrollmentIds = useMemo(
    () =>
      new Set(
        enrollments
          .filter((entry) => entry.active && !entry.provisional)
          .map((entry) => entry.studentId),
      ),
    [enrollments],
  )
  const optimisticMarks = Object.values(pendingMarks)
  const hasMarks =
    optimisticMarks.length > 0 &&
    (optimisticMarks.some((mark) => mark?.status != null) ||
      [...current.keys()].some((id) => recordedStatus(id) !== null))
  function effectiveStatus(id: string) {
    if (!optimisticMarks.length) return effective.get(id) ?? null
    return recordedStatus(id) ?? (hasMarks && savedEnrollmentIds.has(id) ? 'absent' : null)
  }
  const projectedCounts = useMemo(
    () => (presentCountsByStudentId ? undefined : countAttendance(projected.attendance)),
    [presentCountsByStudentId, projected.attendance],
  )
  const daysPresent = useCallback(
    (id: string) =>
      retainedRows[id]?.daysPresent ??
      presentCountsByStudentId?.[id] ??
      projectedCounts?.get(id)?.present ??
      0,
    [retainedRows, presentCountsByStudentId, projectedCounts],
  )
  const regulars = useMemo(
    () =>
      candidates
        .filter((student) => !walkInIds.has(student.studentId))
        .sort((a, b) => daysPresent(b.studentId) - daysPresent(a.studentId)),
    [candidates, walkInIds, daysPresent],
  )
  const searching = Boolean(query.q.trim())
  const columnCandidates = searching ? candidates : regulars
  const teacherName = (student: NeonRosterStudent) => teacherNames.get(student.studentId) ?? ''
  const showGroupName = columnCandidates.some(studentGroup)
  const showTeacher = columnCandidates.some(teacherName)
  const rank = useMemo(
    () => createAttendanceSearch(students, language, projected.effectiveAttendance, date),
    [students, language, projected.effectiveAttendance, date],
  )
  const unenrolled = enrollmentSearch?.students
  const canSearch = candidates.length > 0 || !!unenrolled?.length
  const noMatchingStudents = language === 'ar' ? 'لا يوجد طلاب مطابقون.' : 'No matching students.'
  const rankUnenrolled = useMemo(() => {
    if (!unenrolled) return undefined
    const collator = new Intl.Collator(language)
    const ordered = unenrolled.toSorted((a, b) =>
      collator.compare(attendanceStudentName(a), attendanceStudentName(b)),
    )
    return createStudentSearch(ordered, { displayName: attendanceStudentName })
  }, [unenrolled, language])
  const learning = useStudentSearchLearning(searchScope, searchReady ? query.q : '')
  const { preference } = learning
  const matches = useMemo(
    () => (searching ? rank(query.q, preference) : regulars),
    [searching, rank, query.q, preference, regulars],
  )
  const unenrolledMatches =
    searchReady && searching ? (rankUnenrolled?.(query.q, { preference }) ?? []) : []
  const attendanceTable = useDataTable('attendance', matches, [
    { id: 'student', label: t('Student'), value: attendanceStudentName },
    ...(showGroupName
      ? [
          {
            id: 'groupName',
            label: 'Group',
            value: studentGroup,
          },
        ]
      : []),
    ...(showTeacher
      ? [{ id: 'teacher', label: language === 'ar' ? 'المعلم' : 'Teacher', value: teacherName }]
      : []),
    {
      id: 'attendance',
      choices: [t('Not marked'), t('present'), t('absent'), t('excused')],
      label: language === 'ar' ? 'الحضور' : 'Attendance',
      value: (student) => {
        const held = retainedRows[student.studentId]
        const status = held ? held.filterStatus : effectiveStatus(student.studentId)
        return status === 'present' || status === 'absent' || status === 'excused'
          ? t(status)
          : t('Not marked')
      },
    },
  ])
  function releaseRetainedRow(id: string) {
    const timer = rowHolds.current.get(id)?.timer
    if (timer !== undefined) window.clearTimeout(timer)
    rowHolds.current.delete(id)
    setRetainedRows((previous) => {
      if (!previous[id]) return previous
      const next = { ...previous }
      delete next[id]
      return next
    })
  }
  async function markRow(
    id: string,
    status: 'present' | null,
    saveMark = () => onMark(id, status),
  ) {
    if (!showWithoutRecords) {
      await saveMark()
      return
    }
    releaseRetainedRow(id)
    if (!status) {
      await saveMark()
      return
    }
    const hold: { timer: number | undefined } = { timer: undefined }
    const retained = { filterStatus: effectiveStatus(id), daysPresent: daysPresent(id) }
    rowHolds.current.set(id, hold)
    setRetainedRows((previous) => ({
      ...previous,
      [id]: { ...retained, exiting: false },
    }))
    const saved = await saveMark()
    if (rowHolds.current.get(id) !== hold) return
    if (!saved) {
      releaseRetainedRow(id)
      return
    }
    hold.timer = window.setTimeout(() => {
      setRetainedRows((previous) => ({
        ...previous,
        [id]: { ...retained, exiting: true },
      }))
      hold.timer = window.setTimeout(() => releaseRetainedRow(id), attendanceExitDuration)
    }, 650)
  }
  useEffect(() => {
    const holds = rowHolds.current
    return () => {
      for (const { timer } of holds.values()) window.clearTimeout(timer)
      holds.clear()
    }
  }, [query.attendanceRecords])
  const exitingRows = new Set(Object.keys(retainedRows).filter((id) => retainedRows[id]?.exiting))
  const orderedRows =
    searching && walkInIds.size
      ? [
          ...attendanceTable.rows.filter((student) => !walkInIds.has(student.studentId)),
          ...attendanceTable.rows.filter((student) => walkInIds.has(student.studentId)),
        ]
      : attendanceTable.rows
  const visible =
    query.attendanceRecords === 'all'
      ? orderedRows
      : orderedRows.filter(({ studentId }) => {
          const hasRecord = recordedStatus(studentId) !== null
          return showWithoutRecords ? !hasRecord || !!retainedRows[studentId] : hasRecord
        })
  useLayoutEffect(() => {
    if (searchReady && searching)
      learning.observe([...visible, ...unenrolledMatches].map((student) => student.studentId))
  })
  const peerMarks = new Map<string, Set<string>>()
  if (peers?.updates.length) {
    const membership = new Set(enrollments.map((item) => item.id))
    for (const { change } of peers.updates) {
      if (
        change.kind !== 'attendance' ||
        change.date !== date ||
        !membership.has(change.enrollmentId)
      )
        continue
      const values = peerMarks.get(change.studentId) ?? new Set<string>()
      values.add(change.status ? t(change.status) : language === 'ar' ? 'مسح' : 'Clear')
      peerMarks.set(change.studentId, values)
    }
  }
  const scans = peers?.totals.find((item) => item.date === date && item.courseId === query.course)
  const attendanceRows = visible.map((student) => ({
    id: student.studentId,
    name: attendanceStudentName(student),
    checkDates: hints.get(student.studentId),
    groupName: studentGroup(student),
    teacherName: teacherName(student),
    peerLabel: peerMarks.has(student.studentId)
      ? [
          language === 'ar' ? 'معلّق على جهاز آخر' : 'Pending on peer',
          ...peerMarks.get(student.studentId)!,
        ].join(' · ')
      : undefined,
    status: retainedRows[student.studentId] ? 'present' : recordedStatus(student.studentId),
    correctable: correctable(student.studentId),
  }))
  return (
    <section className="panel attendance-session">
      {scans && (
        <p className="muted mb-2" role="status">
          {language === 'ar'
            ? `مسح محلي · ${scans.unique.toLocaleString('ar-SY')} فريدة · ${scans.repeats.toLocaleString('ar-SY')} مكرّرة`
            : `Local scans · ${scans.unique} unique · ${scans.repeats} repeats`}
        </p>
      )}
      <dialog
        ref={correctionDialog}
        className="grade-dialog attendance-correction-dialog rounded-xl"
        aria-labelledby="correct-attendance-title"
        onClose={() => {
          setCorrection(null)
          setReason('')
        }}
      >
        {correction && (
          <form
            className="grid gap-3"
            onSubmit={async (event) => {
              event.preventDefault()
              if (
                canCorrect &&
                projected.isConfirmedEvent(correction.id) &&
                !disabled &&
                (await save([{ kind: 'reversal', targetId: correction.id, reason: reason.trim() }]))
              )
                correctionDialog.current?.close()
            }}
          >
            <h2 id="correct-attendance-title" className="title">
              {language === 'ar' ? 'تصحيح العلامة' : 'Correct this mark'} ·{' '}
              <bdi>{correction.name}</bdi>
            </h2>
            <p className="muted">
              <bdi>{courseName}</bdi> · <time dateTime={date}>{date}</time>
            </p>
            <label>
              {t('Reason')}
              <input
                placeholder={language === 'ar' ? 'لماذا تصحح العلامة؟' : 'Why correct this mark?'}
                required
                maxLength={1000}
                value={reason}
                onChange={(event) => setReason(event.target.value)}
              />
            </label>
            {saveError && <p role="alert">{saveError}</p>}
            <div className="flex flex-wrap gap-2">
              <button className="primary" disabled={disabled || !canCorrect || !reason.trim()}>
                {t('Append correction')}
              </button>
              <button
                className="secondary"
                type="button"
                onClick={() => correctionDialog.current?.close()}
              >
                {t('Cancel')}
              </button>
            </div>
          </form>
        )}
      </dialog>
      <TableToolbar
        model={columnCandidates.length ? attendanceTable : undefined}
        actions={
          onAddStudent && (
            <button
              type="button"
              className="icon-button"
              aria-label={t('Add student')}
              title={t('Add student')}
              onClick={onAddStudent}
            >
              <UserRoundPlus size={22} aria-hidden="true" />
            </button>
          )
        }
        recording={{
          value: query.attendanceRecords,
          onChange: (value) =>
            setQuery({ attendanceRecords: value === 'all' ? '' : value, unmarked: '' }),
        }}
      >
        <h1 className="title">
          {courseName === dawnCourseName && (
            <img className="attendance-dawn-lantern" src={dawnLantern} alt="" aria-hidden="true" />
          )}
          {courseName ? <bdi>{courseName}</bdi> : t('Who is here today?')}
        </h1>
      </TableToolbar>
      <div ref={searchStart} />
      <div className="attendance-session-controls mb-6 mt-2">
        {canSearch && (
          <div className="attendance-search">
            <label>
              <span className="sr-only">{t('Find a student')}</span>
              <input
                ref={searchInput}
                type="search"
                value={query.q}
                placeholder={t('Find a student')}
                onChange={(event) => setQuery({ q: event.target.value })}
                onFocus={(event) => revealAttendanceResults(event.currentTarget)}
                onClick={(event) => revealAttendanceResults(event.currentTarget)}
                dir={query.q ? 'auto' : undefined}
                enterKeyHint="search"
              />
            </label>
            {query.q && (
              <button
                type="button"
                className="icon-button"
                aria-label={clearSearch}
                title={clearSearch}
                onClick={() => {
                  setQuery({ q: '' })
                  searchInput.current?.focus()
                }}
              >
                <X size={20} aria-hidden="true" />
              </button>
            )}
          </div>
        )}
        <input
          type="date"
          aria-label={t('Session date')}
          required
          value={date}
          onChange={(event) => {
            if (event.target.value) setQuery({ date: event.target.value })
          }}
        />
      </div>
      {!columnCandidates.length && !unenrolledMatches.length && (
        <Empty
          text={
            searching && canSearch
              ? noMatchingStudents
              : language === 'ar'
                ? 'لا يوجد طلاب مسجلون.'
                : 'No enrolled students.'
          }
        />
      )}
      {columnCandidates.length > 0 && (visible.length > 0 || !unenrolledMatches.length) && (
        <div className="attendance-results">
          {query.q && !visible.length && <p role="status">{noMatchingStudents}</p>}
          <AttendanceRows
            rows={attendanceRows}
            exitingRows={exitingRows}
            header={<TableHeader model={attendanceTable} />}
            showGroupName={showGroupName}
            showTeacher={showTeacher}
            canCorrect={canCorrect}
            disabled={disabled}
            onOpenStudent={(id, element) => {
              learning.select(id)
              onOpenStudent(id, element)
            }}
            onMark={(id, status) =>
              confirmDate(() => {
                if (status) learning.select(id)
                void markRow(id, status)
              })
            }
            onCorrect={(id) => {
              if (!correctable(id)) return
              const record = current.get(id)
              const student = visible.find((item) => item.studentId === id)
              if (record && student) learning.select(id)
              if (record && student) {
                setCorrection({ id: record.event.id, name: attendanceStudentName(student) })
                correctionDialog.current?.showModal()
              }
            }}
          />
        </div>
      )}
      {enrollmentSearch && unenrolledMatches.length > 0 && (
        <section aria-labelledby={unenrolledHeading} className="mt-4">
          <h2 id={unenrolledHeading} className="text-base font-semibold">
            {t('Not enrolled')}
          </h2>
          <ul className="m-0 list-none p-0" role="list">
            {unenrolledMatches.map((student) => {
              const { studentId, groupName } = student
              const name = attendanceStudentName(student)
              const status = enrollmentSearch.status(studentId)
              const pending = status === 'pending'
              const action = t('Enroll and mark Present')
              const label = `${action}: ${name}`
              return (
                <li key={studentId} className="border-b border-current/10 py-1">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
                      <bdi className="min-w-0 [overflow-wrap:anywhere]">{name}</bdi>
                      {groupName && (
                        <bdi className="attendance-group-pill" title={groupName}>
                          {groupName}
                        </bdi>
                      )}
                    </div>
                    <Button
                      type="button"
                      className="icon-button shrink-0"
                      aria-label={label}
                      title={action}
                      disabled={disabled || pending}
                      aria-busy={pending}
                      onMouseDown={(event) => {
                        if (document.activeElement === searchInput.current) event.preventDefault()
                      }}
                      onClick={() => {
                        searchInput.current?.focus({ preventScroll: true })
                        confirmDate(() => {
                          learning.select(studentId)
                          void markRow(studentId, 'present', () => enrollmentSearch.save(studentId))
                        })
                      }}
                    >
                      {pending ? (
                        <RefreshCw
                          size={21}
                          className="motion-safe:animate-spin"
                          aria-hidden="true"
                        />
                      ) : (
                        <UserRoundPlus size={22} aria-hidden="true" />
                      )}
                    </Button>
                  </div>
                  {pending && (
                    <p role="status" className="sr-only">
                      {t('Enrolling and marking Present…')}
                    </p>
                  )}
                  {status === 'failed' && (
                    <p role="alert" className="pb-2 text-sm text-red-700 dark:text-red-300">
                      {t('Could not enroll and mark Present. Try again.')}
                    </p>
                  )}
                </li>
              )
            })}
          </ul>
        </section>
      )}
    </section>
  )
}
