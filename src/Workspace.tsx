import { courseNameAr, courseNameEn } from './brand/names'
import { WorkspaceSections } from './WorkspaceSections'
import { matchesStudentName, studentDisplayName } from './studentSearch'
import { RefreshCw } from 'lucide-react'
import { useLanguage } from './useLanguage'
import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react'
import { projectEvents } from '../shared/ledger'
import { possibleDuplicateStudents } from './possibleDuplicateStudents'
import { recentAttendance } from './workspaceStudentSearch'
import { effectiveAttendance } from '../shared/effectiveAttendance'
import {
  attendanceToday,
  backToSettings,
  courseListBack,
  navigateNotebook,
  navigateWorkspaceTab,
  openChildView,
  queryHref,
  replaceWorkspaceView,
  returnToParent,
  setQuery,
  rosterStudentStatusSchema,
  useCoursePreference,
  useQueryState,
  type InvitedCoursePreference,
} from './queryState'
import { useAttendanceDateConfirmation } from './useAttendanceDateConfirmation'
import { NotebookDashboard } from './NotebookDashboard'
import { WorkspaceNavigation, type WorkspaceAudience } from './WorkspaceNavigation'
import { useStudentWorkspace } from './useStudentWorkspace'
import { WorkspaceBackButton } from './WorkspaceBackButton'
import { CopyViewLink } from './CopyViewLink'
import { SettingsHub } from './SettingsHub'
import { StaffReplicaProvider } from './StaffReplica'
import { openStaffChanges, useStaffReplica } from './staffReplicaContext'
import { localGrant, type CachedAccess } from './offlineAccess'
import { AdminReplicaProvider } from './useRoleReplica'
import { WorkspaceEditsProvider, useWorkspaceEdits } from './useWorkspaceEdits'
import { onNetworkRecovery } from './networkRecovery'
import { GradeSyncNotice } from './gradeSyncNotice'
import type { NotebookFocus } from './neon'
import { WorkspaceLoading } from './WorkspaceLoading'
import { NotebookRecovery, RecoveryHeader } from './NotebookRecovery'
import { summaryAttendance } from './notebookSummary'
import { AdminConsole, OfflineAdministrationWarning, type NewStudentContext } from './AdminConsole'
import { InvitationMessageViewer } from './InvitationMessageViewer'
import { FamilyAttendance } from './FamilyAttendance'
import { StudentAttendance } from './StudentAttendance'
import { StaffHomework } from './homework/StaffHomework'
import type { Drafts } from './homework/drafts'
import { CoursePageHeader, Courses, dawnCourseName } from './Courses'
import { WorkspacePageHeader } from './WorkspacePageHeader'
import { Walkthrough } from './walkthrough/Walkthrough'
import type { Profile } from './ProfileMenu'
import { ProfileSettings } from './ProfileSettings'
import { Points } from './Points'
import { readPointsQueue, replayPointWrites } from './pointsQueue'
import type { NeonAccount, NeonTeacher } from '../shared/neon'
import { OfflineAttendance } from './OfflineAttendance'
import { TelegramConversationsPage } from './TelegramConversationsPage'
import { StudentMemorization } from './Memorization'
import { StudentScopeRow, TeacherStudentScope } from './TeacherStudentScope'
import { AttendanceView } from './WorkspaceAttendance'
import { StudentDetails } from './WorkspaceStudentDetails'
import { RosterView } from './WorkspaceRoster'
import { Summary } from './WorkspaceSummary'
import { History } from './WorkspaceHistory'
import { useWorkspaceAttendance } from './useWorkspaceAttendance'
import { useWorkspaceToast } from './useWorkspaceToast'

import MessagesPage from './messaging/MessagesPage'
import { useInboxPreview } from './messaging/inboxPreview'

function ScannerUnavailable() {
  const { language } = useLanguage()
  return (
    <p role="status" className="panel">
      {language === 'ar' ? 'ماسح الحضور غير متاح حاليًا.' : 'The QR scanner is unavailable.'}
    </p>
  )
}

// Camera support is optional. Losing its download must leave attendance usable.
const QrScanner = lazy(() =>
  import('./QrScanner').then(
    ({ QrScanner }) => ({ default: QrScanner }),
    () => ({ default: ScannerUnavailable }),
  ),
)

const compactRosterFilters = '(max-width: 480px)'

function subscribeToRosterFilterWidth(update: () => void) {
  const media = window.matchMedia(compactRosterFilters)
  media.addEventListener('change', update)
  return () => media.removeEventListener('change', update)
}

function isAdminStudentEdit(query: ReturnType<typeof useQueryState>) {
  return (
    !!query.student &&
    !query.account &&
    ['settings', 'administration', 'edit-student'].includes(query.view)
  )
}

function notebookFocus(
  query: ReturnType<typeof useQueryState>,
  administrator: boolean,
): NotebookFocus | undefined {
  if (administrator && isAdminStudentEdit(query)) return { kind: 'catalog' }
  if (administrator && query.settingsHub) return { kind: 'catalog' }
  if (administrator && query.view === 'settings' && query.settingsSection === 'qr-cards') {
    if (query.qrScope === 'all') return { kind: 'register' }
    if (query.qrScope === 'course' && query.qrCourse && query.qrCourseStudents === 'active')
      return { kind: 'summary', course: query.qrCourse }
    return { kind: 'catalog' }
  }
  if (query.view === 'history' || (query.view === 'courses' && query.courseView === 'history'))
    return administrator
      ? { kind: 'history', course: query.course, student: query.student, before: query.before }
      : undefined
  if (['student', 'memorization', 'record-pages'].includes(query.view) && query.student)
    return { kind: 'student', student: query.student }
  if (query.view === 'changes' || (query.view === 'add-student' && query.courseView === 'students'))
    return { kind: 'catalog' }
  if (query.view === 'courses' || (query.view === 'points' && query.pointsAction !== 'add'))
    return { kind: 'catalog' }
  if (
    query.view === 'add-attendance-student' ||
    (query.view === 'points' && query.pointsAction === 'add')
  )
    return { kind: 'session', date: query.date, course: query.course }
  if (query.view !== 'notebook' && query.view !== 'qr-scanner') return
  if (query.tab === 'summary' || (query.tab === 'roster' && query.course))
    return { kind: 'summary', course: query.course }
  if (query.tab === 'roster') return { kind: 'register' }
  return { kind: 'session', date: query.date, course: query.course }
}

type WorkspaceProps = {
  userId: string
  account: NeonAccount
  signOut: () => void
  profile: Profile
  cached?: CachedAccess
  invitedCourse?: InvitedCoursePreference
}

export default function Workspace(props: WorkspaceProps) {
  if (props.account.role === 'student' && props.account.guardian)
    return <FamilyAttendance key={props.userId} {...props} />
  return (
    <WorkspaceEditsProvider userId={props.userId}>
      <WorkspaceContent
        key={`${props.userId}:${props.account.role}:${props.account.id}`}
        {...props}
      />
    </WorkspaceEditsProvider>
  )
}

function useLocalProfile(profile: Profile, userId: string, cached?: CachedAccess): Profile {
  const { delivery, entries, changes, journalUnreadable } = useWorkspaceEdits()
  const latest = entries.findLast(
    (entry) => entry.change.path === '/api/me/profile' && entry.state !== 'review',
  )
  const latestName = latest?.change.path === '/api/me/profile' ? latest.change.body.name : undefined
  const acceptedId = latest?.state === 'accepted' ? latest.id : undefined
  const refresh = useEffectEvent(() => profile.refresh?.())
  useEffect(() => {
    if (!cached && acceptedId && profile.name !== latestName) void refresh()?.catch(() => {})
  }, [acceptedId, cached, profile.name, latestName])
  useEffect(() => {
    if (!cached && acceptedId && profile.name === latestName) delivery?.beginRead('profile')()
  }, [acceptedId, cached, delivery, profile.name, latestName])
  if (!delivery || (cached && localGrant(userId)?.profileName === undefined)) return profile
  const name = latestName ?? profile.name
  return {
    ...profile,
    name,
    localName: true,
    openChanges: journalUnreadable || changes.length ? openStaffChanges : profile.openChanges,
    pendingName: latest?.state === 'pending',
    reviewName: changes.some(
      (entry) => entry.state === 'review' && entry.change.path === '/api/me/profile',
    ),
    update: async (value, image, previousName = name) => {
      if (image !== undefined) return profile.update(value, image)
      if (name !== value)
        await delivery.save({ path: '/api/me/profile', body: { previousName, name: value } })
    },
  }
}

