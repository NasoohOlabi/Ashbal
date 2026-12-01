import { useCallback, useEffect, useRef, useState } from 'react'
import type { NeonRosterStudent } from '../shared/neon'
import { accountFetch } from './accountRequest'
import { readRosterGroupCatalog, type RosterGroup } from './rosterGroupCatalog'
import { studentDisplayName } from './studentSearch'
import { subscribeWorkspaceChanges } from './syncStream'

export function GroupedRoster({
  courseId,
  userId,
  administrator,
  disabled,
  refresh,
  rows,
  renderTable,
  ar,
}: {
  courseId: string
  userId: string
  administrator: boolean
  disabled: boolean
  refresh: () => Promise<boolean>
  rows: NeonRosterStudent[]
  renderTable: (
    rows: NeonRosterStudent[],
    move?: (student: NeonRosterStudent) => void,
    moveDisabled?: boolean,
  ) => React.ReactNode
  ar: boolean
}) {
  const [groups, setGroups] = useState<RosterGroup[]>([])
  const [otherCourseStudentIds, setOtherCourseStudentIds] = useState<string[]>([])
  const [error, setError] = useState(false)
  const [moveError, setMoveError] = useState(false)
  const [refreshError, setRefreshError] = useState(false)
  const [busy, setBusy] = useState(false)
  const [loading, setLoading] = useState(true)
  const [student, setStudent] = useState<NeonRosterStudent | null>(null)
  const dialog = useRef<HTMLDialogElement>(null)
  const load = useCallback(async () => {
    const data = await readRosterGroupCatalog(userId, courseId)
    setGroups(data.groups.filter((group) => group.courseId === courseId))
    setOtherCourseStudentIds(data.otherCourseStudentIds)
    setError(false)
  }, [courseId, userId])
  useEffect(() => {
    let active = true
    void Promise.resolve()
      .then(load)
      .catch(() => {
        if (active) setError(true)
      })
      .finally(() => {
        if (active) setLoading(false)
      })
    return () => {
      active = false
    }
  }, [load])
  useEffect(
    () =>
      subscribeWorkspaceChanges(
        userId,
        () => {
          void load().catch(() => setError(true))
        },
        { skipLedger: true },
      ),
    [userId, load],
  )
  useEffect(() => {
    if (student && dialog.current && !dialog.current.open) dialog.current.showModal()
  }, [student])
  function closeMove() {
    dialog.current?.close()
    setStudent(null)
    setMoveError(false)
  }
  async function move(groupId: string | null) {
    if (!student) return
    setBusy(true)
    setMoveError(false)
    try {
      const response = await accountFetch('/api/groups/transfer', userId, {
        studentId: student.studentId,
        groupId,
        courseId,
      })
      if (!response.ok) throw new Error('Transfer failed')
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
      rows: rows.filter(
        (row) => !assigned.has(row.studentId) && !otherCourseStudentIds.includes(row.studentId),
      ),
    },
    {
      id: 'other',
      name: ar ? 'مجموعة في دورة أخرى' : 'Grouped in another course',
      rows: rows.filter((row) => otherCourseStudentIds.includes(row.studentId)),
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
          <button
            type="button"
            className="secondary"
            onClick={() => {
              setError(false)
              void load().catch(() => setError(true))
            }}
          >
            {ar ? 'تحديث' : 'Refresh'}
          </button>
        </p>
      )}
      {loading ? (
        <p role="status">{ar ? 'جارٍ تحميل المجموعات…' : 'Loading groups…'}</p>
      ) : !error ? (
        sections
          .filter((section) => section.rows.length)
          .map((section) => (
            <details
              key={section.id || 'unassigned'}
              name="roster-groups"
              className="rounded-lg border border-[var(--dark-border,#cde1df)] px-3"
            >
              <summary className="min-h-11 cursor-pointer py-2.5 font-medium">
                <bdi>{section.name}</bdi> ({section.rows.length})
              </summary>
              {renderTable(
                section.rows,
                administrator && section.id !== 'other' && groups.length > 0
                  ? setStudent
                  : undefined,
                disabled || busy,
              )}
            </details>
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
              .filter(
                (section) =>
                  section.id !== 'other' &&
                  !section.rows.some((row) => row.studentId === student.studentId),
              )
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
