import { Dialog } from '@base-ui/react/dialog'
import { ArrowLeft, BookOpen, Search, Star, StickyNote, UserRound, X } from 'lucide-react'
import type { ReactNode } from 'react'
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { Payload } from '../shared/ledger'
import type { NeonRosterStudent } from '../shared/neon'
import { HomeEntryForm } from './HomeEntryForm'
import { createStudentSearch } from './rankedStudentSearch'
import { studentDisplayName } from './studentSearch'
import { useLanguage } from './useLanguage'
import './teacherHomeActions.css'

export type TeacherHomeContext = {
  userId: string
  teacherId: string
  courseId: string
  courseName: string
  pointsEnabled: boolean
  canWrite: boolean
  offline: boolean
  enrollments: readonly { studentId: string; id: string }[]
  save: (payloads: Payload[]) => Promise<boolean>
}

export function TeacherHomeStudentTrigger({
  student,
  className,
}: {
  student: NeonRosterStudent
  className: string
}) {
  return (
    <Dialog.Trigger className={className} payload={student.studentId} dir="auto">
      {studentDisplayName(student)}
    </Dialog.Trigger>
  )
}

export function TeacherHomeStudentSearch({ students }: { students: NeonRosterStudent[] }) {
  const { language, t } = useLanguage()
  const [query, setQuery] = useState('')
  const search = useMemo(() => createStudentSearch(students), [students])
  const results = query.trim() ? search(query) : []
  const searchLabel = t('Find a student')
  return (
    <div className="teacher-home-search">
      <label className="relative">
        <span className="sr-only">{searchLabel}</span>
        <Search
          className="pointer-events-none absolute start-3 top-1/2 -translate-y-1/2"
          size={18}
          aria-hidden="true"
        />
        <input
          className="min-h-11 w-full ps-10"
          type="search"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder={searchLabel}
          enterKeyHint="search"
        />
      </label>
      {results.length > 0 ? (
        <ul className="teacher-home-search-results" aria-label={searchLabel}>
          {results.map((student) => (
            <li key={student.studentId}>
              <TeacherHomeStudentTrigger student={student} className="teacher-home-result" />
            </li>
          ))}
        </ul>
      ) : query.trim() ? (
        <p className="muted mt-2" role="status">
          {language === 'ar' ? 'لا يوجد طلاب مطابقون.' : 'No matching students.'}
        </p>
      ) : null}
    </div>
  )
}

type OpenStudent = { trigger: HTMLElement; busy: boolean }
type Action = 'note' | 'points' | 'pages'

export function TeacherHomeActions({
  context,
  students,
  date,
  onStudent,
  children,
}: {
  context: TeacherHomeContext
  students: NeonRosterStudent[]
  date: string
  onStudent: (studentId: string, trigger: HTMLElement) => void
  children: ReactNode
}) {
  const { language } = useLanguage()
  const active = useRef<OpenStudent | null>(null)
  const actions = useRef<Dialog.Root.Actions>(null)
  const [selection, setSelection] = useState<OpenStudent | null>(null)

  useEffect(() => {
    function closeAfterNavigation() {
      if (!active.current) return
      active.current.busy = false
      actions.current?.close()
    }
    window.addEventListener('popstate', closeAfterNavigation)
    return () => window.removeEventListener('popstate', closeAfterNavigation)
  }, [])

  return (
    <Dialog.Root<string>
      actionsRef={actions}
      onOpenChange={(open, details) => {
        if (open && details.trigger instanceof HTMLElement) {
          const next = { trigger: details.trigger, busy: false }
          active.current = next
          setSelection(next)
        } else if (!open) {
          if (active.current?.busy) details.cancel()
          else active.current = null
        }
      }}
      onOpenChangeComplete={(open) => {
        if (!open) setSelection(null)
      }}
    >
      {({ payload: studentId }) => {
        const student = students.find((student) => student.studentId === studentId)
        return (
          <>
            {children}
            {student && selection && (
              <Dialog.Portal>
                <Dialog.Backdrop className="fixed inset-0 z-[1001] bg-black/50" />
                <Dialog.Popup
                  className="panel teacher-home-sheet fixed inset-x-0 bottom-0 z-[1001] mx-auto"
                  dir={language === 'ar' ? 'rtl' : 'ltr'}
                >
                  <TeacherHomeSheet
                    context={context}
                    student={student}
                    date={date}
                    onBusyChange={(busy) => {
                      selection.busy = busy
                    }}
                    onSaved={() => {
                      if (active.current !== selection) return
                      selection.busy = false
                      actions.current?.close()
                    }}
                    onProfile={() => {
                      actions.current?.close()
                      onStudent(student.studentId, selection.trigger)
                    }}
                  />
                </Dialog.Popup>
              </Dialog.Portal>
            )}
          </>
        )
      }}
    </Dialog.Root>
  )
}