function WorkspaceContent({
  userId,
  account,
  signOut: leaveAccount,
  profile: serverProfile,
  cached,
  invitedCourse,
}: WorkspaceProps) {
  const localProfile = useLocalProfile(serverProfile, userId, cached)
  const query = useQueryState()
  const { language, t } = useLanguage()
  const administrator = account.role === 'administrator'
  const [homeworkDrafts] = useState<Drafts>(() => new Map())
  const confirmHomeworkExit = () =>
    !homeworkDrafts.size ||
    window.confirm(
      language === 'ar'
        ? 'لديك واجب غير محفوظ. هل تريد المغادرة؟'
        : 'You have unsaved homework. Leave this account?',
    )
  const signOut = () => {
    if (confirmHomeworkExit()) leaveAccount()
  }
  const profile =
    account.role === 'student' && localProfile.accounts
      ? {
          ...localProfile,
          accounts: { ...localProfile.accounts, beforeChange: confirmHomeworkExit },
        }
      : localProfile
  useEffect(() => {
    function beforeUnload(event: BeforeUnloadEvent) {
      if (homeworkDrafts.size) {
        event.preventDefault()
        event.returnValue = ''
      }
    }
    window.addEventListener('beforeunload', beforeUnload)
    return () => window.removeEventListener('beforeunload', beforeUnload)
  }, [homeworkDrafts])
  const messages = query.view === 'messages'
  const backgroundPoints =
    !cached && account.role !== 'student' && account.canWrite && query.view !== 'points'
  useEffect(() => {
    if (!backgroundPoints) return
    const controller = new AbortController()
    async function sync() {
      try {
        if (!navigator.onLine || sessionStorage.getItem(`ashbal-points-pending:${userId}`)) return
        if (!readPointsQueue(userId).some((entry) => !entry.rejected)) return
        await replayPointWrites(userId, false, controller.signal, () => {})
      } catch {
        // Points shows storage failures and offers explicit retry.
      }
    }
    void sync()
    const stopRecovery = onNetworkRecovery(sync)
    return () => {
      controller.abort()
      stopRecovery()
    }
  }, [backgroundPoints, userId])
  const preview = useInboxPreview(!cached, !!query.messagePeer)
  const [returnCourse, setReturnCourse] = useState('')
  if (account.role !== 'student' && !messages && query.courseScope !== returnCourse)
    setReturnCourse(query.courseScope)
  const student = useStudentWorkspace(
    userId,
    account.role === 'student' ? account.id : undefined,
    query,
    cached,
  )
  const audience: Exclude<WorkspaceAudience, { workspaceRole: 'guardian' }> =
    account.role === 'student'
      ? { workspaceRole: 'student', studentCourse: student.navigation }
      : { workspaceRole: account.role }
  const liveOnly =
    query.view === 'profile' ||
    (administrator && ['invitation-message', 'telegram'].includes(query.view))
  if (cached && liveOnly && !(query.view === 'profile' && profile.localName)) {
    const ar = language === 'ar'
    const title =
      query.view === 'profile'
        ? ar
          ? 'إعدادات الملف الشخصي'
          : 'Profile settings'
        : query.view === 'telegram'
          ? ar
            ? 'محادثات تيليغرام'
            : 'Telegram conversations'
          : ar
            ? 'رسالة الدعوة الخاصة'
            : 'Private invitation message'
    return (
      <div className="workspace">
        <WorkspaceNavigation {...audience} offline profile={profile} leave={signOut} />
        <main id="main-content" tabIndex={-1} className="workspace-main">
          <RecoveryHeader title={title} retry={cached.offline ? cached.reconnect : undefined} />
          <p role="status">
            {cached.offline
              ? ar
                ? `اتصل ب${courseNameAr} لفتح هذه الصفحة.`
                : `Connect to the ${courseNameEn} to open this page.`
              : t('Checking your access…')}
          </p>
        </main>
      </div>
    )
  }
  const newStudent: NewStudentContext | undefined =
    query.view === 'add-attendance-student'
      ? { kind: 'attendance', date: query.explicitDate ?? '', courseId: query.course }
      : query.view === 'add-student'
        ? query.courseView === 'students' && query.course
          ? { kind: 'course', courseId: query.course }
          : { kind: 'roster' }
        : undefined
  const administratorSettings =
    administrator &&
    (newStudent || ['settings', 'administration', 'edit-student'].includes(query.view))
  const settingsHub = administrator && query.settingsHub
  const newStudentKey =
    newStudent?.kind === 'attendance'
      ? `attendance:${newStudent.courseId}:${newStudent.date}`
      : newStudent?.kind
  const content = messages ? (
    <MessagesPage
      preview={preview}
      returnCourse={returnCourse}
      key={`${userId}:${account.role}:${account.id}:${account.canWrite}`}
      userId={userId}
      {...audience}
      canWrite={account.canWrite}
      profile={profile}
      signOut={signOut}
      cached={cached}
    />
  ) : (
    <>
      {!(query.view === 'courses' && query.courseView === 'students' && query.course) && (
        <CopyViewLink />
      )}
      {!cached && query.view === 'telegram' && account.role === 'administrator' ? (
        <TelegramConversationsPage
          key={userId}
          userId={userId}
          profile={profile}
          signOut={signOut}
        />
      ) : !cached && query.view === 'invitation-message' && account.role === 'administrator' ? (
        <InvitationMessageViewer
          key={`${userId}:${query.inviteMessage}`}
          userId={userId}
          requestId={query.inviteMessage}
          profile={profile}
          signOut={signOut}
        />
      ) : query.view === 'profile' ? (
        <ProfileSettings
          key={userId}
          studentUserId={account.role === 'student' ? userId : undefined}
          profile={profile}
          signOut={signOut}
          {...audience}
          offline={!!cached}
        />
      ) : account.role === 'student' ? (
        <StudentAttendance
          key={`${userId}:${account.id}`}
          workspace={student}
          userId={userId}
          signOut={signOut}
          profile={profile}
          cached={cached}
          drafts={homeworkDrafts}
        />
      ) : settingsHub ? (
        <AdministratorSettingsHub
          userId={userId}
          canWrite={account.canWrite}
          signOut={signOut}
          profile={profile}
          cached={cached}
        />
      ) : administratorSettings ? (
        <AdminConsole
          cached={cached}
          canWrite={account.canWrite}
          key={`${userId}:${account.id}:${newStudentKey ?? ''}`}
          userId={userId}
          signOut={signOut}
          profile={profile}
          newStudent={newStudent}
        />
      ) : (
        <Notebook
          key={`${userId}:${account.role}:${account.id}`}
          neon={{ userId, teacher: account }}
          leave={signOut}
          profile={profile}
          cached={cached}
          invitedCourse={invitedCourse}
        />
      )}
    </>
  )
  if (liveOnly || account.role === 'student') return content
  const staff = (
    <StaffReplicaProvider
      key={`${userId}:${account.role}:${account.id}`}
      neon={{ userId, teacher: account }}
      cached={cached}
      catalogOnly={settingsHub || (query.view === 'points' && query.pointsAction !== 'add')}
      notebookView={
        !messages &&
        (!administratorSettings ||
          settingsHub ||
          isAdminStudentEdit(query) ||
          (newStudent !== undefined && newStudent.kind !== 'roster') ||
          (query.view === 'settings' && query.settingsSection === 'qr-cards'))
      }
      focus={notebookFocus(query, administrator)}
    >
      {content}
    </StaffReplicaProvider>
  )
  return administrator ? (
    <AdminReplicaProvider key={`${userId}:${account.id}`} userId={userId}>
      <GradeSyncNotice userId={userId} confirmed={!cached} />
      {staff}
    </AdminReplicaProvider>
  ) : (
    staff
  )
}

