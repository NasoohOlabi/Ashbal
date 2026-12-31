import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { Enrollment, NeonRosterStudent } from '../shared/neon'
import { saveEnrollmentGroups } from './rosterGroupCatalog'
import { useCourseGroups, groupEditOptions } from './useCourseGroups'
import { useWorkspaceEdits } from './useWorkspaceEdits'
import { studentDisplayName } from './studentSearch'

function RosterGroup({
  name,
  count,
  search,
  renderTable,
}: {
  name: string
  count: number
  search: string
  renderTable: () => React.ReactNode
}) {
  const details = useRef<HTMLDetailsElement>(null)
  const [open, setOpen] = useState(false)
  // Reveal the first match once per query, then let the native accordion handle switches.
  useEffect(() => {
    if (search && details.current) details.current.open = true
  }, [search])
  // Closing a long group above this one can move the focused summary off screen.
  useLayoutEffect(() => {
    const summary = details.current?.firstElementChild
    if (open && summary && summary === document.activeElement) {
      summary.scrollIntoView({ block: 'nearest' })
    }
  }, [open])
  return (
    <details
      ref={details}
      name="roster-groups"
      className="rounded-lg border border-[var(--dark-border,#cde1df)] px-3"
      onToggle={(event) => {
        if (event.target === event.currentTarget) setOpen(event.currentTarget.open)
      }}
    >
      <summary className="min-h-11 cursor-pointer py-2.5 font-medium">
        <bdi>{name}</bdi> ({count})
      </summary>
      {open && renderTable()}
    </details>
  )
}

export function GroupedRoster({
  courseId,
  userId,
  administrator,
  disabled,
  refresh,
  rows,
  search,
  enrollments,
  renderTable,
  ar,
}: {
  courseId: string
  userId: string
  administrator: boolean
  disabled: boolean
  refresh: () => Promise<boolean>
  rows: NeonRosterStudent[]
  search: string
  enrollments: ReadonlyMap<string, Enrollment>
  renderTable: (
    rows: NeonRosterStudent[],
    move?: (student: NeonRosterStudent) => void,
    moveDisabled?: boolean,
  ) => React.ReactNode
  ar: boolean
}) {
  const {
    groups: liveGroups = [],
    error,
    loading,
    refresh: load,
  } = useCourseGroups(userId, courseId)
  const { delivery } = useWorkspaceEdits()
  const [moveError, setMoveError] = useState(false)
  const [refreshError, setRefreshError] = useState(false)
  const [busy, setBusy] = useState(false)
  // Keep the source row mounted while the modal owns focus. A fast
  // rejection can then return focus to the original Move button.
  const [selection, setSelection] = useState<{
    student: NeonRosterStudent
    groups: typeof liveGroups
  } | null>(null)
  const student = selection?.student
  const groups = selection?.groups ?? liveGroups
  const dialog = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    if (student && dialog.current && !dialog.current.open) dialog.current.showModal()
  }, [student])
  function closeMove() {
    dialog.current?.close()
    setSelection(null)
    setMoveError(false)
  }
  async function move(groupId: string | null) {
    if (!student) return
    setBusy(true)
    setMoveError(false)
    try {
      const row = enrollments.get(student.studentId)
      if (!row) throw new Error('Enrollment unavailable')
      if (delivery) {
        await delivery.save(
          {
            path: '/api/groups/enrollments',
            body: { courseId, studentIds: [student.studentId], groupId },
          },
          groupEditOptions(
            [row],
            groups.find((group) => group.id === groupId),
          ),
        )
        closeMove()
        return
      }
      await saveEnrollmentGroups(userId, courseId, [student.studentId], groupId)
      closeMove()
      try {
        await load()
        if (!(await refresh())) throw new Error('Refresh failed')
        setRefreshError(false)
      } catch {
        setRefreshError(true)
      }
    } catch {
      setMoveError(true)
    } finally {
      setBusy(false)
    }
  }
  const assigned = new Set(groups.flatMap((group) => group.studentIds))
  const sections = [
    ...groups.map((group) => ({
      id: group.id,
      name: group.name,
      rows: rows.filter((row) => group.studentIds.includes(row.studentId)),
    })),
    {
      id: '',
      name: ar ? 'غير معين' : 'Unassigned',
      rows: rows.filter((row) => !assigned.has(row.studentId)),
    },
  ]
  return (
    <>
      {refreshError && (
        <p role="alert">
          {ar
            ? 'تم نقل الطالب، لكن تعذر تحديث القائمة.'
            : 'Move saved, but the data could not be refreshed.'}{' '}
          <button
            type="button"
            className="secondary"
            onClick={() => {
              void Promise.all([load(), refresh()])
                .then(([, ok]) => setRefreshError(!ok))
                .catch(() => setRefreshError(true))
            }}
          >
            {ar ? 'تحديث' : 'Refresh'}
          </button>
        </p>
      )}
      {error && (
        <p role="alert">
          {ar ? 'تعذر تحميل المجموعات. حاول مجدداً.' : 'Could not load groups. Please try again.'}{' '}
          <button type="button" className="secondary" onClick={() => void load()}>
            {ar ? 'تحديث' : 'Refresh'}
          </button>
        </p>
      )}
      {loading ? (
        <p role="status">{ar ? 'جارٍ تحميل المجموعات…' : 'Loading groups…'}</p>
      ) : !error ? (
        sections
          .filter((section) => section.rows.length)
          .map((section, index) => (
            <RosterGroup
              key={section.id || 'unassigned'}
              name={section.name}
              count={section.rows.length}
              search={index === 0 ? search : ''}
              renderTable={() =>
                renderTable(
                  section.rows,
                  administrator && groups.length > 0
                    ? (student) => setSelection({ student, groups })
                    : undefined,
                  disabled || busy,
                )
              }
            />
          ))
      ) : null}
      {student && (
        <dialog
          ref={dialog}
          className="grade-dialog course-group-move-dialog rounded-xl border border-[var(--dark-border,#cde1df)]"
          aria-labelledby="roster-move-title"
          dir={ar ? 'rtl' : 'ltr'}
          onCancel={(event) => {
            event.preventDefault()
            if (!busy) closeMove()
          }}
        >
          <h2 id="roster-move-title">
            {ar ? 'نقل' : 'Move'} <bdi>{studentDisplayName(student)}</bdi>{' '}
            {ar ? 'إلى مجموعة' : 'to group'}
          </h2>
          {moveError && (
            <p role="alert">
              {ar ? 'تعذر نقل الطالب. حاول مجدداً.' : 'Could not move student. Please try again.'}
            </p>
          )}
          <div className="course-group-destinations">
            {sections
              .filter((section) => !section.rows.some((row) => row.studentId === student.studentId))
              .map((section) => (
                <button
                  key={section.id || 'unassigned'}
                  type="button"
                  className="secondary"
                  disabled={busy}
                  onClick={() => void move(section.id || null)}
                >
                  <bdi>{section.name}</bdi>
                </button>
              ))}
          </div>
          <button type="button" className="secondary" disabled={busy} onClick={closeMove}>
            {ar ? 'إلغاء' : 'Cancel'}
          </button>
        </dialog>
      )}
    </>
  )
}
