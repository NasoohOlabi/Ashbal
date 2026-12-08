import { DirectionProvider } from '@base-ui/react/direction-provider'
import { Toggle } from '@base-ui/react/toggle'
import { ToggleGroup } from '@base-ui/react/toggle-group'
import { Check, X, Pencil } from 'lucide-react'
import { useLayoutEffect, useRef, type ReactNode } from 'react'
import type { Status } from '../shared/ledger'
import { useLanguage } from './useLanguage'

export const attendanceExitDuration = 260

function AttendanceRow({
  id,
  exiting,
  children,
}: {
  id: string
  exiting: boolean
  children: ReactNode
}) {
  const element = useRef<HTMLTableRowElement>(null)
  useLayoutEffect(() => {
    const row = element.current
    if (!exiting || !row) return
    const focused = document.activeElement
    if (row.contains(focused)) {
      const neighbor = [row.nextElementSibling, row.previousElementSibling].find(
        (sibling) => sibling && !sibling.hasAttribute('data-attendance-exiting'),
      )
      const nextFocus =
        neighbor?.querySelector<HTMLButtonElement>('.attendance-segment[tabindex="0"]') ??
        row.closest('section')?.querySelector<HTMLButtonElement>('.attendance-record-filter')
      nextFocus?.focus({ preventScroll: true })
    }
    row.inert = true
    let slide: Animation | undefined
    if (matchMedia('(max-width: 64rem) and (prefers-reduced-motion: no-preference)').matches) {
      // Compact records have intrinsic row heights. Measure the row so long names
      // and translated labels keep their normal sizing until the exit starts.
      slide = row.animate(
        [
          { maxHeight: `${row.getBoundingClientRect().height}px`, overflow: 'clip' },
          { maxHeight: '0px', overflow: 'clip', paddingBlock: 0, borderWidth: 0 },
        ],
        { duration: attendanceExitDuration, easing: 'ease', fill: 'forwards' },
      )
    }
    return () => {
      slide?.cancel()
      row.inert = false
    }
  }, [exiting])
  return (
    <tr ref={element} data-student-id={id} data-attendance-exiting={exiting ? 'true' : undefined}>
      {children}
    </tr>
  )
}

export function AttendanceRows({
  rows,
  header,
  showGroupName,
  showTeacher,
  canCorrect,
  disabled,
  onOpenStudent,
  onMark,
  onCorrect,
  exitingRows,
}: {
  rows: {
    id: string
    name: string
    groupName: string
    teacherName: string
    saved: Status | null
    draft: Status | null
  }[]
  header?: ReactNode
  showGroupName: boolean
  showTeacher: boolean
  canCorrect: boolean
  disabled?: boolean
  onOpenStudent: (id: string, element: HTMLElement) => void
  onMark: (id: string, value: string[]) => void
  onCorrect: (id: string) => void
  exitingRows?: ReadonlySet<string>
}) {
  const { t, language } = useLanguage()
  const teacherLabel = language === 'ar' ? 'المعلم' : 'Teacher'
  return (
    <DirectionProvider direction={language === 'ar' ? 'rtl' : 'ltr'}>
      <div
        className="role-table-scroll"
        role="region"
        aria-label={language === 'ar' ? 'قائمة الحضور' : 'Attendance list'}
        tabIndex={0}
      >
        <table className="mobile-record-table role-table roster-table attendance-table">
          <colgroup>
            <col />
            {showGroupName && <col className="roster-group-column" />}
            {showTeacher && <col />}
            <col
              className={
                canCorrect ? 'roster-attendance-correction-column' : 'roster-attendance-column'
              }
            />
          </colgroup>
          {header}
          <tbody>
            {rows.map((row) => (
              <AttendanceRow key={row.id} id={row.id} exiting={exitingRows?.has(row.id) ?? false}>
                <td className="record-title" data-label={t('Student')}>
                  <div className="attendance-cell">
                    <div>
                      <div className="attendance-identity">
                        <button
                          type="button"
                          className="student-name-link"
                          dir="auto"
                          onClick={(event) => onOpenStudent(row.id, event.currentTarget)}
                        >
                          {row.name}
                        </button>
                        {(row.draft ?? row.saved) === 'excused' && (
                          <span className="attendance-excused-cue">{t('excused')}</span>
                        )}
                        {row.groupName && (
                          <bdi className="attendance-group-pill attendance-group-mobile">
                            {row.groupName}
                          </bdi>
                        )}
                        {showTeacher && row.teacherName && (
                          <span className="attendance-teacher-mobile">
                            <span className="sr-only">{teacherLabel}: </span>
                            <bdi>{row.teacherName}</bdi>
                          </span>
                        )}
                      </div>
                    </div>
                  </div>
                </td>
                {showGroupName && (
                  <td className="attendance-group-desktop" data-label="Group">
                    <div className="attendance-cell">
                      <div>
                        {row.groupName && (
                          <bdi className="attendance-group-pill" title={row.groupName}>
                            {row.groupName}
                          </bdi>
                        )}
                      </div>
                    </div>
                  </td>
                )}
                {showTeacher && (
                  <td className="attendance-teacher-desktop" data-label={teacherLabel}>
                    <div className="attendance-cell">
                      <div>
                        <bdi>{row.teacherName || '—'}</bdi>
                      </div>
                    </div>
                  </td>
                )}
                <td
                  className="attendance-actions"
                  data-label={language === 'ar' ? 'الحضور' : 'Attendance'}
                >
                  <div className="attendance-cell">
                    <div>
                      <div
                        className={`attendance-row-controls${canCorrect ? ' attendance-row-controls-correctable' : ''}`}
                      >
                        <ToggleGroup
                          className="attendance-segments"
                          aria-label={`${t('Attendance for')} ${row.name}`}
                          value={[row.draft ?? row.saved ?? ''].filter(Boolean)}
                          disabled={disabled}
                          onValueChange={(value) => onMark(row.id, value)}
                        >
                          {(['present', 'absent'] as const).map((status) => {
                            const Icon = status === 'present' ? Check : X
                            return (
                              <Toggle
                                key={status}
                                value={status}
                                className={`attendance-segment attendance-segment-${status}`}
                                aria-label={t(status)}
                                title={t(status)}
                              >
                                <Icon size={18} aria-hidden="true" />
                              </Toggle>
                            )
                          })}
                        </ToggleGroup>
                        {canCorrect && row.saved && (
                          <button
                            type="button"
                            className="attendance-correct-button"
                            aria-label={`${language === 'ar' ? 'تصحيح العلامة' : 'Correct this mark'}: ${row.name}`}
                            title={language === 'ar' ? 'تصحيح العلامة' : 'Correct this mark'}
                            aria-haspopup="dialog"
                            disabled={disabled}
                            onClick={() => onCorrect(row.id)}
                          >
                            <Pencil size={16} aria-hidden="true" />
                          </button>
                        )}
                      </div>
                    </div>
                  </div>
                </td>
              </AttendanceRow>
            ))}
          </tbody>
        </table>
      </div>
    </DirectionProvider>
  )
}
