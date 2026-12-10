import { courseNameAr, courseNameEn } from './brand/names'
import { DawnReport } from './DawnReport'
import { QrScanner } from './QrScanner'
import { StudentQrCard } from './StudentQrCard'
import { WorkspaceSections, WorkspaceSectionLinks } from './WorkspaceSections'
import { WorkspaceBackButton } from './WorkspaceBackButton'
import { Button } from '@base-ui/react/button'
import { DirectionProvider } from '@base-ui/react/direction-provider'
import { Toggle } from '@base-ui/react/toggle'
import { GroupedRoster } from './GroupedRoster'
import { RowActions } from './RowActions'
import { PhoneNumber } from './PhoneNumber'
import { courseContacts, downloadContacts } from './courseContacts'
import { downloadRosterCsv, downloadRosterExcel, rosterRows } from './rosterExport'
import { TableHeader, TableToolbar } from './DataTable'
import { useDataTable } from './useDataTable'
import {
  attendanceStudentName,
  matchesText,
  studentDisplayName,
  withNameQualifier,
} from './studentSearch'
import { createStudentSearch } from './rankedStudentSearch'
import { useStudentSearchLearning } from './useStudentSearchLearning'
import {
  ArrowRightLeft,
  BookOpen,
  Cake,
  ChevronRight,
  CircleCheck,
  CircleMinus,
  ClipboardCheck,
  Download,
  MapPin,
  Pencil,
  Phone,
  RefreshCw,
  StickyNote,
  UserRound,
  UserRoundPlus,
  UsersRound,
  X,
} from 'lucide-react'
import { useLanguage, type TranslationKey } from './useLanguage'
import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { attendanceExitDuration, AttendanceRows } from './AttendanceRows'
import {
  attendanceScopeKey,
  projectEvents,
  normalizeStatus,
  normalizedNoteTags,
  statuses,
  statusSchema,
  type Attendance,
  type LedgerEvent,
  type Payload,
  type Status,
} from '../shared/ledger'
import {
  courseListBack,
  navigateNotebook,
  openChildView,
  queryHref,
  returnToParent,
  setQuery,
  studentStatusSchema,
  today,
  useCoursePreference,
  useQueryState,
} from './queryState'
import { AttendanceChartExport } from './AttendanceChartExport'
import { SummaryInsights } from './SummaryInsights'
import { SummaryKpiStrip } from './SummaryKpiStrip'
import { attendanceHistogram } from '../shared/attendanceHistogram'
import type { NotebookSummary } from './notebookSummary'
import { courseAttendance } from '../shared/courseGrading'
import { NotebookDashboard } from './NotebookDashboard'
import { WorkspaceNavigation } from './WorkspaceNavigation'
import { CopyViewLink } from './CopyViewLink'
import { SettingsNavigation } from './SettingsNavigation'
import type { SaveStudentProfile } from './useLedger'
import { StaffReplicaProvider } from './StaffReplica'
import { openStaffChanges, useStaffReplica } from './staffReplicaContext'
import type { CachedAccess } from './offlineAccess'
import { AdminReplicaProvider } from './useRoleReplica'
import { GradeSyncNotice } from './gradeSyncNotice'
import { enrollAndMarkPresent, type EnrollPresentRequest, type NotebookFocus } from './neon'
import { useWorkspaceToast } from './useWorkspaceToast'
import { WorkspaceLoading } from './WorkspaceLoading'
import { AdminConsole, type NewStudentContext } from './AdminConsole'
import { InvitationMessageViewer } from './InvitationMessageViewer'
import { StudentAttendance } from './StudentAttendance'
import { StudentFlags } from './StudentFlags'
import { CoursePageHeader, Courses, dawnCourseName } from './Courses'
import dawnLantern from './assets/dawn-lantern.png'
import { WorkspacePageHeader } from './WorkspacePageHeader'
import type { Profile } from './ProfileMenu'
import { ProfileSettings } from './ProfileSettings'
import { Points } from './Points'
import {
  teacherStudentUpdateSchema,
  type Course,
  type Enrollment,
  type NeonAccount,
  type NeonRosterStudent,
  type NeonTeacher,
} from '../shared/neon'
import { OfflineAttendance } from './OfflineAttendance'
import { TelegramConversationsPage } from './TelegramConversationsPage'
import { StudentMemorization } from './Memorization'
import { TeacherStudentScope } from './TeacherStudentScope'

type Projection = ReturnType<typeof projectEvents>
type Student = NeonRosterStudent
type Save = (payloads: Payload[]) => Promise<boolean>
type EnrollPresentAttempt = { body: EnrollPresentRequest; status: 'pending' | 'failed' }

const maximumBirthYear = new Date().getFullYear()

function notebookFocus(
  query: ReturnType<typeof useQueryState>,
  administrator: boolean,
): NotebookFocus | undefined {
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
  if (query.view === 'courses') return { kind: 'catalog' }
  if (query.view === 'add-attendance-student')
    return { kind: 'session', date: query.date, course: query.course }
  if (query.view !== 'notebook' && query.view !== 'qr-scanner') return
  if (query.tab === 'summary' || (query.tab === 'roster' && query.course))
    return { kind: 'summary', course: query.course }
  if (query.tab === 'roster') return { kind: 'register' }
  return { kind: 'session', date: query.date, course: query.course }
}

