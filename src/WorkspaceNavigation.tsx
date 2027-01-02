import { useContext, useEffect, useRef } from 'react'
import { StaffLedgerContext } from './staffReplicaContext'
import { checkForPwaUpdateOnNavigation, hasReadyPwaUpdate, usePwaRegistration } from './pwa'
import { localGrant } from './offlineAccess'
import { readPointsQueue } from './pointsQueue'
import { ProfileMenu, type Profile } from './ProfileMenu'
import {
  ArrowLeft,
  BookOpenCheck,
  House,
  MessagesSquare,
  Pin,
  Settings,
  Star,
  UserRound,
} from 'lucide-react'
import { useLanguage, type TranslationKey } from './useLanguage'
import {
  messagesInbox,
  navigateWorkspaceTab,
  notebookDestination,
  queryHref,
  setQuery,
  settingsDestination,
  useQueryState,
  type Tab,
} from './queryState'
import { AshbalIcon, AshbalLogo } from './brand/components'
import { HomeworkBell } from './homework/StaffHomework'
import type { StudentCourseNavigation } from './useStudentWorkspace'
import { tourTarget } from './walkthrough/catalog'

const tabs = [
  { id: 'attendance', label: 'Attendance' },
  { id: 'roster', label: 'Students' },
] satisfies { id: Exclude<Tab, 'dashboard'>; label: TranslationKey }[]

export type WorkspaceBack = { label: string; onClick: () => void }

export type WorkspaceAudience =
  | { workspaceRole: 'administrator' | 'teacher'; studentCourse?: never; pointsEnabled?: boolean }
  | { workspaceRole: 'guardian'; studentCourse?: never; pointsEnabled?: never }
  | { workspaceRole: 'student'; studentCourse: StudentCourseNavigation; pointsEnabled?: never }