function AdministratorSettingsHub({
  userId,
  canWrite,
  signOut,
  profile,
  cached,
}: {
  userId: string
  canWrite: boolean
  signOut: () => void
  profile: Profile
  cached?: CachedAccess
}) {
  const { language } = useLanguage()
  const query = useQueryState()
  const ledger = useStaffReplica()
  const offline = Boolean(cached) || ledger.offline
  const preference = useCoursePreference(
    userId,
    { loaded: ledger.loaded, defaultsReady: ledger.serverLoaded || ledger.offline },
    ledger.courses,
    query,
  )
  const initialCourse = query.courseParam === null ? preference.defaultCourse : ''
  useEffect(() => {
    if (initialCourse) setQuery({ course: initialCourse })
  }, [initialCourse])
  const selectedCourse = ledger.courses.find((course) => course.id === query.course)
  return (
    <div className="workspace">
      <OfflineAdministrationWarning cached={cached} />
      <WorkspaceNavigation
        workspaceRole="administrator"
        courseName={selectedCourse?.name}
        defaultCourse={ledger.loaded ? preference.defaultCourse : undefined}
        pointsEnabled={selectedCourse?.pointsEnabled !== false}
        offline={offline}
        profile={
          ledger.offlinePendingCount > 0 ? { ...profile, openChanges: openStaffChanges } : profile
        }
        leave={signOut}
      />
      <main id="main-content" className="workspace-main" tabIndex={-1}>
        <SettingsHub
          userId={userId}
          offline={offline}
          courses={ledger.courses}
          selectedCourseId={selectedCourse?.id ?? ''}
          onSelectCourse={(id) => setQuery({ course: id || 'none' })}
          coursesLoaded={ledger.loaded}
          canWrite={canWrite}
        />
        {ledger.error && !ledger.loaded && (
          <p role="status">
            {language === 'ar'
              ? 'أعد الاتصال لعرض قائمة الدورات.'
              : 'Connect to load the course list.'}
          </p>
        )}
      </main>
    </div>
  )
}