export default function Workspace({
  userId,
  account,
  signOut,
  profile,
  cached,
}: {
  userId: string
  account: NeonAccount
  signOut: () => void
  profile: Profile
  cached?: CachedAccess
}) {
  const query = useQueryState()
  const { language, t } = useLanguage()
  const administrator = account.role === 'administrator'
  const liveOnly =
    query.view === 'profile' ||
    (administrator && ['invitation-message', 'telegram'].includes(query.view))
  if (cached && liveOnly) {
    if (!cached.offline) return <WorkspaceLoading message={t('Checking your access…')} />
    return (
      <div className="workspace">
        <WorkspaceNavigation
          administrator={administrator}
          student={account.role === 'student'}
          offline
          profile={profile}
          leave={signOut}
        />
        <main id="main-content" tabIndex={-1} className="workspace-main">
          <p role="status">
            {language === 'ar'
              ? `اتصل ب${courseNameAr} لفتح هذه الصفحة.`
              : `Connect to the ${courseNameEn} to open this page.`}
          </p>
          <button className="secondary" onClick={cached.reconnect}>
            {t('Try again')}
          </button>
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
  const newStudentKey =
    newStudent?.kind === 'attendance'
      ? `attendance:${newStudent.courseId}:${newStudent.date}`
      : newStudent?.kind
  const content = (
    <>
      <CopyViewLink />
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
      ) : !cached && query.view === 'profile' ? (
        <ProfileSettings key={userId} profile={profile} signOut={signOut} role={account.role} />
      ) : account.role === 'student' ? (
        <StudentAttendance
          key={`${userId}:${account.id}`}
          accountId={account.id}
          userId={userId}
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
      notebookView={
        !administratorSettings ||
        (newStudent !== undefined && newStudent.kind !== 'roster') ||
        (query.view === 'settings' && query.settingsSection === 'qr-cards')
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

function Notebook({
  leave,
  neon,
  profile,
  cached,
}: {
  cached?: CachedAccess
  neon: { userId: string; teacher: NeonTeacher }
  leave: () => void
  profile: Profile
}) {
  const { t, language, errorMessage } = useLanguage()
  const notify = useWorkspaceToast()
  const query = useQueryState()
  const administrator = neon.teacher.role === 'administrator'
  const settingsHistory = query.view === 'history' && administrator
  const courseHistory = query.view === 'courses' && query.courseView === 'history' && administrator
  const history = settingsHistory || courseHistory
  const qrAttendance = query.view === 'qr-scanner'
  const tab = history ? 'history' : qrAttendance ? 'attendance' : query.tab
  const attendancePage = tab === 'attendance' || tab === 'summary'
  useEffect(() => {
    if (query.view === 'history') {
      if (!administrator) setQuery({ view: 'notebook', tab: '' })
      else if (new URLSearchParams(window.location.search).get('tab') === 'history')
        setQuery({ view: 'history', tab: '' })
    }
    if (!administrator && query.view === 'add-attendance-student')
      setQuery({ view: 'notebook', tab: 'attendance' })
  }, [administrator, query.view])
  const [sessionMarks, setSessionMarks] = useState<Record<string, AttendanceMarks>>({})
  const sessionKey = `${query.courseScope}:${query.date}`
  const attendanceSaves = useRef<Promise<void>>(Promise.resolve())
  const enrollmentAttempts = useRef(new Map<string, EnrollPresentAttempt>())
  const [enrollmentStatuses, setEnrollmentStatuses] = useState(
    () => new Map<string, EnrollPresentAttempt['status']>(),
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
  const openStudent = (studentId: string, trigger: HTMLElement) => {
    listOrigin.current = { trigger, top: window.scrollY, search: window.location.search }
    openChildView({ view: 'student', student: studentId, courseView: '', tab: query.tab })
  }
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
  const ledger = useStaffReplica()
  const userId = neon.userId
  const access = ledger.snapshotTeacher ?? neon.teacher
  const canCacheOffline = Boolean(access?.canRead && access.canWrite)
  const reviewChanges = query.view === 'changes' && canCacheOffline
  const { refresh } = ledger
  const preference = useCoursePreference(
    neon.userId,
    { loaded: ledger.loaded, defaultsReady: ledger.serverLoaded || ledger.offline },
    ledger.courses,
    query,
  )
  const fullRegister =
    administrator &&
    (query.view === 'notebook' || query.view === 'student') &&
    tab === 'roster' &&
    !query.course
  const inactiveStudents = !administrator && tab === 'roster' && query.studentScope === 'inactive'
  const includeInactive = fullRegister || (history && administrator) || inactiveStudents
  const baseProjection = useMemo(() => projectEvents(ledger.events), [ledger.events])
  const historyPage = ledger.focus?.kind === 'history' ? ledger.focus : undefined
  const selectedCourse = ledger.courses.find((course) => course.id === query.course)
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
    if (historyPage)
      return { ...baseProjection, reversed: new Set(historyPage.reversedIds), invalidReversals: 0 }
    const selectedIds = new Set(selectedEnrollments.map((entry) => entry.id))
    const byId = new Map(baseProjection.events.map((event) => [event.id, event]))
    const events = baseProjection.events.filter((event) => {
      const target = event.payload.kind === 'reversal' ? byId.get(event.payload.targetId) : event
      return (
        !target ||
        target.payload.kind !== 'attendance' ||
        (query.course
          ? !!target.payload.enrollmentId && selectedIds.has(target.payload.enrollmentId)
          : !target.payload.enrollmentId)
      )
    })
    return projectEvents(events)
  }, [baseProjection, historyPage, selectedEnrollments, query.course])
  const courseStudents = useMemo(() => {
    const activeStudents = new Set(activeEnrollments.map((entry) => entry.studentId))
    const enrolledStudents = new Set(selectedEnrollments.map((entry) => entry.studentId))
    return ledger.roster.filter((student) => {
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
  const projected = {
    ...scopedProjection,
    students: projectedStudents,
  }
  const rosterStudentCount =
    administrator && tab === 'roster' && !query.course && query.rosterStudentStatus !== 'all'
      ? scopedStudents.filter(
          (student) => student.active === (query.rosterStudentStatus === 'active'),
        ).length
      : scopedStudents.length
  const scopePicker = !administrator && query.view === 'notebook' && (
    <TeacherStudentScope
      value={query.studentScope}
      includeInactive={tab === 'roster'}
      onChange={(studentScope) =>
        setQuery(
          {
            studentScope,
            q: '',
            group: '',
            student: '',
            ...(studentScope === 'inactive' && { course: 'all' }),
          },
          true,
        )
      }
    />
  )
  const groups = [
    ...new Set(projected.students.map((student) => student.groupName ?? '').filter(Boolean)),
  ].sort()
  const listStudent = tab === 'attendance' ? '' : query.student
  const listGroup = tab === 'attendance' ? '' : query.group
  const listText = tab === 'attendance' || tab === 'roster' ? '' : query.q
  const students = useMemo(
    () =>
      projectedStudents.filter(
        (student) =>
          (includeInactive || query.all || student.active) &&
          (!listStudent || student.studentId === listStudent) &&
          (!listGroup || student.groupName === listGroup) &&
          (!listText || matchesText(studentDisplayName(student), listText)),
      ),
    [projectedStudents, includeInactive, query.all, listStudent, listGroup, listText],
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
  const markedToday = projected.attendance.filter(
    ({ value }) => value.date === query.date && visibleIds.has(value.studentId),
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
  const studentPendingMark = sessionMarks[sessionKey]?.[query.student]
  const enrollmentAttemptKey = (studentId: string) => `${query.course}:${query.date}:${studentId}`
  async function enrollPresent(studentId: string) {
    if (
      !canEnrollFromAttendance ||
      disabled ||
      !navigator.onLine ||
      !unenrolledStudents?.some((student) => student.studentId === studentId)
    )
      return false
    const key = enrollmentAttemptKey(studentId)
    const previous = enrollmentAttempts.current.get(key)
    if (previous?.status === 'pending') return false
    const body = previous?.body ?? {
      courseId: query.course,
      studentId,
      attendance: {
        id: crypto.randomUUID(),
        clientTime: new Date().toISOString(),
        date: query.date,
      },
    }
    enrollmentAttempts.current.set(key, { body, status: 'pending' })
    setEnrollmentStatuses((current) => new Map(current).set(key, 'pending'))
    try {
      await enrollAndMarkPresent(userId, body)
      if (!(await ledger.refreshAfterWrite())) throw new Error('Attendance refresh failed')
      enrollmentAttempts.current.delete(key)
      setEnrollmentStatuses((current) => {
        const next = new Map(current)
        next.delete(key)
        return next
      })
      notify({ kind: 'success', message: t('Student enrolled and marked Present.') })
      return true
    } catch {
      enrollmentAttempts.current.set(key, { body, status: 'failed' })
      setEnrollmentStatuses((current) => new Map(current).set(key, 'failed'))
      return false
    }
  }
  async function markAttendance(studentId: string, status: Status | null) {
    const enrollment = activeEnrollments.find((entry) => entry.studentId === studentId)
    if (!enrollment) return false
    const date = query.date
    const mark = { status }
    const observed = sessionMarks[sessionKey]?.[studentId]
      ? undefined
      : (scopedProjection.attendanceVersions.get(
          attendanceScopeKey({ studentId, enrollmentId: enrollment.id, date }),
        )?.event.id ?? null)
    setSessionMarks((previous) => ({
      ...previous,
      [sessionKey]: { ...previous[sessionKey], [studentId]: mark },
    }))
    // Keep local commits in tap order, including taps across sessions.
    const save = attendanceSaves.current.then(async () => {
      const saved = await ledger.save(
        [
          {
            kind: 'attendance',
            studentId,
            enrollmentId: enrollment.id,
            date,
            status,
          },
        ],
        observed,
      )
      setSessionMarks((previous) => {
        const marks = previous[sessionKey]
        if (marks?.[studentId] !== mark) return previous
        const remaining = { ...marks }
        delete remaining[studentId]
        return { ...previous, [sessionKey]: remaining }
      })
      return saved
    })
    attendanceSaves.current = save.then(() => undefined)
    return save
  }
  if (!ledger.loaded || !preference.ready)
    return ledger.offlineExpired || ledger.error ? (
      <main id="main-content" tabIndex={-1} className="workspace-auth panel space-y-3">
        <p role="alert">
          {ledger.offlineExpired
            ? t('Offline access expired. Connect and sign in again.')
            : errorMessage(ledger.error)}
        </p>
        <button className="secondary" disabled={ledger.busy} onClick={() => void ledger.refresh()}>
          {t('Try again')}
        </button>
      </main>
    ) : (
      <WorkspaceLoading message={t('Loading records…')} />
    )
  const showCourseSwitcher =
    query.view === 'notebook' ||
    query.view === 'student' ||
    query.view === 'points' ||
    settingsHistory
  const memorizationView = query.view === 'memorization' || query.view === 'record-pages'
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
          : pointsBack
  const navigation = (
    <WorkspaceNavigation
      back={back}
      defaultCourse={preference.defaultCourse}
      personalDefault={preference.personalDefault}
      courses={
        showCourseSwitcher
          ? ledger.courses.map((course) => ({
              id: course.id,
              name: course.name,
              closed: !course.open,
            }))
          : undefined
      }
      currentCourse={query.courseScope}
      chooseDefault={showCourseSwitcher ? preference.chooseDefault : undefined}
      courseName={selectedCourse?.name}
      administrator={administrator}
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
    />
  )
  const needsConnection =
    memorizationView || ['points', 'profile', 'invitation-message', 'telegram'].includes(query.view)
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
  if (query.view === 'points')
    return (
      <div className="workspace">
        {navigation}
        <main id="main-content" tabIndex={-1} className="workspace-main">
          <Points
            userId={userId}
            canWrite={access.canWrite}
            course={preference.pointsCourse}
            back={pointsBack}
            teacherId={administrator ? undefined : access.id}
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
              key={student.studentId}
              studentId={student.studentId}
              studentName={studentDisplayName(student)}
              userId={userId}
              courseId={query.course}
              preselectCourse={fromCourseMemorization}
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
      <main
        id="main-content"
        tabIndex={-1}
        className={dawnAttendance ? 'workspace-main workspace-dawn-attendance' : 'workspace-main'}
      >
        {offlineNotice}
        {(settingsHistory || (administrator && query.view === 'courses' && !query.courseView)) && (
          <WorkspacePageHeader
            title={
              language === 'ar'
                ? '\u0627\u0644\u0625\u0639\u062f\u0627\u062f\u0627\u062a'
                : 'Settings'
            }
          >
            <SettingsNavigation current={settingsHistory ? 'history' : 'courses'} />
          </WorkspacePageHeader>
        )}
        {courseHistory && selectedCourse && (
          <CoursePageHeader course={selectedCourse} ar={language === 'ar'} current="history" />
        )}
        {tab === 'dashboard' && query.view !== 'courses' && query.view !== 'student' && (
          <WorkspacePageHeader
            title={t('Attendance & notes')}
            toolbar={scopePicker}
            actions={
              <div className="workspace-count">
                <strong>{rosterStudentCount}</strong>
                <span>{t('Students')}</span>
              </div>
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
          className={`workspace-course-filters flex flex-wrap items-end gap-3 ${tab === 'roster' ? 'mb-3' : 'mb-6'}`}
          hidden={
            tab === 'dashboard' ||
            tab === 'attendance' ||
            tab === 'summary' ||
            (query.view === 'courses' && (!courseHistory || !selectedCourse)) ||
            query.view === 'student'
          }
        >
          <div className="flex min-w-0 grow basis-64 items-end gap-3">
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
            <button
              className="icon-button shrink-0"
              aria-label={t('Refresh')}
              title={t('Refresh')}
              disabled={ledger.busy}
              onClick={() => void ledger.refresh()}
            >
              <RefreshCw size={20} strokeWidth={1.6} aria-hidden="true" focusable="false" />
            </button>
          </div>
          {tab === 'roster' && scopePicker}
          {administrator && query.view === 'notebook' && tab === 'roster' && !query.course && (
            <label>
              {language === 'ar' ? 'حالة الطلاب' : 'Student status'}
              <select
                value={query.rosterStudentStatus}
                onChange={(event) => {
                  const status = studentStatusSchema.parse(event.target.value)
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
              </select>
            </label>
          )}
          {query.student && (
            <button className="secondary" onClick={() => setQuery({ student: '' }, true)}>
              {t('All my students')}
            </button>
          )}
        </div>
        {attendancePage && scopePicker && <div className="mb-3">{scopePicker}</div>}
        {ledger.storageBlocked && (
          <p role="alert" className="mb-4 rounded-lg bg-red-50 p-4 text-red-800">
            {errorMessage(ledger.storageBlocked)}
          </p>
        )}
        {ledger.error && (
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
            student={ledger.roster.find((student) => student.studentId === query.student)}
            projected={query.course ? scopedProjection : baseProjection}
            allAttendance={baseProjection.attendance}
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
            attendanceDisabled={disabled}
            onMarkAttendance={markAttendance}
            administrator={administrator}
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
          <fieldset
            disabled={disabled && (tab === 'roster' || tab === 'history')}
            className="min-w-0"
          >
            {tab === 'dashboard' && query.view === 'notebook' && (
              <NotebookDashboard
                projected={projected}
                date={query.date}
                canAdd={administrator && !ledger.offline}
                canRecord={!disabled && selectedCourse?.open === true}
                onStudent={openStudent}
                onAttendance={(unmarked = false) =>
                  navigateNotebook('attendance', query.courseScope || '', {
                    student: '',
                    q: '',
                    group: '',
                    attendanceRecords: unmarked ? 'without' : '',
                    unmarked: '',
                  })
                }
                onAdd={() => openChildView({ view: 'add-student', courseView: '', student: '' })}
              />
            )}
            {attendancePage && (
              <WorkspaceSections
                className="attendance-sections mb-3"
                label={
                  language === 'ar'
                    ? '\u0635\u0641\u062d\u0627\u062a \u0627\u0644\u062d\u0636\u0648\u0631'
                    : 'Attendance pages'
                }
              >
                <button
                  type="button"
                  aria-current={tab === 'attendance' && !qrAttendance ? 'page' : undefined}
                  onClick={() => setQuery({ view: 'notebook', tab: 'attendance' }, true)}
                >
                  {language === 'ar' ? '\u0627\u0644\u062c\u0644\u0633\u0629' : 'Session'}
                </button>
                <button
                  type="button"
                  aria-label={t('Summary')}
                  aria-current={tab === 'summary' ? 'page' : undefined}
                  onClick={() => setQuery({ view: 'notebook', tab: 'summary' }, true)}
                >
                  {language === 'ar'
                    ? '\u0645\u0644\u062e\u0635 \u0627\u0644\u062f\u0648\u0631\u0629'
                    : 'Course summary'}
                </button>
                {!disabled && !ledger.offline && (
                  <a
                    href={queryHref({ view: 'qr-scanner', tab: 'attendance' })}
                    aria-current={qrAttendance ? 'page' : undefined}
                    onClick={(event) => {
                      if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return
                      event.preventDefault()
                      setQuery({ view: 'qr-scanner', tab: 'attendance' }, true)
                    }}
                  >
                    QR
                  </a>
                )}
              </WorkspaceSections>
            )}
            {qrAttendance && selectedCourse?.open && !disabled && !ledger.offline && (
              <QrScanner
                key={`${selectedCourse.id}:${query.date}`}
                userId={userId}
                courseId={selectedCourse.id}
                courseName={selectedCourse.name}
                date={query.date}
              />
            )}
            {qrAttendance && selectedCourse?.open && (disabled || ledger.offline) && (
              <p role="status" className="panel">
                {language === 'ar'
                  ? 'ماسح الحضور غير متاح حاليًا.'
                  : 'The QR scanner is unavailable.'}
              </p>
            )}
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
                      ? setQuery({ view: 'courses', courseView: '', q: '' }, true)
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
                pendingMarks={sessionMarks[sessionKey] ?? {}}
                onMark={markAttendance}
                enrollments={activeEnrollments}
                courseName={selectedCourse?.name}
                students={selectedCourse?.open ? attendanceStudents : []}
                enrollmentSearch={
                  unenrolledStudents && {
                    students: unenrolledStudents,
                    status: (studentId) => enrollmentStatuses.get(enrollmentAttemptKey(studentId)),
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
                canCorrect={administrator && !ledger.offline}
                onOpenStudent={openStudent}
                onAddStudent={
                  administrator &&
                  query.view === 'notebook' &&
                  !cached &&
                  !disabled &&
                  !ledger.offline &&
                  selectedCourse?.open &&
                  query.date === today()
                    ? () => {
                        if (query.date !== today()) return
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
                attendance={
                  ledger.focus?.kind === 'summary' || ledger.focus?.kind === 'register'
                    ? ledger.focus.summary.attendance
                    : (query.course ? scopedProjection : baseProjection).attendance
                }
                onOpenStudent={openStudent}
                userId={userId}
                administrator={administrator}
                disabled={disabled || ledger.offline}
                refresh={ledger.refreshAfterWrite}
              />
            )}
            {tab === 'summary' && (
              <Summary
                key={query.course}
                students={projected.students}
                projected={projected}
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
                projected={projected}
                students={students}
                save={ledger.save}
                inSettings={administrator}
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
                    <strong>{markedToday}</strong>
                    <span>{language === 'ar' ? 'تم تسجيل الحضور' : 'Marked on this date'}</span>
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

function StudentDetails({
  student,
  projected,
  allAttendance,
  courses,
  enrollments,
  courseId,
  refresh,
  busy,
  canWrite,
  offline,
  save,
  saveStudentProfile,
  date,
  administrator,
  flagsUserId,
  attendanceStatus,
  canMarkAttendance,
  attendanceDisabled,
  onMarkAttendance,
  userId,
  onBack,
  backLabel,
}: {
  userId?: string
  onBack: () => void
  backLabel: string
  student: import('../shared/neon').NeonRosterStudent | undefined
  projected: Projection
  allAttendance: Projection['attendance']
  courses: import('../shared/neon').Course[]
  enrollments: import('../shared/neon').Enrollment[]
  courseId: string
  refresh?: () => Promise<boolean>
  busy: boolean
  canWrite: boolean
  offline: boolean
  save: Save
  saveStudentProfile: SaveStudentProfile
  date: string
  administrator: boolean
  flagsUserId?: string
  attendanceStatus: Status | null
  canMarkAttendance: boolean
  attendanceDisabled: boolean
  onMarkAttendance: (studentId: string, status: Status | null) => Promise<boolean>
}) {
  const { t, language } = useLanguage()
  const ar = language === 'ar'
  const [editing, setEditing] = useState(false)
  const [note, setNote] = useState('')
  const [tags, setTags] = useState('')
  const [addingNote, setAddingNote] = useState(false)
  const [saving, setSaving] = useState(false)
  const [flagsRefresh, setFlagsRefresh] = useState(0)
  const detailRecords = projected.attendance.filter(
    ({ value }) => value.studentId === student?.studentId,
  )
  const detailTable = useDataTable('student-history', detailRecords, [
    {
      id: 'date',
      filterMode: 'literal',
      label: ar ? 'التاريخ' : 'Date',
      value: (row) => row.value.date,
    },
    {
      id: 'course',
      label: ar ? 'الدورة' : 'Course',
      value: (row) =>
        courses.find((course) =>
          enrollments.some(
            (entry) => entry.id === row.value.enrollmentId && entry.courseId === course.id,
          ),
        )?.name ?? (ar ? 'بلا دورة' : 'No course'),
    },
    {
      id: 'status',
      choices: [t('present'), t('absent'), t('excused')],
      label: ar ? 'الحالة' : 'Status',
      value: (row) => t(row.value.status),
    },
  ])
  if (!student)
    return (
      <section className="panel">
        <p>{ar ? 'الطالب غير متاح' : 'Student unavailable'}</p>
        <WorkspaceBackButton label={backLabel} onClick={onBack} />
      </section>
    )
  const counts = { present: 0, absent: 0, excused: 0 }
  for (const { value } of detailRecords) counts[value.status]++
  const notes = projected.notes.filter(({ value }) => value.studentId === student.studentId)
  const memberships = enrollments.filter((entry) => entry.studentId === student.studentId)
  const materialMemberships = memberships.filter(
    (entry) =>
      (!courseId || entry.courseId === courseId) &&
      (entry.active || entry.folderReceivedOn || entry.quranJuzReceivedOn),
  )
  const courseMembership = memberships.find((entry) => entry.courseId === courseId)
  const selectedCourse = courses.find((course) => course.id === courseId)
  const activeCourses = courses.filter((course) =>
    memberships.some((entry) => entry.courseId === course.id && entry.active),
  )
  const eligible =
    !student.deleted &&
    student.active &&
    (!courseId ? !memberships.length : courseMembership?.active && selectedCourse?.open)
  const editInSettings = administrator && !offline && !student.deleted
  const editLabel = ar ? 'تعديل الطالب' : 'Edit student'
  const historyLabel = ar ? 'سجل الحضور' : 'Attendance history'
  const fatherName = student.fatherName?.trim()
  return (
    <div className="student-details">
      <section className="panel student-details-overview" aria-labelledby="student-details-title">
        <WorkspacePageHeader
          parent={<WorkspaceBackButton label={backLabel} onClick={onBack} />}
          title={
            <span id="student-details-title">
              {ar
                ? '\u0645\u0639\u0644\u0648\u0645\u0627\u062a \u0627\u0644\u0637\u0627\u0644\u0628'
                : 'Student information'}
            </span>
          }
          actions={
            <>
              {administrator && userId && !offline && student.active && !student.deleted && (
                <StudentQrCard
                  key={student.studentId}
                  studentId={student.studentId}
                  userId={userId}
                  ar={ar}
                />
              )}
              {(editInSettings || (userId && canWrite && !editing)) && (
                <button
                  className="icon-button"
                  aria-label={editLabel}
                  title={editLabel}
                  onClick={() => {
                    if (editInSettings)
                      openChildView({
                        view: 'edit-student',
                        student: student.studentId,
                        account: '',
                      })
                    else setEditing(true)
                  }}
                >
                  <Pencil size={20} aria-hidden="true" />
                </button>
              )}
              {refresh && (
                <button
                  className="icon-button"
                  aria-label={t('Refresh')}
                  title={t('Refresh')}
                  disabled={busy}
                  onClick={() => {
                    setFlagsRefresh((current) => current + 1)
                    void refresh()
                  }}
                >
                  <RefreshCw size={20} aria-hidden="true" />
                </button>
              )}
            </>
          }
        />
        {student.deleted && <p role="status">{ar ? 'طالب محذوف' : 'Deleted student'}</p>}
        {selectedCourse && !courseMembership?.active && (
          <p className="student-course-warning" role="status">
            {ar ? 'الطالب غير مسجل في الدورة' : 'Student is not enrolled in'}{' '}
            <bdi>{selectedCourse.name}</bdi>
          </p>
        )}
        {userId && editing && (
          <TeacherStudentForm
            key={student.studentId}
            student={student}
            disabled={!canWrite}
            saveStudentProfile={saveStudentProfile}
            cancel={() => setEditing(false)}
          />
        )}
        <div className="student-detail-profile">
          <div className="student-detail-top">
            <strong className="student-detail-name">
              <bdi>{studentDisplayName(student)}</bdi>
            </strong>
            {student.groupName && (
              <bdi className="student-detail-group" title={student.groupName}>
                {student.groupName}
              </bdi>
            )}
            {student.whatsapp && <PhoneNumber value={student.whatsapp} part="whatsapp" />}
          </div>
          {fatherName && (
            <dl className="mb-1 flex flex-wrap gap-x-1.5 text-sm">
              <dt>{ar ? 'اسم الأب' : 'Father’s name'}</dt>
              <dd className="min-w-0 font-medium [overflow-wrap:anywhere]">
                <bdi>{fatherName}</bdi>
              </dd>
            </dl>
          )}
          <div className="student-detail-meta">
            <span>
              <span className="sr-only">
                {ar ? '\u0631\u0642\u0645 \u0627\u0644\u0647\u0627\u062a\u0641' : 'Phone'}:{' '}
              </span>
              {student.whatsapp ? (
                <PhoneNumber value={student.whatsapp} part="dial" />
              ) : ar ? (
                '\u063a\u064a\u0631 \u0645\u062a\u0648\u0641\u0631'
              ) : (
                'Not provided'
              )}
            </span>
            <span className="student-detail-meta-item">
              <MapPin size={14} aria-hidden="true" />
              <span className="sr-only">
                {ar ? '\u0627\u0644\u0645\u0646\u0637\u0642\u0629' : 'Location'}:{' '}
              </span>
              <bdi>{student.location || '\u2014'}</bdi>
            </span>
            <span className="student-detail-meta-item">
              <Cake size={14} aria-hidden="true" />
              <span className="sr-only">
                {ar
                  ? '\u0633\u0646\u0629 \u0627\u0644\u0645\u064a\u0644\u0627\u062f'
                  : 'Birth year'}
                :{' '}
              </span>
              <bdi>{student.birthYear ?? '\u2014'}</bdi>
            </span>
            <div className="student-detail-courses">
              <h2 className="sr-only">{ar ? 'الدورات' : 'Courses'}</h2>
              {activeCourses.length ? (
                <ul>
                  {activeCourses.map((course) => (
                    <li key={course.id}>
                      {administrator ? (
                        <a
                          className="course-name-link"
                          href={`?${new URLSearchParams({ page: 'app', view: 'courses', course: course.id, courseView: 'students' })}`}
                          onClick={(event) => {
                            event.preventDefault()
                            setQuery(
                              {
                                view: 'courses',
                                course: course.id,
                                courseView: 'students',
                                student: '',
                              },
                              true,
                            )
                          }}
                        >
                          <bdi>{course.name}</bdi>
                        </a>
                      ) : (
                        <bdi>{course.name}</bdi>
                      )}
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="muted">{ar ? 'لا يوجد' : 'None'}</p>
              )}
            </div>
          </div>
        </div>
      </section>
      <div className="student-details-sections">
        {flagsUserId && (
          <StudentFlags
            key={`${flagsUserId}:${student.studentId}:${flagsRefresh}`}
            studentId={student.studentId}
            userId={flagsUserId}
            ar={ar}
          />
        )}
        {userId && !offline && (
          <section className="panel student-details-memorization flex flex-wrap items-center justify-between gap-3">
            <h2 className="text-lg font-semibold">{ar ? 'الحفظ' : 'Memorization'}</h2>
            <button
              className="icon-button"
              aria-label={
                ar
                  ? '\u0641\u062a\u062d \u0633\u062c\u0644 \u0627\u0644\u062d\u0641\u0638'
                  : 'Open memorization'
              }
              title={
                ar
                  ? '\u0641\u062a\u062d \u0633\u062c\u0644 \u0627\u0644\u062d\u0641\u0638'
                  : 'Open memorization'
              }
              onClick={() => openChildView({ view: 'memorization', student: student.studentId })}
            >
              <BookOpen size={20} strokeWidth={1.6} aria-hidden="true" focusable="false" />
            </button>
          </section>
        )}
      </div>
      <div className="student-details-activity">
        <section
          className="panel student-details-attendance"
          aria-labelledby="student-attendance-title"
        >
          <header className="student-details-section-heading">
            <h2 id="student-attendance-title">{t('Attendance')}</h2>
            {canWrite && eligible && (
              <button
                className="primary inline-flex min-h-11 items-center gap-2"
                onClick={() =>
                  navigateNotebook('attendance', courseId, {
                    q: administrator ? '' : attendanceStudentName(student),
                    group: '',
                    student: '',
                  })
                }
              >
                <ClipboardCheck className="shrink-0" size={18} aria-hidden="true" />
                {ar ? 'تسجيل الحضور' : 'Take attendance'}
              </button>
            )}
          </header>
          {canMarkAttendance && (
            <div className="student-attendance-mark">
              <label>
                {t('Session date')}
                <input
                  type="date"
                  value={date}
                  onChange={(event) => {
                    if (event.target.value) setQuery({ date: event.target.value })
                  }}
                />
              </label>
              <Toggle
                className="icon-button"
                disabled={attendanceDisabled}
                aria-label={t('excused')}
                title={t('excused')}
                pressed={attendanceStatus === 'excused'}
                onPressedChange={(pressed) =>
                  void onMarkAttendance(student.studentId, pressed ? 'excused' : null)
                }
              >
                <CircleMinus size={20} aria-hidden="true" />
              </Toggle>
            </div>
          )}
          {administrator && memberships.length > 0 && (
            <div className="student-course-results">
              <h3>{ar ? 'الحضور في الدورات' : 'Course attendance'}</h3>
              <table className="compact-record-table role-table">
                <thead>
                  <tr>
                    <th scope="col">{ar ? 'الدورة' : 'Course'}</th>
                    <th scope="col" className="attendance-rate">
                      {ar ? 'نسبة الحضور' : 'Attendance rate'}
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {memberships.map((entry) => {
                    const course = courses.find((item) => item.id === entry.courseId)
                    if (!course) return null
                    const { ratio } = courseAttendance(allAttendance, entry)
                    return (
                      <tr key={entry.id}>
                        <td data-label={ar ? 'الدورة' : 'Course'}>
                          <bdi>{course.name}</bdi>
                          {!course.open && ` (${ar ? 'مغلقة' : 'Closed'})`}
                          {!entry.active && ` (${ar ? 'منسحب' : 'Withdrawn'})`}
                        </td>
                        <td
                          className="attendance-rate tabular-nums"
                          data-label={ar ? 'نسبة الحضور' : 'Attendance rate'}
                        >
                          <bdi>{ratio === null ? '—' : `${ratio.toFixed(1)}%`}</bdi>
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
          )}
          <dl className="student-detail-fields student-detail-totals">
            <div>
              <dt>{t('present')}</dt>
              <dd>{counts.present}</dd>
            </div>
            <div>
              <dt>{t('absent')}</dt>
              <dd>{counts.absent}</dd>
            </div>
            <div>
              <dt>{t('excused')}</dt>
              <dd>{counts.excused}</dd>
            </div>
            <div>
              <dt>{ar ? 'الجلسات المسجلة' : 'Recorded sessions'}</dt>
              <dd>{detailRecords.length}</dd>
            </div>
            <div>
              <dt>{ar ? 'نسبة الحضور' : 'Attendance rate'}</dt>
              <dd>
                <bdi>
                  {detailRecords.length
                    ? `${((counts.present / detailRecords.length) * 100).toFixed(1)}%`
                    : '—'}
                </bdi>
              </dd>
            </div>
          </dl>
        </section>
        <section className="panel student-details-notes" aria-labelledby="student-notes-title">
          <header className="student-details-section-heading">
            <h2 id="student-notes-title">{ar ? 'ملاحظات الطالب' : 'Student notes'}</h2>
            {canWrite && (
              <button
                className="secondary inline-flex min-h-11 items-center gap-2"
                onClick={() => setAddingNote(true)}
              >
                <StickyNote className="shrink-0" size={18} aria-hidden="true" />
                {t('Add note')}
              </button>
            )}
          </header>
          {addingNote && (
            <form
              className="role-editor"
              onSubmit={async (event) => {
                event.preventDefault()
                if (!canWrite || saving || !note.trim()) return
                setSaving(true)
                if (
                  await save([
                    {
                      kind: 'note',
                      studentId: student.studentId,
                      date,
                      tags: normalizedNoteTags(tags),
                      text: note,
                    },
                  ])
                ) {
                  setNote('')
                  setTags('')
                  setAddingNote(false)
                }
                setSaving(false)
              }}
            >
              <label>
                {t('Note')}
                <textarea
                  required
                  maxLength={10000}
                  value={note}
                  onChange={(event) => setNote(event.target.value)}
                />
              </label>
              <label>
                {t('Tags, separated by commas')}
                <input value={tags} onChange={(event) => setTags(event.target.value)} />
              </label>
              <button className="primary" disabled={!canWrite || saving || !note.trim()}>
                {t('Save note')}
              </button>
              <button type="button" className="secondary" onClick={() => setAddingNote(false)}>
                {t('Cancel')}
              </button>
            </form>
          )}
          {notes.length ? (
            <ul className="student-detail-notes" aria-labelledby="student-notes-title">
              {notes.map(({ event, value }) => (
                <li key={event.id}>
                  <time className="muted" dateTime={value.date}>
                    {value.date}
                  </time>
                  <p className="whitespace-pre-wrap">
                    <bdi>{value.text}</bdi>
                  </p>
                  <p className="muted flex flex-wrap gap-x-2">
                    <bdi>{event.actor}</bdi>
                    {[...new Set(value.tags)].map((tag) => (
                      <bdi key={tag} dir="ltr">
                        #{tag}
                      </bdi>
                    ))}
                  </p>
                </li>
              ))}
            </ul>
          ) : (
            !addingNote && <p className="muted">{ar ? 'لا توجد ملاحظات' : 'No student notes'}</p>
          )}
        </section>
        <section className="panel student-details-history">
          <details key={courseId} open={selectedCourse?.open === true}>
            <summary>{historyLabel}</summary>
            {detailRecords.length ? (
              <>
                <TableToolbar model={detailTable} className="mb-2 justify-end">
                  {null}
                </TableToolbar>
                <div
                  className="role-table-scroll"
                  tabIndex={0}
                  role="region"
                  aria-label={historyLabel}
                >
                  <table className="compact-record-table role-table">
                    <TableHeader model={detailTable} />
                    <tbody>
                      {detailTable.rows.map(({ event, value }) => (
                        <tr key={event.id}>
                          <td className="tabular-nums" data-label={ar ? 'التاريخ' : 'Date'}>
                            <bdi>{value.date}</bdi>
                          </td>
                          <td data-label={ar ? 'الدورة' : 'Course'}>
                            {courses.find((course) =>
                              memberships.some(
                                (entry) =>
                                  entry.id === value.enrollmentId && entry.courseId === course.id,
                              ),
                            )?.name || (ar ? 'بلا دورة' : 'No course')}
                          </td>
                          <td data-label={ar ? 'الحالة' : 'Status'}>{t(value.status)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </>
            ) : (
              <p className="muted">{ar ? 'لا توجد سجلات حضور' : 'No attendance records'}</p>
            )}
          </details>
        </section>
      </div>
      <section className="panel mt-4" aria-labelledby="student-materials-title">
        <header className="student-details-section-heading">
          <h2 id="student-materials-title">{ar ? 'سجل المستلزمات' : 'Materials record'}</h2>
        </header>
        {materialMemberships.length ? (
          <table className="compact-record-table role-table">
            <thead>
              <tr>
                <th scope="col">{ar ? 'الدورة' : 'Course'}</th>
                <th scope="col">{ar ? 'استلم الملف' : 'Folder received'}</th>
                <th scope="col">{ar ? 'استلم جزء القرآن' : 'Qur’an juz’ received'}</th>
              </tr>
            </thead>
            <tbody>
              {materialMemberships.map((entry) => (
                <tr key={entry.id}>
                  <td data-label={ar ? 'الدورة' : 'Course'}>
                    <bdi>{courses.find((course) => course.id === entry.courseId)?.name ?? '—'}</bdi>
                  </td>
                  <td className="tabular-nums" data-label={ar ? 'استلم الملف' : 'Folder received'}>
                    <bdi>{entry.folderReceivedOn ?? '—'}</bdi>
                  </td>
                  <td
                    className="tabular-nums"
                    data-label={ar ? 'استلم جزء القرآن' : 'Qur’an juz’ received'}
                  >
                    <bdi>{entry.quranJuzReceivedOn ?? '—'}</bdi>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : (
          <p className="muted">{ar ? 'لا يوجد' : 'None'}</p>
        )}
      </section>
    </div>
  )
}

function studentGroup(student: Student) {
  return student.groupName ?? ''
}

type AttendanceMarks = Partial<Record<string, { status: Status | null }>>

function countAttendance(records: { value: Attendance }[], dates?: Set<string>) {
  const counts = new Map<string, { present: number; total: number }>()
  for (const { value } of records) {
    if (dates && !dates.has(value.date)) continue
    const count = counts.get(value.studentId) ?? { present: 0, total: 0 }
    count.total++
    if (value.status === 'present') count.present++
    counts.set(value.studentId, count)
  }
  return counts
}

function attendancePrior(counts: ReturnType<typeof countAttendance>, studentId: string) {
  const count = counts.get(studentId)
  return count ? (count.present + 1) / (count.total + 2) : 0.5
}

function AttendanceView({
  searchScope,
  searchReady,
  pendingMarks,
  onMark,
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
  canCorrect: boolean
  onOpenStudent: (studentId: string, element: HTMLElement) => void
  onAddStudent?: () => void
  disabled: boolean
  saveError: string
  courseName?: string
  enrollments: import('../shared/neon').Enrollment[]
  students: Student[]
  projected: Projection
  presentCountsByStudentId?: Record<string, number>
  date: string
  save: Save
  enrollmentSearch?: {
    students: Student[]
    status: (studentId: string) => EnrollPresentAttempt['status'] | undefined
    save: (studentId: string) => Promise<boolean>
  }
}) {
  const { t, language } = useLanguage()
  const query = useQueryState()
  const [recordFilter, setRecordFilter] = useState(query.attendanceRecords)
  const showWithoutRecords = query.attendanceRecords === 'without'
  const [retainedRows, setRetainedRows] = useState<
    Partial<Record<string, { status: Status; exiting: boolean; daysPresent: number }>>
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
  const current = useMemo(
    () =>
      new Map(
        projected.attendance
          .filter(({ value }) => value.date === date)
          .map(({ value }) => [value.studentId, value.status]),
      ),
    [projected.attendance, date],
  )
  function effectiveStatus(id: string) {
    const pending = pendingMarks[id]
    return pending ? pending.status : (current.get(id) ?? null)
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
  const teacherName = (student: Student) => teacherNames.get(student.studentId) ?? ''
  const showGroupName = columnCandidates.some(studentGroup)
  const showTeacher = columnCandidates.some(teacherName)
  const rank = useMemo(
    () => createStudentSearch(candidates, { displayName: attendanceStudentName }),
    [candidates],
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
  const counts = useMemo(() => {
    const days = new Set<string>()
    for (const { value } of projected.attendance) if (value.date < date) days.add(value.date)
    // Focused online reads have at most six session dates, including the selected date.
    const recent = new Set([...days].sort().slice(-5))
    return countAttendance(projected.attendance, recent)
  }, [projected.attendance, date])
  const learning = useStudentSearchLearning(searchScope, searchReady ? query.q : '')
  const { preference } = learning
  const matches = useMemo(
    () =>
      searching
        ? rank(query.q, {
            preference,
            attendance: (studentId) => attendancePrior(counts, studentId),
          })
        : regulars,
    [searching, rank, query.q, preference, counts, regulars],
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
        const status =
          showWithoutRecords && retainedRows[student.studentId]
            ? null
            : effectiveStatus(student.studentId)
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
  async function markRow(id: string, status: Status | null, saveMark = () => onMark(id, status)) {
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
    const previousDaysPresent = daysPresent(id)
    rowHolds.current.set(id, hold)
    setRetainedRows((previous) => ({
      ...previous,
      [id]: { status, exiting: false, daysPresent: previousDaysPresent },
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
        [id]: { status, exiting: true, daysPresent: previousDaysPresent },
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
          const hasRecord = effectiveStatus(studentId) !== null
          return showWithoutRecords ? !hasRecord || !!retainedRows[studentId] : hasRecord
        })
  useLayoutEffect(() => {
    if (searchReady && searching)
      learning.observe([...visible, ...unenrolledMatches].map((student) => student.studentId))
  })
  const attendanceRows = visible.map((student) => ({
    id: student.studentId,
    name: attendanceStudentName(student),
    groupName: studentGroup(student),
    teacherName: teacherName(student),
    saved:
      pendingMarks[student.studentId]?.status === null
        ? null
        : (current.get(student.studentId) ?? null),
    draft:
      retainedRows[student.studentId]?.status ?? pendingMarks[student.studentId]?.status ?? null,
  }))
  return (
    <section className="panel attendance-session">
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
            setQuery({ attendanceRecords: value === 'all' ? '' : value, unmarked: '' }, true),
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
          <DirectionProvider direction={language === 'ar' ? 'rtl' : 'ltr'}>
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
              onMark={(id, value) => {
                const status = statusSchema.safeParse(value[0]).data
                if (status) learning.select(id)
                if (status || value.length === 0) void markRow(id, status ?? null)
              }}
              onCorrect={(id) => {
                const record = projected.attendance.find(
                  ({ value }) => value.date === date && value.studentId === id,
                )
                const student = visible.find((item) => item.studentId === id)
                if (record && student) learning.select(id)
                if (record && student) {
                  setCorrection({ id: record.event.id, name: attendanceStudentName(student) })
                  correctionDialog.current?.showModal()
                }
              }}
            />
          </DirectionProvider>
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
                        learning.select(studentId)
                        void markRow(studentId, 'present', () => enrollmentSearch.save(studentId))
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

function RosterStudentStatus({
  active,
  ar,
  compact,
}: {
  active: boolean
  ar: boolean
  compact?: boolean
}) {
  const label = active ? (ar ? 'نشط' : 'Active') : ar ? 'غير نشط' : 'Inactive'
  const Icon = active ? CircleCheck : CircleMinus
  return (
    <span
      className={compact ? 'roster-mobile-status' : 'block'}
      role="img"
      aria-label={label}
      title={label}
    >
      <Icon className="mx-auto" size={20} aria-hidden="true" />
    </span>
  )
}

function RosterView({
  searchScope,
  searchReady,
  students,
  studentCount,
  exportStudents,
  selectedCourse,
  courseSelected,
  courses,
  allEnrollments,
  attendance,
  onOpenStudent,
  userId,
  administrator,
  disabled,
  refresh,
}: {
  searchScope: string
  searchReady: boolean
  userId: string
  administrator: boolean
  disabled: boolean
  refresh: () => Promise<boolean>
  onOpenStudent: (studentId: string, element: HTMLElement) => void
  students: import('../shared/neon').NeonRosterStudent[]
  studentCount: number
  exportStudents: import('../shared/neon').NeonRosterStudent[]
  selectedCourse: import('../shared/neon').Course | undefined
  courseSelected: boolean
  courses: import('../shared/neon').Course[]
  allEnrollments: import('../shared/neon').Enrollment[]
  attendance: { value: Attendance }[]
}) {
  const { t, language } = useLanguage()
  const ar = language === 'ar'
  const query = useQueryState()
  const showStatus = courseSelected || query.rosterStudentStatus === 'all'
  const candidates = useMemo(
    () =>
      !administrator || courseSelected || query.rosterStudentStatus === 'all'
        ? students
        : students.filter((student) => student.active === (query.rosterStudentStatus === 'active')),
    [students, administrator, courseSelected, query.rosterStudentStatus],
  )
  const rank = useMemo(() => createStudentSearch(candidates, { roster: true }), [candidates])
  const contacts = useMemo(
    () => (selectedCourse ? courseContacts(exportStudents) : []),
    [selectedCourse, exportStudents],
  )
  const omitted = exportStudents.length - contacts.length
  const exportLabel = ar ? 'تصدير الطلاب' : 'Export students'
  const exportId = useId()
  const exportPopup = useRef<HTMLDivElement>(null)
  const exportTrigger = useRef<HTMLButtonElement>(null)
  const [exportErrorCourse, setExportErrorCourse] = useState<string | null>(null)
  const attendanceCounts = useMemo(() => countAttendance(attendance), [attendance])
  const learning = useStudentSearchLearning(
    searchScope,
    searchReady && query.rosterView !== 'groups' ? query.q : '',
  )
  const { preference } = learning
  const visibleStudents = useMemo(
    () =>
      rank(query.q, {
        preference,
        attendance: (studentId) => attendancePrior(attendanceCounts, studentId),
      }),
    [rank, query.q, preference, attendanceCounts],
  )
  const exportRoster = async (download: () => void | Promise<void>) => {
    if (!selectedCourse) return
    exportPopup.current?.hidePopover()
    exportTrigger.current?.focus()
    setExportErrorCourse(null)
    try {
      await download()
    } catch {
      setExportErrorCourse(selectedCourse.id)
    }
  }
  const groupNameLabel = ar ? 'اسم المجموعة' : 'Group name'
  const rosterTable = useDataTable('roster', visibleStudents, [
    {
      id: 'first',
      label: ar ? 'الاسم الأول' : 'First name',
      value: (s) => s.firstName ?? s.name,
    },
    {
      id: 'last',
      label: ar ? 'اسم العائلة' : 'Last name',
      value: (s) => withNameQualifier(s.lastName ?? '', s.nameQualifier),
    },
    {
      id: 'phone',
      filterMode: 'literal',
      label: ar ? 'رقم الهاتف' : 'Phone',
      value: (s) => s.whatsapp,
    },
    {
      id: 'attendance',
      label: ar ? 'الحضور' : 'Attendance',
      value: (s) => {
        const count = attendanceCounts.get(s.studentId)
        return count ? (count.present / count.total) * 100 : null
      },
      filterText: (s) => {
        const count = attendanceCounts.get(s.studentId)
        return count
          ? `${((count.present / count.total) * 100).toFixed(1)}%`
          : ar
            ? 'غير مسجل'
            : 'Not recorded'
      },
    },
    {
      id: 'groupName',
      label: groupNameLabel,
      value: studentGroup,
    },
    {
      id: 'courses',
      label: ar ? 'الدورات' : 'Courses',
      value: (s) =>
        courses
          .filter((course) =>
            allEnrollments.some(
              (entry) =>
                entry.studentId === s.studentId && entry.courseId === course.id && entry.active,
            ),
          )
          .map((course) => course.name)
          .join(', ') || (ar ? 'لا يوجد' : 'None'),
    },
    ...(showStatus
      ? [
          {
            id: 'active',
            choices: ar ? ['نشط', 'غير نشط'] : ['Active', 'Inactive'],
            label: ar ? 'الحالة' : courseSelected ? 'Active' : 'Status',
            value: (s: (typeof students)[number]) =>
              s.active ? (ar ? 'نشط' : 'Active') : ar ? 'غير نشط' : 'Inactive',
          },
        ]
      : []),
  ])
  useLayoutEffect(() => {
    if (searchReady && query.q.trim() && query.rosterView !== 'groups')
      learning.observe(rosterTable.rows.map((student) => student.studentId))
  })
  const openResult = (id: string, element: HTMLElement) => {
    learning.select(id)
    onOpenStudent(id, element)
  }
  const count = (
    <p className="roster-count whitespace-nowrap text-sm">
      <strong>{studentCount}</strong> {t('Students')}
    </p>
  )
  return (
    <section className="panel max-[1024px]:py-3">
      {selectedCourse && (
        <div className="roster-sections flex flex-wrap items-center gap-x-3">
          <WorkspaceSectionLinks
            className="grow"
            label={ar ? 'عرض الطلاب' : 'Student view'}
            ar={ar}
            current={query.rosterView}
            sections={[
              {
                id: 'list',
                label: ar ? 'الكل' : 'All',
                href: queryHref({ rosterView: '' }),
                navigate: () => setQuery({ rosterView: '' }, true),
              },
              {
                id: 'groups',
                label: ar ? 'حسب المجموعة' : 'By group',
                href: queryHref({ rosterView: 'groups' }),
                navigate: () => setQuery({ rosterView: 'groups' }, true),
              },
            ]}
          />
          {count}
        </div>
      )}
      <TableToolbar
        model={rosterTable}
        className={`mb-1 min-[1025px]:mb-3 ${selectedCourse ? 'flex-wrap' : ''}`}
        actions={
          selectedCourse ? (
            <>
              <button
                ref={exportTrigger}
                type="button"
                className="icon-button"
                aria-label={exportLabel}
                title={exportLabel}
                popoverTarget={exportId}
              >
                <Download size={20} aria-hidden="true" />
              </button>
              <div
                ref={exportPopup}
                id={exportId}
                popover="auto"
                role="group"
                aria-label={exportLabel}
                className="table-control-popup row-actions-popup"
              >
                <button
                  type="button"
                  onClick={() =>
                    void exportRoster(() =>
                      downloadRosterCsv(selectedCourse.name, rosterRows(exportStudents, ar)),
                    )
                  }
                >
                  CSV
                </button>
                <button
                  type="button"
                  onClick={() =>
                    void exportRoster(() =>
                      downloadRosterExcel(selectedCourse.name, rosterRows(exportStudents, ar)),
                    )
                  }
                >
                  Excel
                </button>
                <button
                  type="button"
                  disabled={!contacts.length}
                  onClick={() =>
                    void exportRoster(() => downloadContacts(selectedCourse.name, contacts))
                  }
                >
                  {ar ? 'جهات الاتصال' : 'Contacts'}
                </button>
                <p role="status" className="px-3 pb-2 text-sm">
                  {ar
                    ? `${contacts.length} جهة اتصال للتصدير، ${omitted} بدون رقم صالح`
                    : `${contacts.length} ready to export, ${omitted} without a usable number`}
                </p>
              </div>
            </>
          ) : (
            count
          )
        }
      >
        <h1 className="title">{t('Your students')}</h1>
      </TableToolbar>
      {selectedCourse?.id === exportErrorCourse && (
        <p role="alert" className="mb-3">
          {ar ? 'تعذر تصدير الطلاب' : 'Could not export students'}
        </p>
      )}
      {(() => {
        const table = (
          rows: typeof rosterTable.rows,
          move?: (student: (typeof rows)[number]) => void,
          moveDisabled = false,
        ) => (
          <div
            className="role-table-scroll"
            role="region"
            aria-label={ar ? 'قائمة الطلاب' : 'Student list'}
            tabIndex={0}
          >
            <table className="mobile-record-table role-table roster-table roster-students-table">
              <colgroup>
                <col className="roster-name-column" />
                <col className="roster-name-column" />
                <col className="roster-phone-column" />
                <col className="roster-summary-column" />
                <col className="roster-group-column" />
                <col className="roster-courses-column" />
                {showStatus && <col className="roster-active-column" />}
                <col className="roster-actions-column" />
              </colgroup>
              <TableHeader model={rosterTable} actions />
              <tbody>
                {rows.map((student) => (
                  <tr key={student.studentId} data-student-id={student.studentId}>
                    <td
                      className="roster-student-name"
                      data-label={ar ? 'الاسم الأول' : 'First name'}
                    >
                      <button
                        type="button"
                        className="roster-first-name student-name-link"
                        aria-label={student.nameQualifier ? studentDisplayName(student) : undefined}
                        onClick={(event) => openResult(student.studentId, event.currentTarget)}
                      >
                        <bdi>{student.firstName ?? student.name}</bdi>
                      </button>
                      {showStatus && (
                        <RosterStudentStatus active={student.active} ar={ar} compact />
                      )}
                      {move && (
                        <button
                          type="button"
                          className="icon-button"
                          aria-haspopup="dialog"
                          disabled={moveDisabled}
                          aria-label={
                            ar
                              ? `نقل ${studentDisplayName(student)} إلى مجموعة`
                              : `Move ${studentDisplayName(student)} to group`
                          }
                          title={
                            ar
                              ? `نقل ${studentDisplayName(student)} إلى مجموعة`
                              : `Move ${studentDisplayName(student)} to group`
                          }
                          onClick={() => move(student)}
                        >
                          <ArrowRightLeft size={20} aria-hidden="true" />
                        </button>
                      )}
                      <button
                        type="button"
                        className="icon-button roster-mobile-open"
                        aria-label={`${t('Open student')}: ${studentDisplayName(student)}`}
                        title={t('Open student')}
                        onClick={(event) => openResult(student.studentId, event.currentTarget)}
                      >
                        <bdi>{studentDisplayName(student)}</bdi>
                        <ChevronRight
                          className="icon-directional shrink-0"
                          size={20}
                          aria-hidden="true"
                        />
                      </button>
                    </td>
                    <td className="roster-last-name" data-label={ar ? 'اسم العائلة' : 'Last name'}>
                      <bdi>{withNameQualifier(student.lastName || '—', student.nameQualifier)}</bdi>
                    </td>
                    <td
                      className="roster-field roster-student-phone"
                      data-label={ar ? 'رقم الهاتف' : 'Phone'}
                    >
                      <Phone
                        className="roster-field-icon"
                        role="img"
                        aria-label={ar ? 'رقم الهاتف' : 'Phone'}
                      />
                      {student.whatsapp ? (
                        <PhoneNumber value={student.whatsapp} />
                      ) : ar ? (
                        'غير متوفر'
                      ) : (
                        'Not provided'
                      )}
                    </td>
                    <td className="roster-field" data-label={ar ? 'الحضور' : 'Attendance'}>
                      <ClipboardCheck
                        className="roster-field-icon"
                        role="img"
                        aria-label={ar ? 'الحضور' : 'Attendance'}
                      />
                      {(() => {
                        const records = attendance.filter(
                          ({ value }) => value.studentId === student.studentId,
                        )
                        if (!records.length) return ar ? 'غير مسجل' : 'Not recorded'
                        const present = records.filter(
                          ({ value }) => value.status === 'present',
                        ).length
                        return (
                          <span>
                            <strong className="tabular-nums">
                              <bdi>{((present / records.length) * 100).toFixed(1)}%</bdi>
                            </strong>
                            <small className="roster-session-count">
                              <span>{ar ? 'الجلسات المسجلة' : 'Recorded sessions'}: </span>
                              {records.length}
                            </small>
                          </span>
                        )
                      })()}
                    </td>
                    <td className="roster-field" data-label={groupNameLabel}>
                      <UsersRound
                        className="roster-field-icon"
                        role="img"
                        aria-label={groupNameLabel}
                      />
                      {studentGroup(student) ? (
                        <bdi className="table-pill">{studentGroup(student)}</bdi>
                      ) : (
                        <span className="muted">—</span>
                      )}
                    </td>
                    <td className="roster-field" data-label={ar ? 'الدورات' : 'Courses'}>
                      <BookOpen
                        className="roster-field-icon"
                        role="img"
                        aria-label={ar ? 'الدورات' : 'Courses'}
                      />
                      {(() => {
                        const names = courses.filter((course) =>
                          allEnrollments.some(
                            (entry) =>
                              entry.studentId === student.studentId &&
                              entry.courseId === course.id &&
                              entry.active,
                          ),
                        )
                        return names.length ? (
                          <>
                            <div className="roster-courses-desktop">
                              {names.map((course) => (
                                <span key={course.id} className="roster-course-badge" dir="auto">
                                  {course.name}
                                </span>
                              ))}
                            </div>
                            <details className="roster-courses-mobile">
                              <summary
                                aria-label={
                                  ar ? `الدورات (${names.length})` : `Courses (${names.length})`
                                }
                              >
                                {names.length}
                              </summary>
                              <div>
                                {names.map((course) => (
                                  <span key={course.id} className="roster-course-badge" dir="auto">
                                    {course.name}
                                  </span>
                                ))}
                              </div>
                            </details>
                          </>
                        ) : ar ? (
                          'لا يوجد'
                        ) : (
                          'None'
                        )
                      })()}
                    </td>
                    {showStatus && (
                      <td
                        className="roster-student-status"
                        data-label={ar ? 'الحالة' : courseSelected ? 'Active' : 'Status'}
                      >
                        <RosterStudentStatus active={student.active} ar={ar} />
                      </td>
                    )}
                    <td className="roster-desktop-action" data-label={ar ? 'الإجراءات' : 'Actions'}>
                      <button
                        type="button"
                        className="icon-button"
                        aria-label={t('Open student')}
                        title={t('Open student')}
                        onClick={(event) => openResult(student.studentId, event.currentTarget)}
                      >
                        <UserRound
                          size={20}
                          strokeWidth={1.6}
                          aria-hidden="true"
                          focusable="false"
                        />
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )
        return selectedCourse && query.rosterView === 'groups' ? (
          <GroupedRoster
            key={`${userId}:${selectedCourse.id}`}
            courseId={selectedCourse.id}
            userId={userId}
            administrator={administrator}
            disabled={disabled}
            refresh={refresh}
            rows={rosterTable.rows}
            renderTable={table}
            ar={ar}
          />
        ) : (
          table(rosterTable.rows)
        )
      })()}
      {!visibleStudents.length && <Empty text={t('No assigned students match this view.')} />}
    </section>
  )
}
function TeacherStudentForm({
  student,
  disabled,
  saveStudentProfile,
  cancel,
}: {
  student: import('../shared/neon').NeonRosterStudent
  disabled: boolean
  saveStudentProfile: SaveStudentProfile
  cancel: () => void
}) {
  const { language } = useLanguage()
  const ar = language === 'ar'
  const [expected] = useState(() => ({
    firstName: student.firstName ?? student.name,
    lastName: student.lastName ?? '',
    group: student.group,
    whatsapp: student.whatsapp ?? null,
    location: student.location ?? null,
    birthYear: student.birthYear ?? null,
  }))
  const [firstName, setFirstName] = useState(student.firstName ?? student.name)
  const [lastName, setLastName] = useState(student.lastName ?? '')
  const group = student.group
  const [whatsapp, setWhatsapp] = useState(student.whatsapp ?? '')
  const [location, setLocation] = useState(student.location ?? '')
  const [birthYear, setBirthYear] = useState(student.birthYear?.toString() ?? '')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  return (
    <form
      className="role-editor"
      onSubmit={(event) => {
        event.preventDefault()
        if (disabled || busy) return
        const input = teacherStudentUpdateSchema.safeParse({
          studentId: student.studentId,
          firstName,
          lastName,
          group,
          whatsapp: whatsapp.trim() || null,
          location: location.trim() || null,
          birthYear: birthYear ? Number(birthYear) : null,
          expected,
        })
        if (!input.success) {
          setError(
            ar
              ? '\u062a\u062d\u0642\u0642 \u0645\u0646 \u0627\u0644\u0645\u0639\u0644\u0648\u0645\u0627\u062a'
              : 'Check the entered information',
          )
          return
        }
        setBusy(true)
        void saveStudentProfile(input.data)
          .then((success) => {
            if (success) cancel()
            else
              setError(
                ar
                  ? '\u062a\u0639\u0630\u0631 \u0627\u0644\u062d\u0641\u0638'
                  : 'Could not save. Please try again.',
              )
          })
          .catch(() =>
            setError(
              ar
                ? '\u062a\u0639\u0630\u0631 \u0627\u0644\u062d\u0641\u0638'
                : 'Could not save. Please try again.',
            ),
          )
          .finally(() => setBusy(false))
      }}
    >
      <div className="role-fields">
        <label>
          {ar ? '\u0627\u0644\u0627\u0633\u0645 \u0627\u0644\u0623\u0648\u0644' : 'First name'}
          <input
            required
            maxLength={200}
            dir="auto"
            value={firstName}
            onChange={(e) => setFirstName(e.target.value)}
          />
        </label>
        <label>
          {ar ? '\u0627\u0633\u0645 \u0627\u0644\u0639\u0627\u0626\u0644\u0629' : 'Last name'}
          <input
            maxLength={200}
            dir="auto"
            value={lastName}
            onChange={(e) => setLastName(e.target.value)}
          />
        </label>
        <label>
          {ar ? '\u0631\u0642\u0645 \u0648\u0627\u062a\u0633\u0627\u0628' : 'WhatsApp number'}
          <input
            type="tel"
            maxLength={40}
            dir="ltr"
            value={whatsapp}
            onChange={(e) => setWhatsapp(e.target.value)}
          />
        </label>
        <label>
          {ar ? '\u0627\u0644\u0645\u0646\u0637\u0642\u0629' : 'Location'}
          <input
            maxLength={200}
            dir="auto"
            value={location}
            onChange={(e) => setLocation(e.target.value)}
          />
        </label>
        <label>
          {ar ? '\u0633\u0646\u0629 \u0627\u0644\u0645\u064a\u0644\u0627\u062f' : 'Birth year'}
          <input
            type="number"
            min={1900}
            max={maximumBirthYear}
            value={birthYear}
            onChange={(e) => setBirthYear(e.target.value)}
          />
        </label>
      </div>
      {error && <p role="alert">{error}</p>}
      <button className="primary" disabled={disabled || busy}>
        {ar ? '\u062d\u0641\u0638' : 'Save'}
      </button>{' '}
      <button className="secondary" type="button" disabled={busy} onClick={cancel}>
        {ar ? '\u0625\u0644\u063a\u0627\u0621' : 'Cancel'}
      </button>
    </form>
  )
}

function Summary({
  students,
  projected,
  summary,
  course,
  enrollments,
  onOpenStudent,
  scope,
  userId,
  dawn,
}: {
  students: Student[]
  projected: Projection
  summary?: NotebookSummary
  course: Course | undefined
  enrollments: Enrollment[]
  onOpenStudent: (studentId: string, trigger: HTMLElement) => void
  scope: string
  userId: string
  dawn: boolean
}) {
  const { t, language } = useLanguage()
  const ar = language === 'ar'
  const [presentOnly, setPresentOnly] = useState(false)
  const [selectedDaysBucket, setSelectedDaysBucket] = useState<number | null>(null)
  const totals = new Map(
    students.map((student) => [student.studentId, { present: 0, absent: 0, excused: 0, notes: 0 }]),
  )
  const attendance = new Map(
    summary?.attendance.map((record) => [attendanceScopeKey(record.value), record]),
  )
  for (const [key, { value, event }] of projected.attendanceVersions) {
    if (value) {
      const receivedTime = Date.parse(event.receivedAt)
      attendance.set(key, {
        value,
        receivedAtMinute: Number.isFinite(receivedTime)
          ? Math.floor(receivedTime / 60_000)
          : undefined,
      })
    } else attendance.delete(key)
  }
  const records = [...attendance.values()].filter(({ value }) => totals.has(value.studentId))
  for (const { value } of records) {
    const counts = totals.get(value.studentId)
    if (counts) counts[value.status]++
  }
  if (summary) {
    for (const [studentId, count] of summary.noteCounts) {
      const counts = totals.get(studentId)
      if (counts) counts.notes = count
    }
  }
  for (const { value } of projected.notes) {
    const counts = totals.get(value.studentId)
    if (counts) counts.notes++
  }
  const count = (student: Student, column: Status | 'notes') =>
    totals.get(student.studentId)?.[column] ?? 0
  const orderedStudents = [...students].sort(
    (a, b) =>
      count(b, 'present') - count(a, 'present') ||
      count(b, 'absent') - count(a, 'absent') ||
      count(b, 'excused') - count(a, 'excused') ||
      count(b, 'notes') - count(a, 'notes') ||
      studentDisplayName(a).localeCompare(studentDisplayName(b), language),
  )
  const showPresenceFilter =
    students.some((student) => count(student, 'present') > 0) &&
    students.some((student) => count(student, 'present') === 0)
  const summaryTable = useDataTable('summary', orderedStudents, [
    { id: 'student', label: t('Student'), value: studentDisplayName },
    ...statuses.map((status) => ({
      id: status,
      label: t(status),
      value: (student: Student) => count(student, status),
    })),
    {
      id: 'notes',
      label: t('Notes'),
      value: (student) => count(student, 'notes'),
    },
  ])
  const visibleRows = summaryTable.rows.filter((student) => {
    const present = count(student, 'present')
    return (
      (!showPresenceFilter || !presentOnly || present > 0) &&
      (selectedDaysBucket === null || present === selectedDaysBucket)
    )
  })
  return (
    <section className="panel @container/overview">
      <TableToolbar
        model={summaryTable}
        actions={dawn ? <DawnReport userId={userId} ar={ar} /> : undefined}
        className="mb-6 @min-[72rem]/overview:mb-4"
      >
        <h1 className="title">{t('Attendance overview')}</h1>
      </TableToolbar>
      <SummaryKpiStrip students={students} records={records} />

      <div className="@min-[72rem]/overview:grid @min-[72rem]/overview:grid-cols-[28rem_minmax(0,1fr)] @min-[72rem]/overview:items-start @min-[72rem]/overview:gap-6">
        <div className="min-w-0">
          <AttendanceChartExport students={students} attendance={records} scope={scope} />
          <SummaryInsights
            courseId={course?.id}
            userId={userId}
            students={students}
            records={records}
            histogram={attendanceHistogram(Array.from(totals.values(), ({ present }) => present))}
            course={course}
            enrollments={enrollments}
            selectedDaysBucket={selectedDaysBucket}
            onSelectDaysBucket={setSelectedDaysBucket}
            onOpenStudent={onOpenStudent}
          />
        </div>
        <div
          className="mt-3 min-w-0 overflow-x-auto @min-[72rem]/overview:mt-0"
          role="region"
          aria-label={t('Attendance overview')}
          tabIndex={0}
        >
          {(showPresenceFilter || selectedDaysBucket !== null) && (
            <div className="mb-2 flex flex-wrap items-center gap-2">
              {showPresenceFilter && (
                <>
                  <Button
                    className="summary-filter-chip"
                    aria-pressed={!presentOnly}
                    onClick={() => setPresentOnly(false)}
                  >
                    {ar ? 'الكل' : 'All'}
                  </Button>
                  <Button
                    className="summary-filter-chip"
                    aria-pressed={presentOnly}
                    onClick={() => setPresentOnly(true)}
                  >
                    {ar ? 'الحاضرون فقط' : 'Present only'}
                  </Button>
                </>
              )}
              {selectedDaysBucket !== null && (
                <Button
                  className="summary-filter-chip summary-filter-chip-active"
                  onClick={() => setSelectedDaysBucket(null)}
                  title={ar ? 'إزالة تصفية أيام الحضور' : 'Remove days present filter'}
                >
                  {ar
                    ? `أيام الحضور: ${selectedDaysBucket}`
                    : `Days present: ${selectedDaysBucket}`}
                  <X size={16} aria-hidden="true" />
                </Button>
              )}
            </div>
          )}
          <table className="mobile-record-table role-table summary-table table-fixed text-sm">
            <TableHeader model={summaryTable} />
            <tbody>
              {visibleRows.map((student) => {
                const group = student.groupName || student.group
                const notes = count(student, 'notes')
                return (
                  <tr key={student.studentId}>
                    <th scope="row" className="record-title font-medium">
                      <bdi>{studentDisplayName(student)}</bdi>
                      {group && <bdi className="summary-student-group table-pill">{group}</bdi>}
                    </th>
                    {statuses.map((status) => {
                      const value = count(student, status)
                      return (
                        <td
                          data-label={t(status)}
                          key={status}
                          className={value ? `summary-cell-${status}` : 'summary-cell-zero'}
                        >
                          {value}
                        </td>
                      )
                    })}
                    <td data-label={t('Notes')} className={notes ? undefined : 'summary-cell-zero'}>
                      {notes}
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
          {visibleRows.length === 0 &&
            ((showPresenceFilter && presentOnly) || selectedDaysBucket !== null) && (
              <p className="muted mt-2">{ar ? 'لا يوجد طلاب مطابقون.' : 'No matching students.'}</p>
            )}
        </div>
      </div>
    </section>
  )
}

function History({
  projected,
  students,
  save,
  inSettings,
  page,
}: {
  projected: Projection
  students: Student[]
  save: Save
  inSettings: boolean
  page?: { nextBefore: string | null }
}) {
  const { t, language } = useLanguage()
  const [target, setTarget] = useState('')
  const [expandedRecords, setExpandedRecords] = useState<string[]>([])
  const [reason, setReason] = useState('')
  const query = useQueryState()
  const ids = new Set(students.map((student) => student.studentId))
  const visible = projected.events.filter((event) => {
    const payload = event.payload
    if (query.student && !page) {
      if (payload.kind === 'reversal') {
        const target = projected.events.find((item) => item.id === payload.targetId)
        return (
          !!target &&
          target.payload.kind !== 'reversal' &&
          target.payload.studentId === query.student
        )
      }
      return payload.studentId === query.student
    }
    return (
      (!query.q && !query.group) ||
      payload.kind === 'reversal' ||
      !payload.studentId ||
      ids.has(payload.studentId)
    )
  })
  const Heading = inSettings ? 'h2' : 'h1'
  return (
    <section className="panel">
      <Heading className="title">{t('History & corrections')}</Heading>
      {page && (query.q || query.group || query.student) && (
        <label className="block max-w-md mt-3">
          {language === 'ar' ? 'ابحث في السجل الكامل باسم الطالب' : 'Search all history by student'}
          <select
            value={query.student}
            onChange={(event) => {
              const student = event.target.value
              setQuery(student ? { student } : { student: '', q: '', group: '' })
            }}
          >
            <option value="">{language === 'ar' ? 'اختر طالبًا' : 'Choose a student'}</option>
            {students.map((student) => (
              <option key={student.studentId} value={student.studentId}>
                {studentDisplayName(student)}
              </option>
            ))}
          </select>
        </label>
      )}
      <p className="muted mt-2 mb-6">
        {t(
          'Undo appends a correction. The original stays in the record. Undoing the latest attendance restores the previous status.',
        )}{' '}
        {projected.duplicates > 0
          ? language === 'ar'
            ? `تم احتساب ${projected.duplicates} عمليات إرسال مكررة مرة واحدة.`
            : `${projected.duplicates} duplicate deliveries were counted once.`
          : ''}
      </p>
      {target && (
        <form
          className="mb-6 space-y-3 rounded-lg border border-amber-300 bg-amber-50 p-4"
          onSubmit={async (event) => {
            event.preventDefault()
            if (await save([{ kind: 'reversal', targetId: target, reason }])) {
              setTarget('')
              setReason('')
            }
          }}
        >
          <p>
            {t('Undo record')} <code className="break-all">{target}</code>
          </p>
          <label>
            {t('Reason')}
            <input
              required
              maxLength={1000}
              value={reason}
              onChange={(event) => setReason(event.target.value)}
            />
          </label>
          <div className="flex gap-3">
            <button className="primary">{t('Append correction')}</button>
            <button type="button" className="secondary" onClick={() => setTarget('')}>
              {t('Cancel')}
            </button>
          </div>
        </form>
      )}
      {!visible.length && (
        <Empty text={t('New attendance, notes and student changes will appear here.')} />
      )}
      <ol className="divide-y divide-slate-100">
        {visible.toReversed().map((event) => (
          <li key={event.id} className="flex flex-wrap items-start justify-between gap-3 py-4">
            <div className="min-w-0 flex-1">
              {event.payload.kind === 'student' ? (
                <dl className="grid grid-cols-3 gap-2 break-words">
                  <div>
                    <dt>{t('Student')}</dt>
                    <dd dir="auto">{event.payload.name}</dd>
                  </div>
                  <div>
                    <dt>{language === 'ar' ? 'الحالة' : 'Status'}</dt>
                    <dd>{t(event.payload.active ? 'active' : 'inactive')}</dd>
                  </div>
                </dl>
              ) : (
                <p dir="auto" className="font-medium">
                  {describeEvent(event, projected.students, t)}
                </p>
              )}
              <p className="muted mt-1">
                <bdi>{event.actor}</bdi> ·{' '}
                {event.receivedAt
                  ? `${event.receivedAt} (server)`
                  : `${event.clientTime} (${t('device')})`}
                {projected.reversed.has(event.id) ? ` · ${t('Undone')}` : ''}
              </p>
              {expandedRecords.includes(event.id) && (
                <pre
                  dir="ltr"
                  className="mt-2 text-start text-xs text-slate-500 whitespace-pre-wrap break-all"
                >
                  {JSON.stringify(event, null, 2)}
                </pre>
              )}
            </div>
            <RowActions
              name={language === 'ar' ? 'السجل' : 'record'}
              ar={language === 'ar'}
              actions={[
                {
                  label: t('Record details'),
                  onClick: () =>
                    setExpandedRecords((items) =>
                      items.includes(event.id)
                        ? items.filter((id) => id !== event.id)
                        : [...items, event.id],
                    ),
                },
                ...(event.payload.kind !== 'reversal' && !projected.reversed.has(event.id)
                  ? [{ label: t('Undo'), onClick: () => setTarget(event.id) }]
                  : []),
              ]}
            />
          </li>
        ))}
      </ol>
      {page && (query.before || page.nextBefore) && (
        <nav
          className="mt-4 flex flex-wrap gap-2"
          aria-label={language === 'ar' ? 'صفحات السجل' : 'History pages'}
        >
          {query.before && (
            <button className="secondary" onClick={() => setQuery({ before: '' }, true)}>
              {language === 'ar' ? 'أحدث السجلات' : 'Newest records'}
            </button>
          )}
          {page.nextBefore && (
            <button
              className="secondary"
              onClick={() => setQuery({ before: page.nextBefore ?? '' }, true)}
            >
              {language === 'ar' ? 'سجلات أقدم' : 'Older records'}
            </button>
          )}
        </nav>
      )}
    </section>
  )
}
function describeEvent(
  event: LedgerEvent,
  students: Student[],
  t: (text: TranslationKey) => string,
) {
  const value = event.payload
  if (value.kind === 'reversal') return `${t('Correction')}: ${value.reason}`
  const student = students.find((student) => student.studentId === value.studentId)
  const name = student ? studentDisplayName(student) : t('General / unknown student')
  if (value.kind === 'student')
    return `${t('Student')}: ${value.name} · ${t(value.active ? 'active' : 'inactive')}`
  if (value.kind === 'attendance')
    return `${name} · ${value.date} · ${t(value.status === null ? 'Not marked' : normalizeStatus(value.status))}`
  return `${name} · ${value.date} · #${value.tags.join(' #')} · ${value.text}`
}
function Empty({ text }: { text: string }) {
  return <p className="rounded-lg bg-slate-50 p-5 text-slate-600">{text}</p>
}