export function WorkspaceNavigation({
  workspaceRole,
  studentCourse,
  offline = false,
  courseName,
  pointsEnabled = true,
  noCourses = false,
  courses,
  currentCourse: staffCurrentCourse,
  chooseDefault,
  defaultCourse,
  personalDefault,
  profile,
  leave,
  disabled,
  deferUpdate = false,
  contentReady = true,
  back,
  onMessages,
}: WorkspaceAudience & {
  offline?: boolean
  courseName?: string
  noCourses?: boolean
  courses?: { id: string; name: string; closed?: boolean }[]
  currentCourse?: string
  chooseDefault?: (course: string) => void
  defaultCourse?: string
  personalDefault?: string
  profile?: Profile
  leave: () => void
  disabled?: boolean
  deferUpdate?: boolean
  contentReady?: boolean
  back?: WorkspaceBack
  onMessages?: () => void
}) {
  const administrator = workspaceRole === 'administrator'
  const guardian = workspaceRole === 'guardian'
  const student = workspaceRole === 'student' || guardian
  const currentCourse = studentCourse?.id ?? staffCurrentCourse
  const profileDestination = {
    view: 'profile',
    ...(studentCourse?.id ? { course: studentCourse.id } : {}),
  }
  const { t, language } = useLanguage()
  usePwaRegistration(contentReady)
  const query = useQueryState()
  const ar = language === 'ar'
  const messages = query.view === 'messages'
  const ledger = useContext(StaffLedgerContext)
  // Only top-level, restorable screens may cross a document boundary. The
  // destination URL is identical to normal navigation, with a single Back entry.
  function switchSection(destination: Record<string, string>, active: boolean) {
    if (!active && !student && !offline && !disabled) checkForPwaUpdateOnNavigation()
    const safeSource =
      query.view === 'notebook' ||
      (query.view === 'points' && !query.pointsAction) ||
      query.settingsHub ||
      (messages && !query.messagePeer && !query.messageView)
    if (
      !active &&
      safeSource &&
      !student &&
      !offline &&
      !disabled &&
      !deferUpdate &&
      ledger &&
      !ledger.offline &&
      !ledger.busy &&
      !ledger.error &&
      !ledger.invalidSnapshot &&
      !ledger.pending.length &&
      !ledger.offlinePendingCount &&
      !ledger.storageBlocked &&
      !ledger.journalUnreadable &&
      hasReadyPwaUpdate() &&
      !document.querySelector('dialog[open], [data-grade-pending]') &&
      !Array.from(document.querySelectorAll('[role="dialog"]')).some(
        (dialog) => dialog.getClientRects().length > 0,
      )
    ) {
      const grant = localGrant()
      let safeToUpdate = false
      try {
        safeToUpdate =
          !grant ||
          (!readPointsQueue(grant.userId).length &&
            !sessionStorage.getItem(`ashbal-points-pending:${grant.userId}`))
      } catch {
        // Stay on the current build if pending work cannot be checked.
      }
      navigateWorkspaceTab(destination, safeToUpdate)
      return
    }
    navigateWorkspaceTab(destination)
  }
  const messageTarget =
    messages && query.messageView === 'whatsapp'
      ? { ...messagesInbox, messageView: 'whatsapp', waPage: '', waTask: '', waStudent: '' }
      : messagesInbox
  const messagesLink = (
    <a
      {...tourTarget('messages')}
      href={queryHref(messageTarget)}
      className={messages ? 'active' : ''}
      aria-current={messages ? 'page' : undefined}
      onClick={(event) => {
        if (event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey)
          return
        event.preventDefault()
        onMessages?.()
        switchSection(messageTarget, messages)
      }}
    >
      <MessagesSquare size={20} strokeWidth={1.6} aria-hidden="true" />
      <span>{ar ? 'الرسائل' : 'Messages'}</span>
    </a>
  )
  const points = query.view === 'points'
  const homework = query.view === 'homework'
  const addAttendanceStudent = query.view === 'add-attendance-student'
  const roster = query.view === 'notebook' && query.tab === 'roster'
  const inAttendance =
    query.view === 'qr-scanner' ||
    (query.view === 'notebook' && (query.tab === 'attendance' || query.tab === 'summary'))
  const generalCourse = roster
    ? { id: 'all', name: ar ? 'جميع الطلاب' : 'All students' }
    : { id: 'none', name: ar ? 'السجل السابق / بلا دورة' : 'Previous / no course' }
  const selectedId = !currentCourse || currentCourse === 'none' ? generalCourse.id : currentCourse
  const notebookCourse =
    query.view === 'notebook' ||
    query.view === 'qr-scanner' ||
    addAttendanceStudent ||
    query.view === 'history' ||
    query.view === 'settings' ||
    query.view === 'student' ||
    query.view === 'memorization' ||
    query.view === 'record-pages' ||
    points ||
    (query.view === 'courses' && !!query.course) ||
    query.view === 'changes'
      ? query.courseScope === 'all'
        ? ''
        : query.courseScope || defaultCourse
      : defaultCourse
  const studentSubview = ['student', 'add-student', 'edit-student'].includes(query.view)
  const memorization = query.view === 'memorization' || query.view === 'record-pages'
  const courseMemorization = memorization && query.courseView === 'memorization'
  const coursesActive =
    query.view === 'courses' || (studentSubview && !!query.courseView) || courseMemorization
  const addStudentFromSettings =
    query.view === 'add-student' && !query.courseView && query.settingsSection === 'hub'
  const settingsActive =
    coursesActive ||
    addStudentFromSettings ||
    ['settings', 'administration', 'history', 'telegram', 'invitation-message'].includes(query.view)
  const notebookActive =
    query.view === 'notebook' ||
    query.view === 'qr-scanner' ||
    addAttendanceStudent ||
    (studentSubview && !query.courseView && !addStudentFromSettings) ||
    (memorization && !courseMemorization)
  const courseNumber = courseName?.match(
    /^(?:أشبال|وارتق)\s+([0-9\u0660-\u0669\u06f0-\u06f9]+)$/u,
  )?.[1]
  const switcher = useRef<HTMLDetailsElement>(null)
  function closeSwitcher() {
    switcher.current?.removeAttribute('open')
    switcher.current?.querySelector('summary')?.focus()
  }
  useEffect(() => {
    function dismiss(event: MouseEvent | KeyboardEvent) {
      const element = switcher.current
      if (!element?.open) return
      if (event instanceof KeyboardEvent && event.key === 'Escape') {
        element.open = false
        element.querySelector('summary')?.focus()
      } else if (
        event instanceof MouseEvent &&
        event.target instanceof Node &&
        !element.contains(event.target)
      ) {
        element.open = false
      }
    }
    document.addEventListener('click', dismiss)
    document.addEventListener('keydown', dismiss)
    return () => {
      document.removeEventListener('click', dismiss)
      document.removeEventListener('keydown', dismiss)
    }
  }, [])
  return (
    <aside className="workspace-rail">
      <div className="workspace-brand">
        <div className="flex items-center gap-1">
          {back && (
            <button
              type="button"
              className="workspace-up size-12 shrink-0 items-center justify-center rounded-full text-white hover:bg-white/10"
              aria-label={back.label}
              title={back.label}
              onClick={back.onClick}
            >
              <ArrowLeft className="icon-directional" size={24} aria-hidden="true" />
            </button>
          )}
          <AshbalLogo markOnly />
        </div>
        {!student &&
          !offline &&
          pointsEnabled &&
          (administrator || query.course) &&
          profile?.accounts?.currentUserId && (
            <HomeworkBell
              key={profile.accounts.currentUserId + query.course}
              course={query.course}
              userId={profile.accounts.currentUserId}
            />
          )}
        <ProfileMenu
          profile={profile}
          offline={offline}
          leave={leave}
          disabled={disabled}
          studentCourseId={studentCourse?.id}
        />
        {courses && chooseDefault && (
          <div className="workspace-course-controls" data-numbered={courseNumber !== undefined}>
            <details
              ref={switcher}
              className="workspace-course-switcher"
              data-numbered={courseNumber !== undefined}
            >
              <summary
                className="workspace-course-name"
                aria-label={language === 'ar' ? 'تغيير الدورة' : 'Change course'}
                aria-description={courseName}
                title={courseName}
              >
                <span dir="auto">
                  {courseNumber ??
                    courseName ??
                    (administrator && generalCourse.id === 'all'
                      ? generalCourse.name
                      : query.view === 'history'
                        ? ar
                          ? 'السجل السابق'
                          : 'Previous'
                        : ar
                          ? 'اختر دورة'
                          : 'Choose course')}
                </span>
              </summary>
              <div className="workspace-course-menu">
                {[
                  ...(administrator && !points ? [{ ...generalCourse, closed: true }] : []),
                  ...courses.filter(
                    (course) =>
                      student ||
                      query.view === 'history' ||
                      !course.closed ||
                      course.id === currentCourse ||
                      course.id === defaultCourse,
                  ),
                ].map((course) => {
                  const active = course.id === personalDefault
                  const action = active
                    ? ar
                      ? 'استخدام الدورة الافتراضية للجميع'
                      : 'Use global default'
                    : ar
                      ? 'تعيين كافتراضية'
                      : 'Make default'
                  return (
                    <div
                      className="workspace-course-row"
                      key={course.id}
                      data-selected={course.id === selectedId}
                    >
                      <button
                        type="button"
                        aria-pressed={course.id === selectedId}
                        onClick={() => {
                          setQuery({
                            course: course.id,
                            group: '',
                            ...(points && query.pointsView === 'homework'
                              ? { homeworkOccurrence: '', homeworkGroup: '' }
                              : {}),
                            ...(homework && course.id !== currentCourse
                              ? { homeworkAssignment: '', homeworkDate: '' }
                              : {}),
                            ...(query.view === 'student' ? {} : { student: '' }),
                          })
                          closeSwitcher()
                        }}
                      >
                        <bdi>{course.name}</bdi>
                      </button>
                      {(active || !course.closed) && (
                        <button
                          className="workspace-course-default"
                          type="button"
                          title={action}
                          aria-label={`${action}: ${course.name}`}
                          aria-pressed={active}
                          onClick={() => {
                            chooseDefault(active ? '' : course.id)
                            closeSwitcher()
                          }}
                        >
                          <Pin
                            size={18}
                            fill={active ? 'currentColor' : 'none'}
                            aria-hidden="true"
                          />
                        </button>
                      )}
                    </div>
                  )
                })}
              </div>
            </details>
            {administrator && query.view === 'student' && query.course && (
              <button
                type="button"
                className="workspace-course-clear"
                title={
                  language === 'ar'
                    ? 'عرض معلومات الطالب العامة'
                    : 'Show general student information'
                }
                onClick={() => {
                  setQuery({ course: 'none', group: '' })
                  switcher.current?.querySelector('summary')?.focus()
                }}
              >
                {language === 'ar' ? 'المعلومات العامة' : 'General info'}
              </button>
            )}
          </div>
        )}
      </div>
      <nav
        aria-label={t('Main navigation')}
        data-courses={administrator}
        data-guardian={guardian}
        data-student={student}
        data-homework={!!studentCourse?.pointsEnabled}
      >
        {noCourses ? (
          messagesLink
        ) : student ? (
          <>
            {guardian ? (
              <button
                className={query.view !== 'profile' ? 'active' : ''}
                aria-current={query.view !== 'profile' ? 'page' : undefined}
                onClick={() => navigateWorkspaceTab({ view: 'notebook', student: '', course: '' })}
              >
                <AshbalIcon name="students" />
                <span>{ar ? 'أبنائي' : 'My children'}</span>
              </button>
            ) : (
              <>
                <button
                  {...tourTarget('attendance')}
                  className={
                    query.view !== 'profile' && !messages && !points && !homework ? 'active' : ''
                  }
                  aria-current={
                    query.view !== 'profile' && !messages && !points && !homework
                      ? 'page'
                      : undefined
                  }
                  onClick={() =>
                    navigateWorkspaceTab(
                      notebookDestination(
                        'dashboard',
                        currentCourse || query.course || notebookCourse,
                        { q: '' },
                      ),
                    )
                  }
                >
                  <AshbalIcon name="attendance" />
                  <span>{language === 'ar' ? 'حضوري' : 'My attendance'}</span>
                </button>
                {studentCourse?.pointsEnabled && (
                  <>
                    <button
                      {...tourTarget('homework')}
                      disabled={!studentCourse.hasHomework}
                      className={homework ? 'active' : ''}
                      aria-current={homework ? 'page' : undefined}
                      onClick={() =>
                        navigateWorkspaceTab({
                          view: 'homework',
                          homeworkView: 'day',
                          homeworkDate: '',
                          homeworkAssignment: '',
                          course: currentCourse || query.course,
                        })
                      }
                    >
                      <BookOpenCheck size={20} aria-hidden="true" />
                      <span>{ar ? 'واجباتي' : 'My homework'}</span>
                    </button>
                    <button
                      {...tourTarget('points')}
                      className={points ? 'active' : ''}
                      aria-current={points ? 'page' : undefined}
                      onClick={() =>
                        navigateWorkspaceTab({
                          view: 'points',
                          course: currentCourse || query.course,
                          pointsView: '',
                          pointsAction: '',
                          student: '',
                        })
                      }
                    >
                      <Star size={20} aria-hidden="true" />
                      <span>{ar ? 'نقاطي' : 'My points'}</span>
                    </button>
                  </>
                )}
                {messagesLink}
              </>
            )}
            <button
              {...tourTarget('profile')}
              className={query.view === 'profile' ? 'active' : ''}
              aria-current={query.view === 'profile' ? 'page' : undefined}
              disabled={offline && !profile?.localName}
              onClick={() => navigateWorkspaceTab({ ...profileDestination, tab: '' })}
            >
              <UserRound size={20} aria-hidden="true" />
              <span>{language === 'ar' ? 'إعدادات الملف الشخصي' : 'Profile settings'}</span>
            </button>
          </>
        ) : (
          <>
            <button
              {...tourTarget('dashboard')}
              className={notebookActive && query.tab === 'dashboard' ? 'active' : ''}
              aria-label={language === 'ar' ? 'الرئيسية' : 'Dashboard'}
              aria-current={notebookActive && query.tab === 'dashboard' ? 'page' : undefined}
              onClick={() =>
                switchSection(
                  notebookDestination('dashboard', notebookCourse, {
                    courseView: '',
                    student: '',
                    account: '',
                  }),
                  notebookActive && query.tab === 'dashboard',
                )
              }
            >
              <House size={20} strokeWidth={1.6} aria-hidden="true" focusable="false" />
              <span className="workspace-tab-long">
                {language === 'ar' ? 'الرئيسية' : 'Dashboard'}
              </span>
              <span className="workspace-tab-short" aria-hidden="true">
                {language === 'ar' ? 'الرئيسية' : 'Home'}
              </span>
            </button>
            {pointsEnabled && (
              <button
                {...tourTarget('points')}
                className={points ? 'active' : ''}
                aria-current={points ? 'page' : undefined}
                onClick={() =>
                  switchSection(
                    {
                      view: 'points',
                      pointsView: '',
                      pointsAction: '',
                      courseView: '',
                      course: points
                        ? query.courseScope
                        : messages
                          ? (defaultCourse ?? '')
                          : query.course,
                      student: '',
                      account: '',
                    },
                    points,
                  )
                }
              >
                <Star size={20} strokeWidth={1.6} aria-hidden="true" focusable="false" />
                <span>{language === 'ar' ? 'نقاط' : 'Points'}</span>
              </button>
            )}
            {tabs.map((tab) => {
              const active =
                notebookActive &&
                (memorization
                  ? tab.id === 'roster'
                  : query.tab === tab.id || (tab.id === 'attendance' && query.tab === 'summary'))
              return (
                <button
                  {...tourTarget(tab.id)}
                  key={tab.id}
                  className={active ? 'active' : ''}
                  aria-label={t(tab.label)}
                  aria-current={active ? 'page' : undefined}
                  onClick={() =>
                    switchSection(
                      notebookDestination(
                        tab.id,
                        tab.id === 'roster' && query.courseScope === 'all' ? 'all' : notebookCourse,
                        {
                          student: '',
                          account: '',
                          courseView: '',
                          ...(tab.id === 'attendance' && !inAttendance ? { date: '' } : {}),
                        },
                      ),
                      active,
                    )
                  }
                >
                  <AshbalIcon name={tab.id === 'roster' ? 'students' : tab.id} />
                  <span className={tab.id === 'attendance' ? 'workspace-tab-long' : undefined}>
                    {t(tab.label)}
                  </span>
                  {tab.id === 'attendance' && (
                    <span className="workspace-tab-short" aria-hidden="true">
                      {language === 'ar' ? 'الحضور' : 'Attend'}
                    </span>
                  )}
                </button>
              )
            })}
            {messagesLink}
            {administrator && (
              <button
                className={settingsActive ? 'active' : ''}
                aria-current={settingsActive ? 'page' : undefined}
                onClick={() => switchSection(settingsDestination('hub'), settingsActive)}
              >
                <Settings size={20} strokeWidth={1.6} aria-hidden="true" />
                <span>{language === 'ar' ? 'الإعدادات' : 'Settings'}</span>
              </button>
            )}
          </>
        )}
      </nav>
      <div className="workspace-identity">
        <span>{t('Attendance & notes')}</span>
      </div>
    </aside>
  )
}