function Notebook({
  leave,
  neon,
  profile,
  cached,
  invitedCourse,
}: {
  cached?: CachedAccess
  invitedCourse?: InvitedCoursePreference
  neon: { userId: string; teacher: NeonTeacher }
  leave: () => void
  profile: Profile
}) {
  const { t, language, errorMessage } = useLanguage()
  const route = useQueryState()
  const ledger = useStaffReplica()
  const userId = neon.userId
  const access = ledger.snapshotTeacher ?? neon.teacher
  const { refresh } = ledger
  const preference = useCoursePreference(
    userId,
    {
      required: access.role === 'teacher',
      loaded: ledger.catalogReady,
      defaultsReady: ledger.serverLoaded || ledger.offline,
    },
    ledger.courses,
    route,
    invitedCourse && {
      ...invitedCourse,
      confirmed: !cached && !ledger.offline && ledger.serverLoaded && access.role === 'teacher',
    },
  )
  // Preview the cached choice without rewriting the URL until the server responds.
  // Legacy all/none links also need a course for teachers, even on a stalled connection.
  const previewDefault =
    ledger.loaded &&
    !ledger.serverLoaded &&
    !ledger.offline &&
    !invitedCourse &&
    route.view === 'notebook' &&
    ((route.courseParam === null && !preference.personalDefault) ||
      (access.role === 'teacher' && !route.course && !!preference.entryCourse))
  const query = previewDefault
    ? { ...route, course: preference.entryCourse, courseScope: preference.entryCourse }
    : route
  const administrator = neon.teacher.role === 'administrator'
  const settingsHistory = query.view === 'history' && administrator
  const courseHistory = query.view === 'courses' && query.courseView === 'history' && administrator
  const history = settingsHistory || courseHistory
  const qrAttendance = query.view === 'qr-scanner'
  const tab = history ? 'history' : qrAttendance ? 'attendance' : query.tab
  const attendancePage = tab === 'attendance' || tab === 'summary'
  const compactFilters = useSyncExternalStore(
    subscribeToRosterFilterWidth,
    () => window.matchMedia(compactRosterFilters).matches,
  )
  useEffect(() => {
    if (query.view === 'history') {
      if (!administrator) setQuery({ view: 'notebook', tab: '' })
      else if (new URLSearchParams(window.location.search).get('tab') === 'history')
        setQuery({ view: 'history', tab: '' })
    }
    if (!administrator && query.view === 'add-attendance-student')
      setQuery({ view: 'notebook', tab: 'attendance' })
  }, [administrator, query.view])

  const { request: confirmDate, dialog: attendanceDateDialog } = useAttendanceDateConfirmation(
    `${neon.userId}:${query.view}:${tab}:${query.courseScope}:${query.student}`,
    query.date,
  )

  const listOrigin = useRef<{ trigger: HTMLElement; top: number; search: string } | null>(null)
  const previousView = useRef(query.view)
  useLayoutEffect(() => {
    const origin = listOrigin.current
    if (
      origin?.trigger.isConnected &&
      previousView.current === 'student' &&
      query.view === 'notebook' &&
      window.location.search === origin.search
    ) {
      origin.trigger.focus({ preventScroll: true })
      window.scrollTo(0, origin.top)
    }
    previousView.current = query.view
  }, [query.view])
  const openStudent = useCallback(
    (studentId: string, trigger: HTMLElement) => {
      listOrigin.current = { trigger, top: window.scrollY, search: window.location.search }
      openChildView({ view: 'student', student: studentId, courseView: '', tab: query.tab })
    },
    [query.tab],
  )
  const fromCourse = query.courseView === 'students' || query.courseView === 'points'
  const studentParentTab = query.explicitTab ?? 'roster'
  const studentBackLabel = fromCourse
    ? query.courseView === 'points'
      ? language === 'ar'
        ? 'العودة إلى النقاط'
        : 'Back to points'
      : language === 'ar'
        ? '\u0627\u0644\u0639\u0648\u062f\u0629 \u0625\u0644\u0649 \u0627\u0644\u0637\u0644\u0627\u0628'
        : 'Back to students'
    : {
        dashboard:
          language === 'ar'
            ? '\u0627\u0644\u0639\u0648\u062f\u0629 \u0625\u0644\u0649 \u0627\u0644\u0631\u0626\u064a\u0633\u064a\u0629'
            : 'Back to dashboard',
        roster:
          language === 'ar'
            ? '\u0627\u0644\u0639\u0648\u062f\u0629 \u0625\u0644\u0649 \u0627\u0644\u0637\u0644\u0627\u0628'
            : 'Back to students',
        attendance:
          language === 'ar'
            ? '\u0627\u0644\u0639\u0648\u062f\u0629 \u0625\u0644\u0649 \u0627\u0644\u062d\u0636\u0648\u0631'
            : 'Back to attendance',
        summary:
          language === 'ar'
            ? '\u0627\u0644\u0639\u0648\u062f\u0629 \u0625\u0644\u0649 \u0627\u0644\u0645\u0644\u062e\u0635'
            : 'Back to summary',
      }[studentParentTab]

  const returnToList = () => {
    returnToParent({
      view: fromCourse ? 'courses' : 'notebook',
      tab: fromCourse ? '' : studentParentTab,
      student: '',
    })
  }
  const photoUserId = access.canRead && !cached && !ledger.offline ? userId : undefined
  const canCacheOffline = Boolean(access?.canRead && access.canWrite)
  const reviewChanges = query.view === 'changes' && canCacheOffline
  const fullRegister =
    administrator &&
    (query.view === 'notebook' || query.view === 'student') &&
    tab === 'roster' &&
    !query.course
  const inactiveStudents = !administrator && tab === 'roster' && query.studentScope === 'inactive'
  const includeInactive = fullRegister || (history && administrator) || inactiveStudents
  const baseProjection = useMemo(() => projectEvents(ledger.events), [ledger.events])
  const historyPage = ledger.focus?.kind === 'history' ? ledger.focus : undefined
  const { isConfirmedEvent } = ledger
  const selectedCourse = ledger.courses.find((course) => course.id === query.course)
  const pointsEnabled = selectedCourse?.pointsEnabled !== false
  const disabledNotebookPoints =
    !pointsEnabled && (query.view === 'points' || query.view === 'homework')
  const disabledCourseSection =
    !pointsEnabled &&
    administrator &&
    query.view === 'courses' &&
    (query.courseView === 'points' || query.courseView === 'memorization')
  const disabledPointsProfile =
    !pointsEnabled && query.view === 'student' && query.courseView === 'points'
  const disabledCourseMemorization =
    !pointsEnabled &&
    (query.view === 'memorization' || query.view === 'record-pages') &&
    query.courseView === 'memorization'
  useEffect(() => {
    if (!ledger.loaded) return
    if (disabledNotebookPoints)
      setQuery({
        view: 'notebook',
        tab: 'attendance',
        courseView: '',
        pointsView: '',
        pointsAction: '',
        student: '',
      })
    else if (disabledCourseSection) setQuery({ courseView: 'students', student: '' })
    else if (disabledPointsProfile) setQuery({ courseView: 'students' })
    else if (disabledCourseMemorization) setQuery({ courseView: '' })
  }, [
    ledger.loaded,
    disabledNotebookPoints,
    disabledCourseSection,
    disabledPointsProfile,
    disabledCourseMemorization,
  ])
  const dawnAttendance =
    attendancePage &&
    (query.view === 'notebook' || qrAttendance) &&
    selectedCourse?.name === dawnCourseName
  const closedCourse = selectedCourse?.open === false ? selectedCourse : undefined
  const selectedEnrollments = useMemo(
    () => ledger.enrollments.filter((entry) => entry.courseId === query.course),
    [ledger.enrollments, query.course],
  )
  const activeEnrollments = useMemo(
    () => selectedEnrollments.filter((entry) => entry.active),
    [selectedEnrollments],
  )
  const canEnrollFromAttendance =
    administrator &&
    access.role === 'administrator' &&
    access.canWrite &&
    query.view === 'notebook' &&
    tab === 'attendance' &&
    !cached &&
    !ledger.offline &&
    selectedCourse?.open === true
  const savedEnrollmentIds = useMemo(
    () =>
      new Set(
        activeEnrollments.filter((entry) => !entry.provisional).map((entry) => entry.studentId),
      ),
    [activeEnrollments],
  )
  const unenrolledStudents = useMemo(
    () =>
      canEnrollFromAttendance
        ? ledger.roster.filter(
            (student) =>
              student.active && !student.deleted && !savedEnrollmentIds.has(student.studentId),
          )
        : undefined,
    [canEnrollFromAttendance, ledger.roster, savedEnrollmentIds],
  )
  const scopedProjection = useMemo(() => {
    const selectedIds = new Set(selectedEnrollments.map((entry) => entry.id))
    const byId = new Map(baseProjection.events.map((event) => [event.id, event]))
    const events = baseProjection.events.filter((event) => {
      if (historyPage) {
        // The server already scoped these rows, including corrections for
        // earlier pages. Local additions have no sequence below a cursor.
        if (isConfirmedEvent(event.id)) return true
        if (query.before) return false
        if (event.payload.kind === 'reversal') return isConfirmedEvent(event.payload.targetId)
        if (query.student && event.payload.studentId !== query.student) return false
      }
      const target = event.payload.kind === 'reversal' ? byId.get(event.payload.targetId) : event
      return (
        !target ||
        target.payload.kind !== 'attendance' ||
        (query.course
          ? !!target.payload.enrollmentId && selectedIds.has(target.payload.enrollmentId)
          : !target.payload.enrollmentId)
      )
    })
    if (!historyPage) return projectEvents(events)
    // An older page may contain a target without the newer correction.
    // Keep its Undo action disabled even on a saved page from before the edit.
    return {
      ...baseProjection,
      events,
      reversed: new Set([...historyPage.reversedIds, ...baseProjection.reversed]),
      invalidReversals: 0,
    }
  }, [
    baseProjection,
    historyPage,
    isConfirmedEvent,
    selectedEnrollments,
    query.before,
    query.course,
    query.student,
  ])
  const courseStudents = useMemo(() => {
    const activeStudents = new Set(activeEnrollments.map((entry) => entry.studentId))
    const enrolledStudents = new Set(selectedEnrollments.map((entry) => entry.studentId))
    const courseGroups = new Map(
      activeEnrollments
        .filter((e) => !e.provisional && e.groupId)
        .map((e) => [e.studentId, e.groupName ?? '']),
    )
    return ledger.roster
      .filter((student) => {
        if (student.deleted && !history) return false
        if (inactiveStudents && student.active) return false
        if (!query.course) return includeInactive || student.active
        if (tab === 'dashboard' || tab === 'attendance' || (tab === 'roster' && !inactiveStudents))
          return student.active && activeStudents.has(student.studentId)
        return (
          (administrator || includeInactive || student.active) &&
          enrolledStudents.has(student.studentId)
        )
      })
      .map((student) => ({ ...student, groupName: courseGroups.get(student.studentId) ?? '' }))
  }, [
    activeEnrollments,
    selectedEnrollments,
    ledger.roster,
    history,
    inactiveStudents,
    query.course,
    includeInactive,
    tab,
    administrator,
  ])
  const scopedStudents = useMemo(
    () =>
      courseStudents.filter(
        (student) =>
          administrator ||
          inactiveStudents ||
          query.studentScope === 'all' ||
          student.teacherId === undefined ||
          student.teacherId === access.id,
      ),
    [courseStudents, administrator, inactiveStudents, query.studentScope, access.id],
  )
  const searchBeyondGroup =
    !administrator && (tab === 'roster' || tab === 'attendance') && !!query.q.trim()
  const projectedStudents = searchBeyondGroup ? courseStudents : scopedStudents
  // A register search can include students outside the selected teacher's
  // group. Compute the counts once for the searchable roster, so the first
  // keystroke doesn't rebuild every attendance session in the course.
  const attendanceScope = tab === 'roster' ? courseStudents : projectedStudents
  const attendance = useMemo(() => {
    // Keep write versions, corrections and history tied to real events. Only
    // expand the dates and memberships needed by the current read.
    if (query.view === 'student') {
      return effectiveAttendance(
        baseProjection.attendance,
        ledger.enrollments,
        ledger.roster.filter((student) => student.studentId === query.student),
        ledger.focus?.kind === 'student' ? ledger.focus.sessionDates : undefined,
      )
    }
    const addingPoints = query.view === 'points' && query.pointsAction === 'add'
    if (query.view !== 'notebook' && !addingPoints) return []
    if (!addingPoints && tab === 'roster') {
      const projection = query.course ? scopedProjection : baseProjection
      const records =
        ledger.focus?.kind === 'summary' || ledger.focus?.kind === 'register'
          ? summaryAttendance(ledger.focus.summary, projection.attendanceVersions)
          : projection.attendance
      return effectiveAttendance(
        records,
        query.course ? selectedEnrollments : ledger.enrollments,
        attendanceScope,
      )
    }
    if (!addingPoints && tab !== 'dashboard' && tab !== 'attendance') return []
    const records = scopedProjection.attendance
    return effectiveAttendance(
      recentAttendance(records, query.date),
      selectedEnrollments,
      addingPoints ? courseStudents : attendanceScope,
    )
  }, [
    courseStudents,
    query.pointsAction,
    query.view,
    query.student,
    query.course,
    query.date,
    tab,
    baseProjection,
    scopedProjection,
    ledger.focus,
    ledger.enrollments,
    ledger.roster,
    selectedEnrollments,
    attendanceScope,
  ])
  const projected = {
    ...scopedProjection,
    isConfirmedEvent,
    students: projectedStudents,
    effectiveAttendance: attendance,
  }
  const rosterStudents = useMemo(() => {
    if (!administrator || tab !== 'roster' || query.course || query.rosterStudentStatus === 'all')
      return scopedStudents
    if (query.rosterStudentStatus === 'duplicates') return possibleDuplicateStudents(scopedStudents)
    return scopedStudents.filter(
      (student) => student.active === (query.rosterStudentStatus === 'active'),
    )
  }, [administrator, tab, query.course, query.rosterStudentStatus, scopedStudents])
  const rosterStudentCount = rosterStudents.length
  const scopePicker = !administrator && query.view === 'notebook' && (
    <TeacherStudentScope
      value={query.studentScope}
      includeInactive={tab === 'roster'}
      studentCount={rosterStudentCount}
      onChange={(studentScope) =>
        setQuery({
          studentScope,
          q: '',
          group: '',
          student: '',
        })
      }
    />
  )
  const groups = [
    ...new Set(projected.students.map((student) => student.groupName ?? '').filter(Boolean)),
  ].sort()
  // A profile's student ID identifies the child page. Applying it as a
  // roster filter would remove the original rows and lose the Back target.
  const listStudent =
    tab === 'attendance' || (tab === 'roster' && query.view === 'student') ? '' : query.student
  const listGroup = tab === 'attendance' || !query.course ? '' : query.group
  const listText = tab === 'attendance' || tab === 'roster' ? '' : query.q
  const listStudents = tab === 'roster' && administrator ? rosterStudents : projectedStudents
  const students = useMemo(
    () =>
      listStudents.filter(
        (student) =>
          (includeInactive || query.all || student.active) &&
          (!listStudent || student.studentId === listStudent) &&
          (!listGroup || student.groupName === listGroup) &&
          (!listText ||
            matchesStudentName(
              studentDisplayName(student),
              listText,
              student.firstName,
              student.lastName,
            )),
      ),
    [listStudents, includeInactive, query.all, listStudent, listGroup, listText],
  )
  const searchScope = JSON.stringify([userId, access.id, access.role, tab, query.course])
  const searchReady = ledger.loaded && !ledger.invalidSnapshot && !ledger.offlineExpired
  const attendanceStudents = useMemo(
    () =>
      canEnrollFromAttendance
        ? students.filter((student) => savedEnrollmentIds.has(student.studentId))
        : students,
    [canEnrollFromAttendance, students, savedEnrollmentIds],
  )
  const visibleIds = new Set(attendanceStudents.map((student) => student.studentId))
  const presentToday = attendance.filter(
    ({ value }) =>
      value.date === query.date && value.status === 'present' && visibleIds.has(value.studentId),
  ).length
  const disabled =
    (ledger.busy && !ledger.offline) ||
    !!ledger.pending.length ||
    !!ledger.storageBlocked ||
    !ledger.loaded ||
    !access.canWrite ||
    ledger.invalidSnapshot ||
    ledger.offlineExpired ||
    (ledger.offline && !ledger.offlinePrepared)
  const { pendingMarks, markAttendance, enrollPresent, enrollmentStatus, unsettled } =
    useWorkspaceAttendance({
      userId,
      courseId: query.course,
      courseScope: query.courseScope,
      date: query.date,
      disabled,
      unenrolledStudents,
      activeEnrollments,
      attendanceVersions: scopedProjection.attendanceVersions,
      save: ledger.save,
      refreshAfterWrite: ledger.refreshAfterWrite,
    })
  const studentPendingMark = pendingMarks?.[query.student]
  const showToast = useWorkspaceToast()
  const lastNotifiedError = useRef('')
  const homeworkMain = useRef<HTMLElement>(null)
  const requestFailed = ledger.error === 'The request failed. Please try again.'
  const loadedError = ledger.loaded && preference.ready && requestFailed ? ledger.error : ''
  useEffect(() => {
    if (loadedError === lastNotifiedError.current) return
    lastNotifiedError.current = loadedError
    if (loadedError) {
      showToast({ kind: 'error', message: errorMessage(loadedError), maxDuration: 4000 })
    }
  }, [loadedError, errorMessage, showToast])
  if (ledger.offlineExpired)
    return (
      <main id="main-content" tabIndex={-1} className="workspace-auth space-y-3">
        <p role="alert">{t('Offline access expired. Connect and sign in again.')}</p>
        <button className="secondary" onClick={leave}>
          {t('Sign out')}
        </button>
      </main>
    )
  const switchingSection =
    !reviewChanges &&
    (!ledger.loaded ||
      (!preference.ready && !previewDefault) ||
      (!administrator && ledger.courses.length > 0 && !selectedCourse))
  if (
    !switchingSection &&
    (disabledNotebookPoints ||
      disabledCourseSection ||
      disabledPointsProfile ||
      disabledCourseMemorization)
  )
    return <WorkspaceLoading message={t('Loading records…')} />
  const showCourseSwitcher =
    query.view === 'notebook' ||
    query.view === 'student' ||
    query.view === 'points' ||
    settingsHistory
  const memorizationView = query.view === 'memorization' || query.view === 'record-pages'
  const teacherHome = !administrator && access.role === 'teacher'
  // Keep the search and focus target mounted while a teacher views a profile from Home.
  const showDashboard =
    tab === 'dashboard' &&
    (query.view === 'notebook' ||
      (teacherHome && query.view === 'student' && query.explicitTab === 'dashboard'))
  const fromCourseMemorization = query.courseView === 'memorization'
  const memorizationBack = {
    label:
      query.view === 'record-pages'
        ? language === 'ar'
          ? 'العودة إلى الحفظ'
          : 'Back to memorization'
        : fromCourseMemorization
          ? language === 'ar'
            ? 'العودة إلى حفظ الدورة'
            : 'Back to course memorization'
          : language === 'ar'
            ? 'العودة إلى معلومات الطالب'
            : 'Back to student information',
    onClick: () =>
      returnToParent(
        query.view === 'record-pages'
          ? { view: 'memorization' }
          : fromCourseMemorization
            ? { view: 'courses', student: '' }
            : { view: 'student' },
      ),
  }
  const changesBack = {
    label: language === 'ar' ? 'رجوع' : 'Back',
    onClick: () => returnToParent({ view: 'notebook' }),
  }
  const pointsBack =
    query.view === 'points' && query.pointsAction === 'add'
      ? {
          label: language === 'ar' ? 'العودة إلى سجلات النقاط' : 'Back to points records',
          onClick: () =>
            returnToParent({ view: 'points', pointsView: query.pointsView, pointsAction: '' }),
        }
      : undefined
  const groupChild =
    query.courseView === 'group-assignments' ||
    (query.courseView === 'groups' && query.rosterGroupView !== 'list')
  const groupAction =
    query.courseView === 'groups' &&
    ['transfer', 'remove', 'teacher'].includes(query.rosterGroupView)
  const settingsBack = backToSettings(language === 'ar')
  const back = memorizationView
    ? memorizationBack
    : query.view === 'student'
      ? { label: studentBackLabel, onClick: returnToList }
      : reviewChanges
        ? changesBack
        : administrator && query.view === 'courses' && query.courseView
          ? selectedCourse && groupChild
            ? {
                label: groupAction
                  ? language === 'ar'
                    ? 'العودة إلى المجموعة'
                    : 'Back to group'
                  : language === 'ar'
                    ? 'العودة إلى المجموعات'
                    : 'Back to groups',
                onClick: () =>
                  returnToParent({
                    courseView: 'groups',
                    rosterGroupView: groupAction ? 'group' : '',
                    rosterGroup: groupAction ? query.rosterGroup : '',
                  }),
              }
            : courseListBack(language === 'ar', {
                clearStudentFilters:
                  !selectedCourse || query.courseView === 'create' || query.courseView === 'edit',
              })
          : settingsHistory || (administrator && query.view === 'courses')
            ? settingsBack
            : pointsBack
  // An empty default writes course=none, an explicit opt-out. Leave the URL
  // implicit while the notebook is still resolving the user's course.
  const navigation = (
    <WorkspaceNavigation
      back={back}
      defaultCourse={
        switchingSection
          ? undefined
          : previewDefault
            ? preference.entryCourse
            : preference.defaultCourse
      }
      personalDefault={preference.personalDefault}
      courses={
        showCourseSwitcher && ((administrator && !switchingSection) || ledger.courses.length > 0)
          ? ledger.courses
              .filter((course) => query.view !== 'points' || course.pointsEnabled !== false)
              .map((course) => ({ id: course.id, name: course.name, closed: !course.open }))
          : undefined
      }
      noCourses={!administrator && ledger.loaded && !ledger.courses.length}
      currentCourse={query.courseScope}
      chooseDefault={showCourseSwitcher ? preference.chooseDefault : undefined}
      courseName={selectedCourse?.name}
      pointsEnabled={pointsEnabled}
      workspaceRole={administrator ? 'administrator' : 'teacher'}
      offline={ledger.offline || cached?.offline}
      profile={
        canCacheOffline && ledger.offlinePendingCount > 0
          ? {
              ...profile,
              openChanges: () => {
                if (reviewChanges) return
                openStaffChanges()
              },
            }
          : profile
      }
      leave={leave}
      disabled={ledger.busy}
      deferUpdate={unsettled || !!cached || switchingSection}
      contentReady={!switchingSection || !!ledger.error || ledger.offline}
    />
  )
  const needsConnection = ['profile', 'invitation-message', 'telegram'].includes(query.view)
  if (switchingSection)
    return (
      <div className="workspace">
        {navigation}
        <main id="main-content" tabIndex={-1} className="workspace-main">
          {ledger.error || ledger.savedSessions.length || ledger.offlinePendingCount ? (
            <NotebookRecovery
              back={back}
              retry={ledger.error ? () => void refresh() : undefined}
              pending={canCacheOffline && ledger.offlinePendingCount > 0}
              invalid={ledger.invalidSnapshot}
            />
          ) : (
            <p role="status">{t('Loading records…')}</p>
          )}
        </main>
      </div>
    )
  if (
    (!administrator && !ledger.courses.length && !reviewChanges) ||
    (query.view === 'points' && !preference.pointsCourse)
  )
    return (
      <div className="workspace">
        {navigation}
        <main id="main-content" className="workspace-main" tabIndex={-1}>
          <section className="panel">
            <p role="status">
              {language === 'ar' ? 'لا توجد دورات متاحة حالياً.' : 'No courses available yet.'}
            </p>
            <button className="secondary" disabled={ledger.busy} onClick={() => void refresh()}>
              {t('Refresh')}
            </button>
          </section>
        </main>
      </div>
    )
  const offlineNotice = ledger.offline && (
    <div
      role="status"
      className="mb-4 flex flex-wrap items-center gap-3 rounded-lg bg-amber-50 p-3 text-amber-900"
    >
      <span>
        {language === 'ar' ? '\u063a\u064a\u0631 \u0645\u062a\u0635\u0644' : 'Offline'}
        {ledger.offlinePendingCount > 0
          ? ` \u00b7 ${ledger.offlinePendingCount} ${language === 'ar' ? '\u062a\u063a\u064a\u064a\u0631\u0627\u062a \u0645\u0639\u0644\u0642\u0629' : 'pending changes'}`
          : ''}
      </span>
      <button className="secondary" disabled={ledger.busy} onClick={() => void refresh()}>
        {t('Try again')}
      </button>
      {ledger.offlinePendingCount > 0 && (
        <button className="secondary" onClick={openStaffChanges}>
          {language === 'ar' ? '\u062a\u063a\u064a\u064a\u0631\u0627\u062a\u064a' : 'My changes'}
        </button>
      )}
    </div>
  )
  if ((ledger.offline || cached) && needsConnection)
    return (
      <div className="workspace">
        {navigation}
        <main id="main-content" tabIndex={-1} className="workspace-main">
          {offlineNotice}
          <p>
            {language === 'ar'
              ? `اتصل ب${courseNameAr} لفتح هذه الصفحة.`
              : `Connect to the ${courseNameEn} to open this page.`}
          </p>
        </main>
      </div>
    )
  if (reviewChanges)
    return (
      <div className="workspace">
        {navigation}
        <main id="main-content" tabIndex={-1} className="workspace-main">
          <OfflineAttendance
            userId={neon.userId}
            syncChanges={refresh}
            syncing={ledger.busy}
            offline={ledger.offline}
            back={changesBack}
          />
        </main>
      </div>
    )
  if (query.view === 'homework')
    return (
      <div className="workspace assistant-workspace">
        {navigation}
        <main ref={homeworkMain} id="main-content" tabIndex={-1} className="workspace-main">
          <StaffHomework
            assistantHost={homeworkMain}
            userId={neon.userId}
            course={query.course}
            administrator={administrator}
            canWrite={neon.teacher.canWrite}
            offline={ledger.offline || !!cached}
          />
        </main>
      </div>
    )
  if (query.view === 'points')
    return (
      <div className="workspace">
        {navigation}
        <main id="main-content" tabIndex={-1} className="workspace-main">
          {offlineNotice}
          <Points
            offline={ledger.offline || !!cached}
            attendance={attendance}
            enrollments={ledger.enrollments}
            roster={ledger.roster}
            searchScope={JSON.stringify([
              userId,
              access.id,
              access.role,
              'attendance',
              preference.pointsCourse,
            ])}
            userId={userId}
            canWrite={access.canWrite}
            course={preference.pointsCourse}
            back={pointsBack}
            teacherId={administrator ? undefined : access.id}
            administrator={administrator ? access : undefined}
          />
        </main>
      </div>
    )
  if (memorizationView) {
    const student = ledger.roster.find((entry) => entry.studentId === query.student)
    return (
      <div className="workspace">
        {navigation}
        <main id="main-content" tabIndex={-1} className="workspace-main">
          {student ? (
            <StudentMemorization
              key={student.studentId + query.course}
              studentId={student.studentId}
              studentName={studentDisplayName(student)}
              userId={userId}
              courseId={query.course}
              administrator={administrator}
              preselectCourse={!administrator || fromCourseMemorization}
              canWrite={student.active && access.canWrite}
              mode={query.view === 'record-pages' ? 'record' : 'list'}
              onRecord={() => openChildView({ view: 'record-pages' })}
              onBack={memorizationBack.onClick}
            />
          ) : (
            <p role="status">{language === 'ar' ? 'الطالب غير متاح' : 'Student unavailable'}</p>
          )}
        </main>
      </div>
    )
  }
  return (
    <div className="workspace">
      {navigation}
      {attendanceDateDialog}
      <main
        id="main-content"
        tabIndex={-1}
        className={dawnAttendance ? 'workspace-main workspace-dawn-attendance' : 'workspace-main'}
      >
        {offlineNotice}
        {settingsHistory && (
          <WorkspacePageHeader
            title={t('History & corrections')}
            parent={<WorkspaceBackButton {...settingsBack} />}
          />
        )}
        {courseHistory && selectedCourse && (
          <CoursePageHeader course={selectedCourse} ar={language === 'ar'} current="history" />
        )}
        {tab === 'dashboard' && query.view !== 'courses' && query.view !== 'student' && (
          <WorkspacePageHeader
            title={t('Attendance & notes')}
            actions={
              scopePicker ? (
                <>
                  {scopePicker}
                  {teacherHome && <Walkthrough audience="teacher" userId={userId} />}
                </>
              ) : (
                <div className="workspace-count">
                  <strong>{rosterStudentCount}</strong>
                  <span>{t('Students')}</span>
                </div>
              )
            }
          />
        )}
        {(query.view !== 'courses' || courseHistory) && query.course && closedCourse && (
          <p className="workspace-course-closed" role="status">
            <strong dir="auto">{closedCourse.name}</strong>{' '}
            {language === 'ar'
              ? 'الدورة مغلقة. لا يمكن تسجيل حضور جديد.'
              : 'This course is closed. New attendance is disabled.'}
          </p>
        )}
        <div
          data-teacher-roster={tab === 'roster' && !administrator && query.view === 'notebook'}
          className={`workspace-course-filters flex flex-wrap items-end gap-3 ${tab === 'roster' ? 'mb-3' : 'mb-6'}`}
          hidden={
            tab === 'dashboard' ||
            tab === 'attendance' ||
            tab === 'summary' ||
            (query.view === 'courses' && (!courseHistory || !selectedCourse)) ||
            query.view === 'student'
          }
        >
          {tab === 'roster' && language === 'en' && scopePicker}
          <div className="workspace-course-filter-fields flex min-w-0 grow basis-64 items-end gap-3">
            <label className="flex-1">
              <span className={tab === 'roster' ? 'sr-only' : undefined}>
                {t('Find a student')}
              </span>
              <input
                type="search"
                value={query.q}
                onChange={(event) => setQuery({ q: event.target.value })}
                dir="auto"
                enterKeyHint="search"
                placeholder={
                  tab === 'roster'
                    ? language === 'ar'
                      ? 'الاسم، المجموعة أو الهاتف'
                      : 'Name, group or phone'
                    : t('Name / اسم الطالب')
                }
              />
            </label>
            {tab === 'roster' && language === 'ar' && compactFilters && scopePicker}
            {query.course && (
              <label className="max-w-[45%]">
                <span className={tab === 'roster' ? 'sr-only' : undefined}>{t('Group')}</span>
                <select
                  value={query.group}
                  onChange={(event) => setQuery({ group: event.target.value })}
                >
                  <option value="">{t('All groups')}</option>
                  {groups.map((group) => (
                    <option key={group} value={group}>
                      {group}
                    </option>
                  ))}
                </select>
              </label>
            )}
            <button
              className="icon-button shrink-0"
              aria-label={t('Refresh')}
              title={t('Refresh')}
              disabled={ledger.busy}
              onClick={() => {
                ledger.refreshPhotos()
                void ledger.refresh()
              }}
            >
              <RefreshCw size={20} strokeWidth={1.6} aria-hidden="true" focusable="false" />
            </button>
          </div>
          {tab === 'roster' && language === 'ar' && !compactFilters && scopePicker}
          {administrator && query.view === 'notebook' && tab === 'roster' && !query.course && (
            <label>
              {language === 'ar' ? 'حالة الطلاب' : 'Student status'}
              <select
                value={query.rosterStudentStatus}
                onChange={(event) => {
                  const status = rosterStudentStatusSchema.parse(event.target.value)
                  setQuery({ rosterStudentStatus: status === 'active' ? '' : status })
                }}
              >
                <option value="active">
                  {language === 'ar' ? 'الطلاب النشطون' : 'Active students'}
                </option>
                <option value="inactive">
                  {language === 'ar' ? 'الطلاب غير النشطين' : 'Inactive students'}
                </option>
                <option value="all">{language === 'ar' ? 'جميع الطلاب' : 'All students'}</option>
                <option value="duplicates">
                  {language === 'ar' ? 'تكرار محتمل' : 'Possible duplicates'}
                </option>
              </select>
            </label>
          )}
          {query.student && (
            <button className="secondary" onClick={() => setQuery({ student: '' })}>
              {t('All my students')}
            </button>
          )}
        </div>
        {ledger.storageBlocked && (
          <p role="alert" className="mb-4 rounded-lg bg-red-50 p-4 text-red-800">
            {errorMessage(ledger.storageBlocked)}
          </p>
        )}
        {ledger.error && !requestFailed && (
          <p role="alert" className="mb-4 rounded-lg bg-red-50 p-4 text-red-800">
            {errorMessage(ledger.error)}
          </p>
        )}
        {projected.conflicts > 0 && (
          <p role="alert" className="workspace-ledger-warning mb-4 text-red-800">
            {language === 'ar'
              ? `تم اكتشاف ${projected.conflicts} معرّفات مكررة متعارضة. اطلب من المسؤول فحص الجدول.`
              : `${projected.conflicts} conflicting duplicate IDs detected. Ask the manager to inspect the records.`}
          </p>
        )}
        {(ledger.invalid > 0 || projected.invalidReversals > 0) && (
          <p role="status" className="workspace-ledger-warning mb-4 text-amber-800">
            {language === 'ar'
              ? `تم تجاوز ${ledger.invalid} صفوف غير صالحة و${projected.invalidReversals} تصحيحات غير صالحة. اطلب من المسؤول فحص الجدول.`
              : `${ledger.invalid} invalid rows and ${projected.invalidReversals} invalid corrections were skipped. Ask the manager to inspect the records.`}
          </p>
        )}
        {ledger.pending.length > 0 && (
          <div className="panel mb-4 space-y-3">
            <h2 className="font-semibold">
              {language === 'ar'
                ? `${ledger.pending.length} سجلات بانتظار التأكيد`
                : `${ledger.pending.length} records awaiting confirmation`}
            </h2>
            <p className="muted">
              {t('Retry reuses the original IDs, so each record is counted once.')}
            </p>
            <div className="flex flex-wrap gap-3">
              <button
                disabled={ledger.busy || !!ledger.storageBlocked || !neon.teacher.canWrite}
                className="primary"
                onClick={() => void ledger.retry()}
              >
                {t('Retry pending batch')}
              </button>
              <button
                disabled={ledger.busy}
                className="secondary"
                onClick={() => void ledger.discard()}
              >
                {t('Discard pending retry')}
              </button>
            </div>
          </div>
        )}
        {query.view === 'courses' && administrator && (!courseHistory || !selectedCourse) && (
          <Courses
            canWrite={access.canWrite}
            cached={
              cached ??
              (ledger.offline ? { offline: true, reconnect: () => void refresh() } : undefined)
            }
            userId={neon.userId}
            courses={ledger.courses}
            enrollments={ledger.enrollments}
            refreshAfterWrite={ledger.refreshAfterWrite}
            personalDefault={preference.personalDefault}
            chooseDefault={preference.chooseDefault}
          />
        )}
        {query.view === 'student' && (
          <StudentDetails
            key={query.student}
            student={ledger.roster.find((student) => student.studentId === query.student)}
            projected={baseProjection}
            allAttendance={attendance}
            courses={ledger.courses}
            enrollments={ledger.enrollments}
            courseId={query.course}
            refresh={ledger.refresh}
            busy={ledger.busy}
            canWrite={
              !disabled &&
              !!ledger.roster.find((student) => student.studentId === query.student)?.active
            }
            offline={ledger.offline}
            save={ledger.save}
            saveStudentProfile={ledger.saveStudentProfile}
            date={query.date}
            attendanceStatus={
              studentPendingMark
                ? studentPendingMark.status
                : (scopedProjection.attendance.find(
                    ({ value }) => value.studentId === query.student && value.date === query.date,
                  )?.value.status ?? null)
            }
            canMarkAttendance={
              access.canWrite &&
              !!selectedCourse?.open &&
              !!ledger.roster.find((student) => student.studentId === query.student)?.active &&
              activeEnrollments.some((entry) => entry.studentId === query.student)
            }
            canEditAttendance={access.canWrite}
            attendanceDisabled={disabled}
            onMarkAttendance={(studentId, status) =>
              confirmDate(() => void markAttendance(studentId, status))
            }
            administrator={administrator}
            photoUserId={photoUserId}
            canEditPhoto={administrator && access.role === 'administrator' && access.canWrite}
            flagsUserId={
              administrator &&
              access.role === 'administrator' &&
              access.canRead &&
              !cached &&
              !ledger.offline
                ? userId
                : undefined
            }
            userId={userId}
            onBack={returnToList}
            backLabel={studentBackLabel}
          />
        )}
        <div
          hidden={
            (query.view === 'courses' && !courseHistory) ||
            query.view === 'student' ||
            (courseHistory && !selectedCourse)
          }
          className={tab === 'attendance' && !qrAttendance ? 'workspace-content' : ''}
        >
          {attendancePage && (
            <StudentScopeRow scope={scopePicker}>
              <WorkspaceSections
                className="attendance-sections"
                label={
                  language === 'ar'
                    ? '\u0635\u0641\u062d\u0627\u062a \u0627\u0644\u062d\u0636\u0648\u0631'
                    : 'Attendance pages'
                }
              >
                <button
                  type="button"
                  aria-current={tab === 'attendance' && !qrAttendance ? 'page' : undefined}
                  onClick={() => {
                    if (tab !== 'attendance' || qrAttendance)
                      returnToParent({ view: 'notebook', tab: 'attendance' })
                  }}
                >
                  {language === 'ar' ? '\u0627\u0644\u062c\u0644\u0633\u0629' : 'Session'}
                </button>
                <button
                  type="button"
                  aria-label={t('Summary')}
                  aria-current={tab === 'summary' ? 'page' : undefined}
                  onClick={() => {
                    if (qrAttendance) replaceWorkspaceView({ view: 'notebook', tab: 'summary' })
                    else if (tab !== 'summary') openChildView({ view: 'notebook', tab: 'summary' })
                  }}
                >
                  <span className="attendance-summary-full">
                    {language === 'ar' ? 'ملخص الدورة' : 'Course summary'}
                  </span>
                  <span className="attendance-summary-short">{t('Summary')}</span>
                </button>
                {!disabled && !ledger.offline && (
                  <a
                    href={queryHref({ view: 'qr-scanner', tab: 'attendance' })}
                    aria-current={qrAttendance ? 'page' : undefined}
                    onClick={(event) => {
                      if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return
                      event.preventDefault()
                      if (tab === 'summary')
                        replaceWorkspaceView({ view: 'qr-scanner', tab: 'attendance' })
                      else if (!qrAttendance)
                        openChildView({ view: 'qr-scanner', tab: 'attendance' })
                    }}
                  >
                    QR
                  </a>
                )}
              </WorkspaceSections>
            </StudentScopeRow>
          )}
          <fieldset
            disabled={disabled && (tab === 'roster' || tab === 'history')}
            className="min-w-0"
          >
            {showDashboard && (
              <NotebookDashboard
                projected={{ students: projectedStudents, attendance }}
                date={query.date}
                teacherActions={
                  teacherHome
                    ? {
                        userId,
                        teacherId: access.id,
                        courseId: query.course,
                        courseName: selectedCourse?.name ?? '',
                        pointsEnabled,
                        enrollments: selectedCourse?.open ? activeEnrollments : [],
                        canWrite: !disabled && neon.teacher.canWrite,
                        offline: ledger.offline || !!cached,
                        save: ledger.save,
                      }
                    : undefined
                }
                canAdd={administrator && access.canWrite}
                canRecord={!disabled && selectedCourse?.open === true}
                onStudent={openStudent}
                onAttendance={() =>
                  navigateNotebook('attendance', query.courseScope || '', {
                    student: '',
                    q: '',
                    group: '',
                    attendanceRecords: '',
                    unmarked: '',
                  })
                }
                onAdd={() =>
                  openChildView({ view: 'add-student', course: '', courseView: '', student: '' })
                }
              />
            )}
            {qrAttendance &&
              selectedCourse?.open &&
              (disabled || ledger.offline || cached ? (
                <ScannerUnavailable />
              ) : (
                <Suspense
                  fallback={
                    <p role="status" className="panel">
                      {t('Loading records…')}
                    </p>
                  }
                >
                  <QrScanner
                    key={`${userId}:${selectedCourse.id}:${query.date}:${administrator}`}
                    userId={userId}
                    administrator={administrator}
                    courseId={selectedCourse.id}
                    courseName={selectedCourse.name}
                    date={query.date}
                    confirmDate={confirmDate}
                  />
                </Suspense>
              ))}
            {tab === 'attendance' && (!query.course || closedCourse) && (
              <section className="panel">
                <h1 className="sr-only">{t('Attendance')}</h1>
                <p>
                  {language === 'ar'
                    ? '\u0627\u062e\u062a\u0631 \u062f\u0648\u0631\u0629 \u0645\u0641\u062a\u0648\u062d\u0629 \u0644\u062a\u0633\u062c\u064a\u0644 \u0627\u0644\u062d\u0636\u0648\u0631.'
                    : 'Choose an open course to take attendance.'}
                </p>
                <button
                  className="primary mt-4"
                  onClick={() =>
                    neon.teacher.role === 'administrator' && !ledger.offline
                      ? navigateWorkspaceTab({ view: 'courses', courseView: '', q: '', tab: '' })
                      : navigateNotebook('dashboard', preference.defaultCourse)
                  }
                >
                  {neon.teacher.role === 'administrator' && !ledger.offline
                    ? language === 'ar'
                      ? '\u0627\u0644\u062f\u0648\u0631\u0627\u062a'
                      : 'Go to courses'
                    : language === 'ar'
                      ? '\u0644\u0648\u062d\u0629 \u0627\u0644\u0631\u0626\u064a\u0633\u064a\u0629'
                      : 'Dashboard'}
                </button>
              </section>
            )}
            {tab === 'attendance' && !qrAttendance && query.course && !closedCourse && (
              <AttendanceView
                key={`${query.date}:${query.course}`}
                searchScope={searchScope}
                searchReady={searchReady}
                pendingMarks={pendingMarks ?? {}}
                onMark={markAttendance}
                confirmDate={confirmDate}
                enrollments={activeEnrollments}
                courseName={selectedCourse?.name}
                students={selectedCourse?.open ? attendanceStudents : []}
                enrollmentSearch={
                  unenrolledStudents && {
                    students: unenrolledStudents,
                    status: enrollmentStatus,
                    save: enrollPresent,
                  }
                }
                projected={projected}
                presentCountsByStudentId={
                  ledger.focus?.kind === 'session'
                    ? ledger.focus.presentCountsByStudentId
                    : undefined
                }
                disabled={disabled}
                saveError={
                  ledger.error || ledger.storageBlocked
                    ? errorMessage(ledger.error || ledger.storageBlocked)
                    : ''
                }
                date={query.date}
                save={ledger.save}
                canCorrect={administrator && access.canWrite}
                onOpenStudent={openStudent}
                onAddStudent={
                  administrator &&
                  query.view === 'notebook' &&
                  !disabled &&
                  selectedCourse?.open &&
                  query.date === attendanceToday()
                    ? () => {
                        if (query.date !== attendanceToday()) return
                        if (!query.explicitDate) setQuery({ date: query.date })
                        openChildView({
                          view: 'add-attendance-student',
                          tab: 'attendance',
                          course: selectedCourse.id,
                          courseView: '',
                          date: query.date,
                          student: '',
                        })
                      }
                    : undefined
                }
              />
            )}
            {tab === 'roster' && (
              <RosterView
                searchScope={searchScope}
                searchReady={searchReady}
                students={students}
                studentCount={rosterStudentCount}
                exportStudents={scopedStudents}
                selectedCourse={selectedCourse}
                courseSelected={!!query.course}
                courses={ledger.courses}
                allEnrollments={ledger.enrollments}
                attendance={attendance}
                onOpenStudent={openStudent}
                userId={userId}
                photoUserId={query.view === 'notebook' ? photoUserId : undefined}
                photoIds={ledger.photoIds}
                administrator={administrator}
                disabled={disabled}
                refresh={ledger.refreshAfterWrite}
              />
            )}
            {tab === 'summary' && (
              <Summary
                key={query.course}
                students={projected.students}
                projected={scopedProjection}
                summary={ledger.focus?.kind === 'summary' ? ledger.focus.summary : undefined}
                course={selectedCourse}
                enrollments={selectedCourse ? selectedEnrollments : []}
                onOpenStudent={openStudent}
                userId={userId}
                dawn={selectedCourse?.name === dawnCourseName}
                scope={
                  selectedCourse?.name ||
                  (language === 'ar' ? 'السجل السابق / بلا دورة' : 'Previous / no course')
                }
              />
            )}
            {tab === 'history' && (
              <History
                key={query.course}
                query={query}
                projected={projected}
                students={students}
                allStudents={projected.students}
                save={ledger.save}
                showHeading={courseHistory}
                page={historyPage}
              />
            )}
          </fieldset>
          {tab === 'attendance' && !qrAttendance && query.course && !closedCourse && (
            <aside className="workspace-context" aria-label={t('Summary')}>
              <section className="panel">
                <h2>{t('Summary')}</h2>
                <div className="workspace-metrics">
                  <div>
                    <strong>{attendanceStudents.filter((student) => student.active).length}</strong>
                    <span>{t('Students')}</span>
                  </div>
                  <div>
                    <strong>{presentToday}</strong>
                    <span>{language === 'ar' ? 'الحاضرون' : 'Present'}</span>
                  </div>
                </div>
              </section>
            </aside>
          )}
        </div>
      </main>
    </div>
  )
}