function TeacherHomeSheet({
  context,
  student,
  date,
  onSaved,
  onBusyChange,
  onProfile,
}: {
  context: TeacherHomeContext
  student: NeonRosterStudent
  date: string
  onSaved: () => void
  onBusyChange: (busy: boolean) => void
  onProfile: () => void
}) {
  const { language, t } = useLanguage()
  const ar = language === 'ar'
  const [selectedAction, setAction] = useState<Action | null>(null)
  const action = context.pointsEnabled || selectedAction === 'note' ? selectedAction : null
  const [busy, setBusy] = useState(false)
  const formHeading = useRef<HTMLHeadingElement>(null)
  const lastAction = useRef<HTMLButtonElement>(null)
  const labels = {
    note: t('Add note'),
    points: ar ? 'منح نقاط' : 'Award points',
    pages: ar ? 'تسجيل الحفظ' : 'Record memorization',
    profile: ar ? 'عرض الملف الكامل' : 'View full profile',
    back: ar ? 'رجوع' : 'Back',
    close: ar ? 'إغلاق' : 'Close',
  }
  const courseUnavailable =
    !!context.courseId &&
    !context.enrollments.some(({ studentId }) => studentId === student.studentId)
  const creditDisabled = !context.canWrite || context.offline
  const unavailable = !context.canWrite
    ? ar
      ? 'التسجيل غير متاح في هذا العرض.'
      : 'Recording is unavailable in this view.'
    : !context.pointsEnabled
      ? ''
      : context.offline
        ? ar
          ? 'يتطلب تسجيل النقاط والحفظ اتصالًا بالإنترنت.'
          : 'Go online to award points or record memorization.'
        : courseUnavailable
          ? ar
            ? 'يتطلب تسجيل النقاط والحفظ تسجيل الطالب في دورة مفتوحة.'
            : 'Points and memorization require enrollment in this open course.'
          : ''

  useLayoutEffect(() => {
    if (action) formHeading.current?.focus({ preventScroll: true })
    else lastAction.current?.focus({ preventScroll: true })
  }, [action])

  return (
    <>
      <div className="teacher-home-sheet-heading">
        {action && (
          <button
            type="button"
            className="icon-button"
            disabled={busy}
            aria-label={labels.back}
            title={labels.back}
            onClick={() => setAction(null)}
          >
            <ArrowLeft className="icon-directional" size={21} aria-hidden="true" />
          </button>
        )}
        <Dialog.Title className="me-auto min-w-0 text-lg font-semibold" dir="auto">
          {studentDisplayName(student)}
        </Dialog.Title>
        <Dialog.Close
          className="icon-button"
          disabled={busy}
          aria-label={labels.close}
          title={labels.close}
        >
          <X size={21} aria-hidden="true" />
        </Dialog.Close>
      </div>
      <div className="teacher-home-sheet-content" hidden={action !== null}>
        <div className="teacher-home-action-menu">
          {(
            [
              ['note', StickyNote, !context.canWrite],
              ['points', Star, creditDisabled],
              ['pages', BookOpen, creditDisabled],
            ] as const
          )
            .filter(([id]) => context.pointsEnabled || id === 'note')
            .map(([id, Icon, disabled]) => (
              <button
                key={id}
                type="button"
                className="secondary teacher-home-action"
                disabled={disabled}
                onClick={(event) => {
                  lastAction.current = event.currentTarget
                  setAction(id)
                }}
              >
                <Icon size={20} aria-hidden="true" />
                {labels[id]}
              </button>
            ))}
          <button type="button" className="secondary teacher-home-action" onClick={onProfile}>
            <UserRound size={20} aria-hidden="true" />
            {labels.profile}
          </button>
        </div>
        {unavailable && (
          <Dialog.Description className="muted mt-2">{unavailable}</Dialog.Description>
        )}
      </div>
      {action && (
        <div className="teacher-home-sheet-content">
          <div className="mb-2 flex flex-wrap items-baseline justify-between gap-x-3">
            <h3 ref={formHeading} tabIndex={-1} className="font-semibold">
              {labels[action]}
            </h3>
            <time className="muted" dateTime={date}>
              {new Intl.DateTimeFormat(ar ? 'ar-SY' : 'en-GB', {
                dateStyle: 'medium',
                timeZone: 'UTC',
              }).format(new Date(`${date}T00:00:00Z`))}
            </time>
          </div>
          <HomeEntryForm
            key={`${context.userId}:${context.teacherId}:${context.courseId}:${student.studentId}:${date}:${action}`}
            action={action}
            studentId={student.studentId}
            date={date}
            context={context}
            onSaved={onSaved}
            onBusyChange={(pending) => {
              setBusy(pending)
              onBusyChange(pending)
            }}
          />
        </div>
      )}
    </>
  )
}
