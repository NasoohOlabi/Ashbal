import { GuardianAccess } from './GuardianAccess'
import { newEditVersion } from './accountRequest'
import { courseNameAr, courseNameEn } from './brand/names'
import { QrCards } from './QrCards'
import { WorkspaceBackButton } from './WorkspaceBackButton'
import { CopyableInvitation, InviteAccounts, type Invitation } from './InviteAccounts'
import { PhoneNumber } from './PhoneNumber'
import { StudentContactPhones } from './StudentContactPhones'
import { StudentCourseMemberships } from './StudentCourseMemberships'
import {
  studentContactPhoneChanges,
  studentContactPhoneValues,
  studentPhoneDraft,
  studentPhoneRows,
  studentPhoneSaveValues,
  studentPrimaryPhone,
  type PhoneField,
} from './studentContactPhoneValues'
import { TableHeader, TableToolbar } from './DataTable'
import { matchesStudentName, studentDisplayName, studentNameColumns } from './studentSearch'
import { useDataTable } from './useDataTable'
import { AlertDialog } from '@base-ui/react/alert-dialog'
import {
  ChevronDown,
  Copy,
  KeyRound,
  Link2,
  Pencil,
  Plus,
  RefreshCw,
  Save,
  Trash2,
  UserRoundCheck,
  UserRoundPlus,
  UserRoundX,
} from 'lucide-react'
import { useDeferredValue, useEffect, useId, useRef, useState, type ReactNode } from 'react'
import { z } from 'zod'
import { invitationResponseSchema } from '../shared/invitations'
import {
  studentTrashActionSchema,
  studentTrashPath,
  studentTrashResultSchema,
  type StudentTrashAction,
} from '../shared/studentTrash'
import {
  accountProfileLabel,
  neonAdminBoardSchema,
  neonAdminDisableSchema,
  neonAdminGrantSchema,
  neonAdminGeneratedPasswordResetResponseSchema,
  neonAdminRosterGrantSchema,
  neonAdminStudentSchema,
  type StudentNameError,
  type StudentNameIssue,
} from '../shared/neon'
import { normalizeNameKey } from '../shared/studentNameKey'
import { useLanguage } from './useLanguage'
import { useWorkspaceToast } from './useWorkspaceToast'
import type { Profile } from './ProfileMenu'
import { WorkspaceNavigation } from './WorkspaceNavigation'
import { WorkspacePageHeader } from './WorkspacePageHeader'
import { ConfirmStudentTrash, StudentTrash } from './StudentTrash'
import { NeonRequestError, request } from './neon'
import { pointDigits } from './pointPages'
import { useRecordDraft } from './useRecordDraft'
import {
  hasActiveDuplicate,
  inactiveStudentMatches,
  studentNameErrorMessage,
  type InactiveStudentMatches,
} from './studentNameErrors'
import { StudentDuplicateWarning } from './StudentDuplicateWarning'
import { StudentNameHint } from './StudentNameHint'
import { useStudentNameSuggestions } from './StudentNameSuggestions'
import type { CachedAccess } from './offlineAccess'
import { workspaceChangeSchema } from '../shared/workspaceEdits'
import { useWorkspaceEdits } from './useWorkspaceEdits'
import { useAdminBoardReplica } from './useRoleReplica'
import { openStaffChanges, useStaffReplica } from './staffReplicaContext'
import {
  backToSettings,
  openChildView,
  queryHref,
  returnToParent,
  setQuery,
  settingsDestination,
  useQueryState,
  studentStatusSchema,
  type RosterTeacherView,
} from './queryState'
import { TeacherProfiles } from './TeacherProfiles'
import { RosterPhotoThumbnail } from './RosterPhoto'
import { useRosterPhotoIndex } from './rosterPhotos'

type Board = z.infer<typeof neonAdminBoardSchema>
type Account = Board['accounts'][number]
type Student = Board['students'][number]
const maximumBirthYear = new Date().getFullYear()
const studentsSettings = {
  view: 'settings',
  settingsSection: 'students',
  account: '',
  student: '',
  rosterTeacher: '',
  rosterTeacherView: '',
}
export type NewStudentContext =
  | { kind: 'roster' }
  | { kind: 'course'; courseId: string }
  | { kind: 'attendance'; courseId: string; date: string }

function administrationConnectionMessage(ar: boolean) {
  return ar
    ? `اتصل ب${courseNameAr} لحفظ تغييرات الإدارة.`
    : `Connect to the ${courseNameEn} to save administration changes.`
}

export function OfflineAdministrationWarning({ cached }: { cached?: CachedAccess }) {
  const { language } = useLanguage()
  const notify = useWorkspaceToast()
  const connectionRequired = administrationConnectionMessage(language === 'ar')
  const disconnected = cached?.offline
  useEffect(() => {
    if (disconnected === undefined) return
    const warn = () =>
      notify({ id: 'settings-offline', kind: 'warning', message: connectionRequired })
    if (disconnected) {
      warn()
      return
    }
    const timer = setTimeout(warn, 400)
    return () => clearTimeout(timer)
  }, [disconnected, connectionRequired, notify])
  return null
}

function StudentRows({
  rows,
  children,
}: {
  rows: Student[]
  children: (row: Student) => ReactNode
}) {
  // On save-and-return, yield after the first screen. Search, sort and
  // totals still use the full register, including inactive students.
  const showAll = useDeferredValue(true, rows.length <= 64)
  return (showAll ? rows : rows.slice(0, 32)).map(children)
}

export function AdminConsole({
  userId,
  canWrite,
  signOut,
  profile,
  cached,
  newStudent,
}: {
  userId: string
  canWrite: boolean
  signOut: () => void
  profile: Profile
  cached?: CachedAccess
  newStudent?: NewStudentContext
}) {
  const { language, t, errorMessage } = useLanguage()
  const notify = useWorkspaceToast()
  const ar = language === 'ar'
  const createAccountsLabel = ar ? 'إنشاء حسابات' : 'Create accounts'
  const addStudentLabel = t('Add student')
  const addTeacherLabel = ar ? 'إضافة معلم' : 'Add teacher'
  const searchLabel = t('Find a student')
  const editLabel = ar ? 'تعديل' : 'Edit'
  const query = useQueryState()
  const { data: board, error: boardError, refresh } = useAdminBoardReplica()
  const ledger = useStaffReplica()
  const hasChanges = ledger.offlinePendingCount > 0
  const offline = Boolean(cached)
  const { delivery } = useWorkspaceEdits()
  const readOnly = !canWrite || (offline && !delivery)
  const connectionRequired = administrationConnectionMessage(ar)
  const [busy, setBusy] = useState(false)
  const inviting = query.settingsSection === 'teacher-invites'
  const [inviteSending, setInviteSending] = useState(false)
  const initialCreateStudent = newStudent !== undefined
  const creating = initialCreateStudent
  const courseId = newStudent && newStudent.kind !== 'roster' ? newStudent.courseId : ''
  const attendanceDate = newStudent?.kind === 'attendance' ? newStudent.date : undefined
  const courseName = ledger.courses.find((course) => course.id === courseId)?.name ?? ''
  const attendanceUnavailable =
    attendanceDate !== undefined && (!attendanceDate || !courseId || (ledger.loaded && !courseName))
  const attendanceReadOnly =
    attendanceDate !== undefined &&
    (!ledger.loaded ||
      (ledger.offline && !delivery) ||
      ledger.invalidSnapshot ||
      !ledger.snapshotTeacher?.canWrite)
  const courseError = courseId && !courseName ? ledger.error : ''
  const loadError = board && !cached?.offline ? boardError || courseError : ''
  const loadMessage = loadError ? errorMessage(loadError) : ''
  useEffect(() => {
    if (loadMessage) notify({ kind: 'error', message: loadMessage })
  }, [loadMessage, notify])
  const [enrollmentId] = useState(() => crypto.randomUUID())
  const [attendanceIdentity] = useState(() =>
    attendanceDate ? { id: crypto.randomUUID(), clientTime: new Date().toISOString() } : undefined,
  )
  const directAccountId = initialCreateStudent ? '' : query.account
  const directAccount = board?.accounts.find(({ authUserId }) => authUserId === directAccountId)
  const directRosterAccount = Boolean(
    directAccount &&
    (directAccount.rosterProvisioned ||
      board?.students.some(({ authUserId }) => authUserId === directAccountId) ||
      board?.teacherDirectory.some(({ authUserId }) => authUserId === directAccountId)),
  )
  const editingStudentId = initialCreateStudent || directAccountId ? '' : query.student
  const activeEditing = board?.students.find((student) => student.studentId === editingStudentId)
  const teacherView = query.rosterTeacherView
  const teacherFromHub = query.settingsSection === 'hub' && teacherView === 'new'
  const selectedSection =
    initialCreateStudent || directAccountId || editingStudentId
      ? 'students'
      : teacherFromHub || inviting
        ? 'teachers'
        : query.settingsSection
  const teacherSettings = selectedSection === 'teachers'
  const trashSettings = selectedSection === 'student-trash'
  const trashQuery = { settingsSection: 'student-trash', student: '' }
  const studentsBackLabel = ar ? 'العودة إلى الطلاب' : 'Back to students'
  const trashBack = {
    label: studentsBackLabel,
    onClick: () => returnToParent({ settingsSection: 'students' }),
  }
  const teacherList = teacherSettings && teacherView === 'list'
  const settingsBack = backToSettings(ar)
  function navigateTeachers(mode: RosterTeacherView, id = query.rosterTeacher) {
    const values = {
      settingsSection: 'teachers',
      rosterTeacherView: mode === 'list' ? '' : mode,
      rosterTeacher: mode === 'list' || mode === 'new' ? '' : id,
    }
    if (mode === 'list' && teacherFromHub) settingsBack.onClick()
    else if (mode === 'list' && teacherView === 'remove') returnToParent(values, 2)
    else if (mode === 'list' || (mode === 'edit' && teacherView === 'remove'))
      returnToParent(values)
    else openChildView(values)
  }
  const teacherBack =
    teacherSettings && teacherView !== 'list'
      ? teacherFromHub
        ? settingsBack
        : {
            label:
              teacherView === 'remove'
                ? ar
                  ? '\u0627\u0644\u0639\u0648\u062f\u0629 \u0625\u0644\u0649 \u0627\u0644\u0645\u0639\u0644\u0645'
                  : 'Back to teacher'
                : ar
                  ? '\u0627\u0644\u0639\u0648\u062f\u0629 \u0625\u0644\u0649 \u0627\u0644\u0645\u0639\u0644\u0645\u064a\u0646'
                  : 'Back to teachers',
            onClick: () => navigateTeachers(teacherView === 'remove' ? 'edit' : 'list'),
          }
      : undefined
  const studentFormOpen = creating || !!editingStudentId
  const showStudentTable = !studentFormOpen
  const photoUserId = offline || ledger.offline ? undefined : userId
  const [photoRefresh, setPhotoRefresh] = useState(0)
  const studentPhotoIds = useRosterPhotoIndex(
    'student',
    board && selectedSection === 'students' && !directAccountId && showStudentTable
      ? photoUserId
      : undefined,
    photoRefresh,
  )
  const studentFromHub = newStudent?.kind === 'roster' && query.settingsSection === 'hub'
  const returnFromNewStudent = () =>
    returnToParent(
      attendanceDate !== undefined
        ? { view: 'notebook', tab: 'attendance', courseView: '', student: '' }
        : courseId
          ? { view: 'courses', courseView: 'students' }
          : query.settingsSection === 'students'
            ? studentsSettings
            : studentFromHub
              ? settingsDestination('hub')
              : { view: 'notebook' },
    )
  const editingFromProfile = query.view === 'edit-student'
  const returnFromStudentEdit = () =>
    returnToParent(editingFromProfile ? { view: 'student' } : studentsSettings)
  const teachersBackLabel = ar ? 'العودة إلى المعلمين' : 'Back to teachers'
  const returnFromInvitation = () => {
    returnToParent({ view: 'settings', settingsSection: 'teachers' })
    void refresh()
  }
  const back = initialCreateStudent
    ? {
        label:
          attendanceDate !== undefined
            ? t('Back to attendance')
            : studentFromHub
              ? settingsBack.label
              : courseId
                ? ar
                  ? '\u0627\u0644\u0639\u0648\u062f\u0629 \u0625\u0644\u0649 \u0637\u0644\u0627\u0628 \u0627\u0644\u062f\u0648\u0631\u0629'
                  : 'Back to course students'
                : query.settingsSection === 'students' || query.tab === 'roster'
                  ? ar
                    ? '\u0627\u0644\u0639\u0648\u062f\u0629 \u0625\u0644\u0649 \u0627\u0644\u0637\u0644\u0627\u0628'
                    : 'Back to students'
                  : ar
                    ? '\u0627\u0644\u0639\u0648\u062f\u0629 \u0625\u0644\u0649 \u0627\u0644\u0631\u0626\u064a\u0633\u064a\u0629'
                    : 'Back to dashboard',
        onClick: returnFromNewStudent,
      }
    : directAccountId
      ? {
          label: studentsBackLabel,
          onClick: () => returnToParent(studentsSettings),
        }
      : editingStudentId
        ? {
            label: editingFromProfile
              ? ar
                ? 'العودة إلى الطالب'
                : 'Back to student'
              : studentsBackLabel,
            onClick: returnFromStudentEdit,
          }
        : inviting
          ? inviteSending
            ? undefined
            : { label: teachersBackLabel, onClick: returnFromInvitation }
          : settingsBack
  const studentTable = useDataTable(
    'admin-students',
    (showStudentTable ? (board?.students ?? []) : []).filter(
      (student) =>
        (query.studentStatus === 'all' || student.active === (query.studentStatus === 'active')) &&
        matchesStudentName(
          studentDisplayName(student),
          query.adminStudentSearch,
          student.firstName,
          student.lastName,
        ),
    ),
    [
      {
        id: 'first',
        filterMode: 'studentName',
        label: ar ? 'الاسم الأول' : 'First name',
        value: (s) => studentNameColumns(s).first,
      },
      {
        id: 'last',
        filterMode: 'studentName',
        label: ar ? 'اسم العائلة' : 'Last name',
        value: (s) => studentNameColumns(s).last,
      },
      {
        id: 'phone',
        filterMode: 'literal',
        label: ar ? 'واتساب' : 'WhatsApp',
        value: (s) => s.whatsapp,
      },
      {
        id: 'teacher',
        label: ar ? 'المعلم' : 'Teacher',
        value: (s) =>
          board?.teachers.find((teacher) => teacher.teacherId === s.teacherId)?.name ??
          (ar ? 'غير معين' : 'Unassigned'),
      },
      ...(query.studentStatus === 'all'
        ? [
            {
              id: 'status',
              choices: ar ? ['نشط', 'غير نشط'] : ['Active', 'Inactive'],
              label: ar ? 'الحالة' : 'Status',
              value: (s: Student) =>
                s.active ? (ar ? 'نشط' : 'Active') : ar ? 'غير نشط' : 'Inactive',
            },
          ]
        : []),
    ],
  )
  const inactiveMatches: InactiveStudentMatches = (name) => {
    return inactiveStudentMatches(board?.students ?? [], name, (student) => ({
      studentId: student.studentId,
      name: student.name,
      active: student.active,
      group: '',
      teacher:
        board?.teachers.find((teacher) => teacher.teacherId === student.teacherId)?.name ?? null,
      fatherName: student.fatherName ?? null,
      birthYear: student.birthYear,
      enrollments: ledger.loaded
        ? ledger.enrollments.flatMap((enrollment) => {
            if (enrollment.studentId !== student.studentId) return []
            const course = ledger.courses.find(({ id }) => id === enrollment.courseId)
            return course
              ? [{ courseId: course.id, name: course.name, active: enrollment.active }]
              : []
          })
        : undefined,
    }))
  }
  async function save(
    path: string,
    body: unknown,
    onStudentNameError?: (issue: StudentNameIssue) => void,
    revision?: string,
  ) {
    if (readOnly) return false
    setBusy(true)
    try {
      if (
        delivery &&
        (path.startsWith('/api/admin/students') || path === '/api/admin/teachers/save')
      ) {
        const change = workspaceChangeSchema.parse({ path, body })
        const previous = change.path === '/api/admin/teachers/save' ? editingTeacher : activeEditing
        const pending = await delivery.save(change, { create: !previous, base: revision })
        notify({
          kind: 'success',
          message: pending
            ? ar
              ? 'تم الحفظ على هذا الجهاز بانتظار المزامنة.'
              : 'Saved on this device. Waiting to sync.'
            : attendanceDate
              ? t('Student added and marked Present.')
              : ar
                ? 'تم الحفظ.'
                : 'Saved.',
        })
        return true
      }
      if (offline) return false
      await request(path, userId, body, true, newEditVersion(revision))
      if (attendanceDate !== undefined) {
        await Promise.all([refresh(), ledger.refreshAfterWrite()])
        notify({ kind: 'success', message: t('Student added and marked Present.') })
      } else {
        await refresh()
        notify({ kind: 'success', message: ar ? 'تم الحفظ.' : 'Saved.' })
      }
      return true
    } catch (cause) {
      if (onStudentNameError && cause instanceof NeonRequestError && cause.studentNameIssue) {
        onStudentNameError(cause.studentNameIssue)
        return false
      }
      notify({
        kind: 'error',
        message: errorMessage(
          cause instanceof Error ? cause.message : 'The request failed. Please try again.',
        ),
      })
      return false
    } finally {
      setBusy(false)
    }
  }
  async function changeTrash(action: StudentTrashAction) {
    studentTrashResultSchema.parse(
      await request(studentTrashPath, userId, studentTrashActionSchema.parse(action)),
    )
    await Promise.all([refresh(), ledger.refreshAfterWrite()])
  }
  function renderAccount(account: Account, roster: boolean) {
    return (
      <AccountAccess
        key={account.authUserId}
        account={account}
        userId={userId}
        students={board?.students ?? []}
        busy={busy}
        offline={offline || !canWrite}
        save={save}
        ar={ar}
        roster={roster}
        direct={Boolean(directAccountId)}
        onDeleted={() => returnToParent(studentsSettings)}
      />
    )
  }
  const studentAccount =
    activeEditing &&
    board?.accounts.find((account) =>
      activeEditing.authUserId
        ? account.authUserId === activeEditing.authUserId
        : account.studentId === activeEditing.studentId,
    )
  const editingTeacher = board?.teacherDirectory.find(
    (teacher) => teacher.teacherId === query.rosterTeacher,
  )
  const teacherAccount =
    editingTeacher &&
    board?.accounts.find((account) =>
      editingTeacher.authUserId
        ? account.authUserId === editingTeacher.authUserId
        : account.teacherId === editingTeacher.teacherId,
    )
  const editSource = window.location.search
  return (
    <div className="workspace">
      {(teacherList || directAccountId || inviting || !delivery) && (
        <OfflineAdministrationWarning cached={cached} />
      )}
      <WorkspaceNavigation
        workspaceRole="administrator"
        pointsEnabled={
          ledger.courses.find((course) => course.id === query.course)?.pointsEnabled !== false
        }
        offline={offline}
        profile={hasChanges ? { ...profile, openChanges: openStaffChanges } : profile}
        back={trashSettings ? trashBack : (teacherBack ?? back)}
        leave={signOut}
      />
      <main id="main-content" className="workspace-main" tabIndex={-1}>
        {trashSettings && (
          <StudentTrash
            userId={userId}
            offline={offline}
            canWrite={canWrite}
            connectionRequired={connectionRequired}
            changeTrash={changeTrash}
            back={trashBack}
          />
        )}
        {!trashSettings && (!teacherSettings || teacherList) && (
          <WorkspacePageHeader
            title={
              directAccountId
                ? ar
                  ? 'الحساب'
                  : 'Account'
                : inviting
                  ? createAccountsLabel
                  : selectedSection === 'students' && creating
                    ? addStudentLabel
                    : selectedSection === 'students' && studentFormOpen
                      ? ar
                        ? '\u062a\u0639\u062f\u064a\u0644 \u0627\u0644\u0637\u0627\u0644\u0628'
                        : 'Edit student'
                      : teacherList
                        ? ar
                          ? 'المعلمون'
                          : 'Teachers'
                        : selectedSection === 'qr-cards'
                          ? ar
                            ? 'إدارة رموز QR'
                            : 'Manage QR Codes'
                          : t('Students')
            }
            parent={back && !inviting ? <WorkspaceBackButton {...back} /> : undefined}
            actions={
              <>
                {!directAccountId && selectedSection === 'students' && activeEditing && (
                  <ConfirmStudentTrash
                    key={`${activeEditing.studentId}:${activeEditing.name}`}
                    action={{
                      kind: 'delete',
                      studentId: activeEditing.studentId,
                      name: activeEditing.name,
                    }}
                    studentName={studentDisplayName(activeEditing)}
                    disabled={busy || offline || !canWrite}
                    changeTrash={changeTrash}
                    onConfirmed={() => {
                      if (window.location.search !== editSource) return
                      if (editingFromProfile) returnToParent(studentsSettings, 2)
                      else returnToParent(studentsSettings)
                    }}
                  />
                )}
                {board &&
                  selectedSection === 'students' &&
                  !directAccountId &&
                  showStudentTable && (
                    <button
                      type="button"
                      className="icon-button"
                      aria-label={addStudentLabel}
                      title={addStudentLabel}
                      onClick={() => openChildView({ ...studentsSettings, view: 'add-student' })}
                    >
                      <UserRoundPlus size={22} aria-hidden="true" />
                    </button>
                  )}
                {board && teacherList && !inviting && (
                  <>
                    <button
                      type="button"
                      className="icon-button"
                      aria-label={addTeacherLabel}
                      title={addTeacherLabel}
                      disabled={readOnly}
                      onClick={() => navigateTeachers('new')}
                    >
                      <UserRoundPlus size={22} aria-hidden="true" />
                    </button>
                    <button
                      type="button"
                      className="icon-button"
                      aria-label={createAccountsLabel}
                      title={createAccountsLabel}
                      disabled={offline || !canWrite}
                      onClick={() => openChildView({ settingsSection: 'teacher-invites' })}
                    >
                      <Plus size={22} aria-hidden="true" />
                    </button>
                  </>
                )}
                <button
                  className="icon-button"
                  aria-label={t('Refresh')}
                  title={t('Refresh')}
                  onClick={() => {
                    cached?.reconnect()
                    setPhotoRefresh((current) => current + 1)
                    void refresh()
                    if (selectedSection === 'qr-cards') void ledger.refresh()
                  }}
                >
                  <RefreshCw size={20} strokeWidth={1.6} aria-hidden="true" focusable="false" />
                </button>
              </>
            }
          />
        )}
        {!trashSettings && !board && (
          <p role="status">
            {boardError || cached?.offline
              ? ar
                ? 'أعد الاتصال لعرض سجلات الإدارة.'
                : 'Connect to load administration records.'
              : ar
                ? 'جارٍ التحميل…'
                : 'Loading…'}
          </p>
        )}
        {board && (
          <>
            {teacherSettings && !inviting && (
              <TeacherProfiles
                teachers={board.teacherDirectory}
                teacherId={query.rosterTeacher}
                mode={teacherView}
                onNavigate={navigateTeachers}
                backLabel={teacherBack?.label}
                save={(path, body, revision) => save(path, body, undefined, revision)}
                busy={busy || readOnly}
                offline={offline}
                ar={ar}
                photoUserId={photoUserId}
                photoRefresh={photoRefresh}
                canEditPhoto={canWrite}
                accountAccess={teacherAccount && renderAccount(teacherAccount, true)}
              />
            )}
            {inviting && (
              <section className="panel role-section">
                <fieldset disabled={offline || !canWrite} hidden={offline}>
                  <InviteAccounts
                    inactiveMatches={inactiveMatches}
                    userId={userId}
                    ar={ar}
                    done={returnFromInvitation}
                    backLabel={teachersBackLabel}
                    onSendingChange={setInviteSending}
                  />
                </fieldset>
              </section>
            )}
            {directAccountId &&
              (directAccount ? (
                renderAccount(directAccount, directRosterAccount)
              ) : (
                <section className="panel role-section">
                  <p>{ar ? 'الحساب غير متاح' : 'Account unavailable'}</p>
                </section>
              ))}
            {!directAccountId && selectedSection === 'qr-cards' && !offline && (
              <QrCards key={userId} students={board.students} userId={userId} ar={ar} />
            )}
            {!directAccountId && selectedSection === 'qr-cards' && offline && (
              <p role="status">{connectionRequired}</p>
            )}
            {!directAccountId && selectedSection === 'students' && (
              <section className="panel role-section">
                {showStudentTable && (
                  <div className="role-students-list-tools mb-4">
                    <TableToolbar model={studentTable} />
                    <input
                      type="search"
                      className="min-h-11 min-w-0 flex-[1_1_8rem]"
                      aria-label={searchLabel}
                      placeholder={searchLabel}
                      value={query.adminStudentSearch}
                      onChange={(event) => setQuery({ adminStudentSearch: event.target.value })}
                      dir="auto"
                      enterKeyHint="search"
                    />
                    <select
                      aria-label={ar ? 'حالة الطلاب' : 'Student status'}
                      value={query.studentStatus}
                      onChange={(event) => {
                        const status = studentStatusSchema.parse(event.target.value)
                        setQuery({ studentStatus: status === 'active' ? '' : status })
                      }}
                    >
                      <option value="active">{ar ? 'الطلاب النشطون' : 'Active students'}</option>
                      <option value="inactive">
                        {ar ? 'الطلاب غير النشطين' : 'Inactive students'}
                      </option>
                      <option value="all">{ar ? 'جميع الطلاب' : 'All students'}</option>
                    </select>
                    <a
                      className="secondary inline-flex min-h-11 items-center"
                      href={queryHref(trashQuery)}
                      onClick={(event) => {
                        if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
                        event.preventDefault()
                        openChildView(trashQuery)
                      }}
                    >
                      {ar ? 'الطلاب المحذوفون' : 'Deleted students'}
                    </a>
                  </div>
                )}
                {editingStudentId && !activeEditing && (
                  <p>
                    {ar
                      ? '\u0627\u0644\u0637\u0627\u0644\u0628 \u063a\u064a\u0631 \u0645\u062a\u0627\u062d'
                      : 'Student unavailable'}
                  </p>
                )}
                {(creating || activeEditing) && (
                  <StudentForm
                    key={activeEditing?.studentId ?? 'new'}
                    userId={userId}
                    student={activeEditing ?? null}
                    inactiveMatches={inactiveMatches}
                    busy={busy || readOnly || (!!courseId && !courseName)}
                    attendance={
                      attendanceDate === undefined
                        ? undefined
                        : {
                            date: attendanceDate,
                            unavailable: attendanceUnavailable,
                            readOnly: attendanceReadOnly,
                          }
                    }
                    ar={ar}
                    courseName={courseId ? courseName : ''}
                    save={async (value, onStudentNameError, revision) => {
                      const source = window.location.search
                      const enrollmentBody = {
                        student: value,
                        enrollment: { id: enrollmentId, courseId },
                      }
                      if (attendanceUnavailable || attendanceReadOnly) return
                      const attendance =
                        attendanceIdentity && attendanceDate
                          ? { ...attendanceIdentity, date: attendanceDate }
                          : undefined
                      const path = attendance
                        ? '/api/admin/students/attendance'
                        : courseId
                          ? '/api/admin/students/enroll'
                          : '/api/admin/students'
                      const body = attendance
                        ? { ...enrollmentBody, attendance }
                        : courseId
                          ? enrollmentBody
                          : activeEditing
                            ? { ...value, updateOnly: true }
                            : value
                      if (
                        (await save(path, body, onStudentNameError, revision)) &&
                        window.location.search === source
                      ) {
                        if (initialCreateStudent) {
                          returnFromNewStudent()
                          return
                        }
                        if (editingStudentId) {
                          returnFromStudentEdit()
                          return
                        }
                      }
                    }}
                    cancel={() => {
                      if (initialCreateStudent) {
                        returnFromNewStudent()
                        return
                      }
                      if (editingStudentId) {
                        returnFromStudentEdit()
                        return
                      }
                    }}
                  />
                )}
                {activeEditing && (
                  <section className="border-t border-current/15 pt-3">
                    {ledger.loaded && !ledger.invalidSnapshot ? (
                      <StudentCourseMemberships
                        key={activeEditing.studentId}
                        studentId={activeEditing.studentId}
                        courses={ledger.courses}
                        enrollments={ledger.enrollments}
                        administrator
                        userId={(offline || ledger.offline) && !delivery ? undefined : userId}
                        editor={{
                          canWrite: canWrite && ledger.snapshotTeacher?.canWrite === true,
                          busy,
                          refresh: ledger.refreshAfterWrite,
                        }}
                      />
                    ) : (
                      <p role="status" className="muted">
                        {ledger.error || ledger.invalidSnapshot
                          ? ar
                            ? 'تعذّر تحميل الدورات.'
                            : 'Could not load courses.'
                          : ar
                            ? 'جارٍ تحميل الدورات…'
                            : 'Loading courses…'}
                      </p>
                    )}
                  </section>
                )}
                {showStudentTable && (
                  <div
                    className="role-table-scroll"
                    role="region"
                    aria-label={ar ? 'قائمة الطلاب' : 'Student list'}
                    tabIndex={0}
                  >
                    <table className="mobile-record-table role-table role-students-table">
                      <TableHeader model={studentTable} actions />
                      <tbody>
                        <StudentRows rows={studentTable.rows}>
                          {(student) => (
                            <tr key={student.studentId}>
                              <td dir="auto" data-label={ar ? 'الاسم الأول' : 'First name'}>
                                <span className="roster-photo-name">
                                  {photoUserId && studentPhotoIds?.has(student.studentId) && (
                                    <RosterPhotoThumbnail
                                      userId={photoUserId}
                                      kind="student"
                                      id={student.studentId}
                                      refresh={photoRefresh}
                                    />
                                  )}
                                  <bdi>{studentNameColumns(student).first}</bdi>
                                </span>
                              </td>
                              <td dir="auto" data-label={ar ? 'اسم العائلة' : 'Last name'}>
                                {studentNameColumns(student).last || '—'}
                              </td>
                              <td
                                className="roster-student-phone"
                                data-label={ar ? 'واتساب' : 'WhatsApp'}
                              >
                                {student.whatsapp ? <PhoneNumber value={student.whatsapp} /> : '—'}
                              </td>
                              <td dir="auto" data-label={ar ? 'المعلم' : 'Teacher'}>
                                {board.teachers.find(
                                  (teacher) => teacher.teacherId === student.teacherId,
                                )?.name ?? (ar ? 'غير معين' : 'Unassigned')}
                              </td>
                              {query.studentStatus === 'all' && (
                                <td data-label={ar ? 'الحالة' : 'Status'}>
                                  <span className="table-pill">
                                    {student.active
                                      ? ar
                                        ? 'نشط'
                                        : 'Active'
                                      : ar
                                        ? 'غير نشط'
                                        : 'Inactive'}
                                  </span>
                                </td>
                              )}
                              <td
                                className="role-student-edit"
                                data-label={ar ? 'الإجراءات' : 'Actions'}
                              >
                                <button
                                  type="button"
                                  className="icon-button"
                                  aria-label={editLabel}
                                  title={editLabel}
                                  onClick={() =>
                                    openChildView({
                                      ...studentsSettings,
                                      student: student.studentId,
                                    })
                                  }
                                >
                                  <Pencil size={18} aria-hidden="true" />
                                </button>
                              </td>
                            </tr>
                          )}
                        </StudentRows>
                      </tbody>
                    </table>
                    {query.adminStudentSearch.trim() && studentTable.rows.length === 0 && (
                      <p className="muted py-3" role="status">
                        {ar ? 'لا يوجد طلاب مطابقون للبحث.' : 'No students match your search.'}
                      </p>
                    )}
                  </div>
                )}
              </section>
            )}
            {!directAccountId &&
              selectedSection === 'students' &&
              studentAccount &&
              renderAccount(studentAccount, true)}
          </>
        )}
      </main>
    </div>
  )
}
type AccountAccessProps = {
  account: Account
  userId: string
  students: Student[]
  busy: boolean
  offline: boolean
  save: (path: string, body: unknown) => Promise<boolean>
  ar: boolean
  roster: boolean
  direct: boolean
  onDeleted: () => void
}

function AccountAccess(props: AccountAccessProps) {
  const { account, userId, ar, roster, direct } = props
  const title = ar ? 'الوصول إلى الحساب' : 'Account access'
  const self = account.authUserId === userId
  return (
    <section className="panel role-section" aria-label={roster ? title : undefined}>
      {roster && <h2 className="title">{title}</h2>}
      {self ? (
        <div className={roster ? 'account-editor' : 'role-account'}>
          <strong dir="auto">{accountProfileLabel(account)}</strong>
          <p dir={account.verifiedPhone ? 'ltr' : 'auto'}>
            {account.verifiedPhone || (ar ? 'رقم الهاتف غير متاح' : 'Phone unavailable')}
          </p>
        </div>
      ) : (
        <>
          {roster && direct && <strong dir="auto">{accountProfileLabel(account)}</strong>}
          <AccountForm {...props} />
          {roster && account.studentId && (
            <GuardianAccess
              studentId={account.studentId}
              students={props.students}
              userId={userId}
              disabled={props.busy || props.offline}
            />
          )}
        </>
      )}
    </section>
  )
}

function AccountForm({
  account,
  userId,
  students,
  busy,
  offline,
  save,
  ar,
  onDeleted,
  roster,
}: Omit<AccountAccessProps, 'direct'>) {
  const [grantDraft, setGrantDraft] = useState<{
    role?: NonNullable<Account['role']>
    name?: string
    studentId?: string
    expires?: string
  }>({})
  const role = grantDraft.role ?? account.role ?? 'teacher'
  const name = grantDraft.name ?? account.name
  const studentId = grantDraft.studentId ?? account.studentId ?? ''
  const [recovery, setRecovery] = useState<
    | { kind: 'idle' | 'pending' | 'reset-failed' | 'invite-failed' }
    | { kind: 'reset'; credentials: z.infer<typeof neonAdminGeneratedPasswordResetResponseSchema> }
    | { kind: 'invited'; invitation: Invitation }
  >({ kind: 'idle' })
  const [deleteOpen, setDeleteOpen] = useState(false)
  const [inviteOpen, setInviteOpen] = useState(false)
  const [openedAt] = useState(Date.now)
  const resetButton = useRef<HTMLButtonElement>(null)
  const cancelDelete = useRef<HTMLButtonElement>(null)
  const phoneId = useId()
  const expires =
    grantDraft.expires ??
    (() => {
      if (!account.expiresAt) return ''
      const date = new Date(account.expiresAt)
      return new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().slice(0, 16)
    })()
  const saving = busy || offline || recovery.kind === 'pending'
  const mayReissue =
    (account.accessActive ?? account.active) &&
    account.role &&
    (roster || (account.invited && account.verifiedPhone)) &&
    (!account.expiresAt || Date.parse(account.expiresAt) > openedAt)
  const saveLabel = roster
    ? ar
      ? 'حفظ الدور'
      : 'Save role'
    : role === 'teacher'
      ? ar
        ? 'حفظ بيانات المعلم'
        : 'Save teacher'
      : ar
        ? 'حفظ الحساب'
        : 'Save account'
  const resetLabel = ar ? 'إعادة تعيين كلمة المرور' : 'Reset password'
  const inviteLabel = ar ? 'إنشاء رابط دعوة جديد' : 'Create a new invitation link'
  const disableLabel = ar ? 'تعطيل الوصول' : 'Disable access'
  const enableLabel = ar ? 'تفعيل الوصول' : 'Enable access'
  const deleteLabel = ar ? 'حذف الحساب' : 'Delete account'
  async function resetPassword() {
    if (saving) return
    setRecovery({ kind: 'pending' })
    try {
      const credentials = neonAdminGeneratedPasswordResetResponseSchema.parse(
        await request('/api/admin/accounts/reset-password-generated', userId, {
          authUserId: account.authUserId,
        }),
      )
      setRecovery({ kind: 'reset', credentials })
    } catch {
      setRecovery({ kind: 'reset-failed' })
    }
  }
  async function reissueInvitation() {
    if (saving) return
    setInviteOpen(false)
    setRecovery({ kind: 'pending' })
    try {
      const { invitations } = invitationResponseSchema.parse(
        await request('/api/admin/accounts/reissue-invitation', userId, {
          authUserId: account.authUserId,
        }),
      )
      const [invitation] = invitations
      if (!invitation || invitations.length !== 1) throw new Error('Unexpected response')
      setRecovery({ kind: 'invited', invitation })
    } catch {
      setRecovery({ kind: 'invite-failed' })
    }
  }
  const editor = (
    <div className="account-editor">
      <form
        className="account-details role-fields"
        onSubmit={(event) => {
          event.preventDefault()
          if (saving) return
          const date = expires ? new Date(expires) : undefined
          if (date && Number.isNaN(date.getTime())) return
          const expiresAt = date?.toISOString() ?? null
          const parsed = roster
            ? neonAdminRosterGrantSchema.safeParse({
                role,
                authUserId: account.authUserId,
                ...(grantDraft.expires === undefined ? {} : { expiresAt }),
              })
            : neonAdminGrantSchema.safeParse(
                role === 'administrator'
                  ? { role, authUserId: account.authUserId, name }
                  : role === 'teacher'
                    ? { role, authUserId: account.authUserId, name, expiresAt }
                    : { role, authUserId: account.authUserId, studentId, expiresAt },
              )
          if (parsed.success)
            void save('/api/admin/accounts/grant', parsed.data).then((saved) => {
              if (saved) setGrantDraft((draft) => (draft === grantDraft ? {} : draft))
            })
        }}
      >
        <label>
          {ar ? 'الدور' : 'Role'}
          <select
            value={role}
            disabled={offline}
            onChange={(event) => {
              const v = neonAdminRosterGrantSchema.shape.role.parse(event.target.value)
              setGrantDraft((draft) => ({ ...draft, role: v }))
            }}
          >
            <option value="administrator">{ar ? 'مسؤول' : 'Administrator'}</option>
            <option value="teacher">{ar ? 'معلم' : 'Teacher'}</option>
            <option value="student">{ar ? 'طالب' : 'Student'}</option>
          </select>
        </label>
        {!roster &&
          (role === 'student' ? (
            <label>
              {ar ? 'الطالب' : 'Student'}
              <select
                required
                value={studentId}
                onChange={(e) =>
                  setGrantDraft((draft) => ({ ...draft, studentId: e.target.value }))
                }
              >
                <option value="">{ar ? 'اختر طالباً' : 'Choose a student'}</option>
                {students.map((student) => (
                  <option key={student.studentId} value={student.studentId}>
                    {studentDisplayName(student)}
                  </option>
                ))}
              </select>
            </label>
          ) : (
            <label>
              {ar ? 'الاسم' : 'Name'}
              <input
                placeholder={ar ? 'أدخل الاسم الكامل' : 'Enter full name'}
                required
                maxLength={100}
                dir="auto"
                value={name}
                onChange={(e) => setGrantDraft((draft) => ({ ...draft, name: e.target.value }))}
              />
            </label>
          ))}
        {(roster || role !== 'administrator') && (
          <label>
            {ar ? 'انتهاء الصلاحية (اختياري)' : 'Expires (optional)'}
            <input
              type="datetime-local"
              value={expires}
              disabled={offline}
              onChange={(e) => setGrantDraft((draft) => ({ ...draft, expires: e.target.value }))}
            />
          </label>
        )}
        <button
          type="submit"
          className="primary icon-button"
          aria-label={saveLabel}
          title={saveLabel}
          disabled={saving}
        >
          <Save size={18} aria-hidden="true" />
        </button>
      </form>
      <div className="account-access">
        <div className="account-phone">
          <label htmlFor={phoneId}>{ar ? 'رقم هاتف الدخول' : 'Sign-in phone number'}</label>
          <input id={phoneId} type="tel" dir="ltr" value={account.verifiedPhone ?? ''} readOnly />
        </div>
        <div className="account-access-actions">
          {mayReissue && (
            <AlertDialog.Root open={inviteOpen} onOpenChange={setInviteOpen}>
              <AlertDialog.Trigger
                className="icon-button"
                aria-label={inviteLabel}
                title={inviteLabel}
                disabled={saving}
              >
                <Link2 size={18} aria-hidden="true" />
              </AlertDialog.Trigger>
              <AlertDialog.Portal>
                <AlertDialog.Backdrop className="fixed inset-0 z-50 bg-black/55" />
                <AlertDialog.Popup className="grade-dialog fixed inset-0 z-50 h-fit rounded-xl">
                  <AlertDialog.Title className="text-lg font-semibold">
                    {inviteLabel}
                  </AlertDialog.Title>
                  <AlertDialog.Description className="mt-2 break-words">
                    {ar
                      ? 'سيُسجَّل خروج صاحب الحساب وتُحذف كلمة مروره ويُلغى رابط الدعوة السابق.'
                      : 'This signs the account holder out, removes their password and invalidates their previous invitation link.'}
                  </AlertDialog.Description>
                  <div className="role-actions mt-4">
                    <AlertDialog.Close className="secondary min-h-11">
                      {ar ? 'إلغاء' : 'Cancel'}
                    </AlertDialog.Close>
                    <button
                      type="button"
                      className="primary min-h-11"
                      disabled={saving}
                      onClick={() => void reissueInvitation()}
                    >
                      {ar ? 'إنشاء الرابط' : 'Create link'}
                    </button>
                  </div>
                </AlertDialog.Popup>
              </AlertDialog.Portal>
            </AlertDialog.Root>
          )}
          <button
            ref={resetButton}
            type="button"
            className="icon-button"
            aria-label={resetLabel}
            title={resetLabel}
            disabled={saving || !account.verifiedPhone}
            onClick={() => void resetPassword()}
          >
            <KeyRound size={18} aria-hidden="true" />
          </button>
          {roster && !account.active && account.role ? (
            <button
              type="button"
              className="icon-button"
              aria-label={enableLabel}
              title={enableLabel}
              disabled={saving}
              onClick={() =>
                void save(
                  '/api/admin/accounts/grant',
                  neonAdminRosterGrantSchema.parse({
                    role: account.role,
                    authUserId: account.authUserId,
                    active: true,
                  }),
                )
              }
            >
              <UserRoundCheck size={18} aria-hidden="true" />
            </button>
          ) : (
            <button
              type="button"
              className="icon-button"
              aria-label={disableLabel}
              title={disableLabel}
              disabled={saving || !account.active}
              onClick={() =>
                void save(
                  '/api/admin/accounts/disable',
                  neonAdminDisableSchema.parse({ authUserId: account.authUserId }),
                )
              }
            >
              <UserRoundX size={18} aria-hidden="true" />
            </button>
          )}
          {!roster && (
            <AlertDialog.Root
              open={deleteOpen}
              onOpenChange={(open) => {
                if (!busy) setDeleteOpen(open)
              }}
            >
              <AlertDialog.Trigger
                className="icon-button"
                aria-label={deleteLabel}
                title={deleteLabel}
                disabled={saving}
              >
                <Trash2 size={18} aria-hidden="true" />
              </AlertDialog.Trigger>
              <AlertDialog.Portal>
                <AlertDialog.Backdrop className="fixed inset-0 z-50 bg-black/55" />
                <AlertDialog.Popup
                  className="grade-dialog fixed inset-0 z-50 h-fit rounded-xl"
                  initialFocus={cancelDelete}
                >
                  <AlertDialog.Title className="text-lg font-semibold">
                    {deleteLabel}
                  </AlertDialog.Title>
                  <AlertDialog.Description className="mt-2 break-words">
                    {ar ? 'سيُحذف حساب' : 'This will delete the sign-in account for'}{' '}
                    <bdi>{account.name}</bdi>.{' '}
                    {ar
                      ? 'ستبقى سجلات الحضور والملاحظات محفوظة.'
                      : 'Attendance and notes will be kept.'}
                  </AlertDialog.Description>
                  <div className="role-actions mt-4">
                    <AlertDialog.Close
                      ref={cancelDelete}
                      className="secondary min-h-11"
                      disabled={busy}
                    >
                      {ar ? 'إلغاء' : 'Cancel'}
                    </AlertDialog.Close>
                    <button
                      type="button"
                      className="primary min-h-11"
                      disabled={saving}
                      onClick={() => {
                        void save('/api/admin/accounts/delete', {
                          authUserId: account.authUserId,
                        }).then((saved) => {
                          if (saved) {
                            setDeleteOpen(false)
                            onDeleted()
                          }
                        })
                      }}
                    >
                      {deleteLabel}
                    </button>
                  </div>
                </AlertDialog.Popup>
              </AlertDialog.Portal>
            </AlertDialog.Root>
          )}
        </div>
      </div>
      {recovery.kind === 'reset-failed' && (
        <p role="alert">
          {ar
            ? 'تعذر تأكيد إعادة التعيين. قد تكون كلمة المرور قد تغيرت. حاول مجدداً.'
            : 'The reset could not be confirmed. The password may have changed. Try again.'}
        </p>
      )}
      {recovery.kind === 'invite-failed' && (
        <p role="alert">
          {ar
            ? 'تعذّر تأكيد إنشاء رابط الدعوة. حاول مجدداً.'
            : 'The invitation link could not be confirmed. Try again.'}
        </p>
      )}
      {!offline && recovery.kind === 'invited' && (
        <CopyableInvitation ar={ar} invitation={recovery.invitation} userId={userId}>
          <button type="button" className="secondary" onClick={() => setRecovery({ kind: 'idle' })}>
            {ar ? 'إغلاق' : 'Close'}
          </button>
        </CopyableInvitation>
      )}
    </div>
  )
  return (
    <>
      {roster ? (
        editor
      ) : (
        <details className="role-account" open>
          <summary>
            <span>
              <strong dir="auto">{account.name}</strong>
              <span className="role-account-meta">
                {account.role === 'administrator'
                  ? ar
                    ? 'مسؤول'
                    : 'Administrator'
                  : account.role === 'teacher'
                    ? ar
                      ? 'معلم'
                      : 'Teacher'
                    : account.role === 'student'
                      ? ar
                        ? 'طالب'
                        : 'Student'
                      : ar
                        ? 'بانتظار الموافقة'
                        : 'Pending approval'}
                {' · '}
                {account.active ? (ar ? 'نشط' : 'Active') : ar ? 'غير نشط' : 'Inactive'}
                <bdi dir={account.verifiedPhone ? 'ltr' : 'auto'}>
                  {account.verifiedPhone || (ar ? 'رقم الهاتف غير متاح' : 'Phone unavailable')}
                </bdi>
              </span>
            </span>
            <span className="role-manage">
              {ar ? 'إدارة' : 'Manage'}
              <ChevronDown size={16} aria-hidden="true" />
            </span>
          </summary>
          {editor}
        </details>
      )}
      {!offline && recovery.kind === 'reset' && (
        <PasswordResetMessage
          ar={ar}
          name={account.name}
          credentials={recovery.credentials}
          dismiss={() => {
            setRecovery({ kind: 'idle' })
            resetButton.current?.focus()
          }}
        />
      )}
    </>
  )
}

function PasswordResetMessage({
  ar,
  name,
  credentials,
  dismiss,
}: {
  ar: boolean
  name: string
  credentials: z.infer<typeof neonAdminGeneratedPasswordResetResponseSchema>
  dismiss: () => void
}) {
  const titleId = useId()
  const dialog = useRef<HTMLDialogElement>(null)
  const message = useRef<HTMLTextAreaElement>(null)
  const [copyStatus, setCopyStatus] = useState<'idle' | 'copied' | 'manual'>('idle')
  useEffect(() => dialog.current?.showModal(), [])
  const url = `${window.location.origin}/?page=app`
  const phone =
    credentials.loginMethod === 'phone'
      ? credentials.loginIdentifier
      : ar
        ? 'رقم الهاتف غير متاح'
        : 'Phone unavailable'
  const text = ar
    ? `مرحباً ${name}?\nتمت إعادة تعيين كلمة المرور.\n${url}\nرقم الهاتف: ${phone}\nكلمة المرور المؤقتة: ${credentials.temporaryPassword}`
    : `Hello ${name},\nYour password for the ${courseNameEn} has been reset.\n${url}\nPhone: ${phone}\nTemporary password: ${credentials.temporaryPassword}`
  async function copy() {
    try {
      await navigator.clipboard.writeText(text)
      setCopyStatus('copied')
    } catch {
      message.current?.focus({ preventScroll: true })
      message.current?.select()
      setCopyStatus('manual')
    }
  }
  return (
    <dialog ref={dialog} className="grade-dialog" aria-labelledby={titleId} onClose={dismiss}>
      <div className="grid gap-2">
        <h3 id={titleId} className="text-lg font-semibold">
          {ar ? 'تمت إعادة تعيين كلمة المرور' : 'Password reset'}
        </h3>
        <p className="muted">
          {ar
            ? 'أرسل هذه الرسالة إلى صاحب الحساب بشكل خاص.'
            : 'Send this message privately to the account holder.'}
        </p>
        <label>
          {ar ? 'رسالة إعادة التعيين' : 'Reset message'}
          <textarea
            ref={message}
            className="invite-message"
            readOnly
            rows={7}
            dir={ar ? 'rtl' : 'ltr'}
            value={text}
          />
        </label>
        <p role="status" className="muted">
          {copyStatus === 'copied' && (ar ? 'تم نسخ الرسالة' : 'Message copied')}
          {copyStatus === 'manual' &&
            (ar ? 'الرسالة محددة، انسخها يدوياً.' : 'The message is selected. Copy it manually.')}
        </p>
        <div className="role-actions">
          <button type="button" className="primary inline-flex items-center gap-2" onClick={copy}>
            <Copy size={16} aria-hidden="true" />
            {ar ? 'نسخ الرسالة' : 'Copy message'}
          </button>
          <button type="button" className="secondary" onClick={() => dialog.current?.close()}>
            {ar ? 'إغلاق' : 'Close'}
          </button>
        </div>
      </div>
    </dialog>
  )
}

function StudentForm({
  userId,
  student: record,
  inactiveMatches,
  busy: saving,
  ar,
  save,
  cancel,
  courseName,
  attendance,
}: {
  userId: string
  student: Student | null
  inactiveMatches: InactiveStudentMatches
  busy: boolean
  ar: boolean
  save: (
    value: z.infer<typeof neonAdminStudentSchema>,
    onStudentNameError: (issue: StudentNameIssue) => void,
    revision?: string,
  ) => Promise<void>
  cancel: () => void
  courseName: string
  attendance?: { date: string; unavailable: boolean; readOnly: boolean }
}) {
  const { t } = useLanguage()
  const [studentId] = useState(() => record?.studentId ?? crypto.randomUUID())
  const [
    {
      student,
      firstName,
      lastName,
      fatherName,
      location,
      birthYear,
      active,
      contactPhones,
      primaryPhone,
    },
    change,
  ] = useRecordDraft({
    student: record,
    firstName: record?.firstName ?? '',
    lastName: record?.lastName ?? '',
    fatherName: record?.fatherName ?? '',
    location: record?.location ?? '',
    birthYear: record?.birthYear?.toString() ?? '',
    active: record?.active ?? true,
    contactPhones: studentPhoneDraft(record),
    primaryPhone: studentPhoneRows(record).find((row) => row.primary)?.field ?? null,
  })
  const [requirement, setRequirement] = useState<'father' | 'year' | null>(null)
  const [duplicateIssue, setDuplicateIssue] = useState<StudentNameIssue>()
  const [nameError, setNameError] = useState<
    StudentNameError | 'first_name_required' | 'name_length' | 'invalid_birth_year' | null
  >(null)
  const errorId = useId()
  const firstNameInput = useRef<HTMLInputElement>(null)
  const lastNameInput = useRef<HTMLInputElement>(null)
  const fatherNameInput = useRef<HTMLInputElement>(null)
  const birthYearInput = useRef<HTMLInputElement>(null)
  // The advisory lookup must leave time for the journal to save on a stalled connection.
  const suggestions = useStudentNameSuggestions(userId, firstNameInput, 250)
  const busy = saving || suggestions.checking
  const needsLastName = !student || nameError === 'student_last_name_required'
  const needsYear = requirement === 'year'
  const group = student?.group ?? ''
  const savedContactPhones = studentContactPhoneValues(student)
  const rename =
    !student || firstName.trim() !== student.firstName || lastName.trim() !== student.lastName
  const submitDisabled = busy || attendance?.unavailable || attendance?.readOnly
  const firstNameInvalid = nameError === 'first_name_required' || nameError === 'name_length'
  const lastNameInvalid = nameError === 'student_last_name_required'
  const fatherNameInvalid = nameError === 'student_father_name_required'
  const yearInvalid =
    nameError === 'invalid_birth_year' ||
    nameError === 'student_birth_year_required' ||
    nameError === 'student_name_duplicate'
  useEffect(() => {
    if (firstNameInvalid) firstNameInput.current?.focus()
    else if (lastNameInvalid) lastNameInput.current?.focus()
    else if (fatherNameInvalid) fatherNameInput.current?.focus()
    else if (yearInvalid) birthYearInput.current?.focus()
  }, [firstNameInvalid, lastNameInvalid, fatherNameInvalid, yearInvalid])
  function onStudentNameError(error: StudentNameError) {
    if (error === 'student_father_name_required') setRequirement('father')
    if (error === 'student_birth_year_required' || error === 'student_name_duplicate')
      setRequirement('year')
    setNameError(error)
  }
  function changeName() {
    setRequirement(null)
    setNameError(null)
    setDuplicateIssue(undefined)
  }
  function submit(allowDuplicate = false) {
    if (submitDisabled) return
    if (!firstName.trim()) {
      setNameError('first_name_required')
      return
    }
    if (needsLastName && !lastName.trim()) {
      setNameError('student_last_name_required')
      return
    }
    if ([firstName.trim(), lastName.trim()].filter(Boolean).join(' ').length > 200) {
      setNameError('name_length')
      return
    }
    const father = fatherName.trim()
    if (!allowDuplicate && requirement && !normalizeNameKey(father)) {
      onStudentNameError('student_father_name_required')
      return
    }
    const year = pointDigits(birthYear.trim())
    if (!allowDuplicate && needsYear && !year) {
      onStudentNameError('student_birth_year_required')
      return
    }
    if (year && (!/^\d{4}$/.test(year) || Number(year) < 1900 || Number(year) > maximumBirthYear)) {
      setNameError('invalid_birth_year')
      return
    }
    setNameError(null)
    const fatherWrite = father || (student?.fatherName ? null : undefined)
    const value = neonAdminStudentSchema.safeParse({
      studentId,
      firstName,
      lastName,
      fatherName: fatherWrite,
      group,
      whatsapp: studentPrimaryPhone(contactPhones, primaryPhone),
      ...studentContactPhoneChanges(
        studentPhoneSaveValues(contactPhones, primaryPhone, student),
        savedContactPhones,
      ),
      location: location || null,
      birthYear: year ? Number(year) : null,
      teacherId: student?.teacherId ?? null,
      active: attendance ? true : active,
      allowDuplicate: allowDuplicate || undefined,
    })
    if (!value.success) return
    void suggestions.check(
      rename &&
        !allowDuplicate && {
          firstName: firstName.trim(),
          lastName: lastName.trim(),
          studentId: student?.studentId,
          fatherName: father !== (student?.fatherName ?? '') ? fatherWrite : undefined,
        },
      () => {
        void save(
          value.data,
          (issue) => {
            setDuplicateIssue(issue)
            onStudentNameError(issue.error)
          },
          student?.revision,
        )
      },
    )
  }
  const candidates =
    duplicateIssue?.duplicateCandidates ??
    (rename ? inactiveMatches({ firstName, lastName, studentId, fatherName }) : [])
  return (
    <form
      className="role-editor"
      noValidate
      onSubmit={(e) => {
        e.preventDefault()
        submit()
      }}
    >
      {courseName && (
        <p>
          {ar ? 'الدورة' : 'Course'}: <strong dir="auto">{courseName}</strong>
        </p>
      )}
      {attendance && (
        <p>
          {attendance.unavailable ? (
            t('Choose a course and session date in Attendance to add a student.')
          ) : (
            <>
              {t('The student will be marked Present on')} <bdi>{attendance.date}</bdi>.
            </>
          )}
        </p>
      )}
      <div className="role-fields">
        <label>
          {ar ? 'الاسم الأول' : 'First name'}
          <input
            placeholder={ar ? 'أدخل الاسم الأول' : 'Enter first name'}
            ref={firstNameInput}
            required
            maxLength={200}
            dir="auto"
            readOnly={busy}
            aria-invalid={firstNameInvalid || undefined}
            aria-describedby={firstNameInvalid ? errorId : undefined}
            value={firstName}
            onChange={(e) => {
              change({ firstName: e.target.value })
              changeName()
            }}
          />
        </label>
        <label>
          {ar ? 'اسم العائلة' : 'Last name'}
          <input
            aria-label={ar ? 'اسم العائلة' : 'Last name'}
            placeholder={ar ? 'أدخل اسم العائلة' : 'Enter last name'}
            ref={lastNameInput}
            required={needsLastName}
            maxLength={200}
            dir="auto"
            readOnly={busy}
            aria-invalid={lastNameInvalid || undefined}
            aria-describedby={lastNameInvalid ? errorId : undefined}
            value={lastName}
            onChange={(e) => {
              change({ lastName: e.target.value })
              changeName()
            }}
          />
          {rename && (
            <StudentNameHint
              userId={userId}
              firstName={firstName}
              lastName={lastName}
              studentId={student?.studentId}
              fatherName={
                fatherName.trim() === (student?.fatherName ?? '')
                  ? undefined
                  : fatherName.trim() || null
              }
            />
          )}
        </label>
        <label>
          {ar ? 'اسم الأب' : 'Father’s name'}
          <input
            placeholder={ar ? 'أدخل اسم الأب' : 'Enter father’s name'}
            ref={fatherNameInput}
            required={requirement !== null}
            maxLength={200}
            dir="auto"
            readOnly={busy}
            aria-invalid={fatherNameInvalid || undefined}
            aria-describedby={fatherNameInvalid ? errorId : undefined}
            value={fatherName}
            onChange={(e) => {
              change({ fatherName: e.target.value })
              if (normalizeNameKey(e.target.value) !== normalizeNameKey(fatherName)) changeName()
            }}
          />
        </label>
        <label>
          {ar ? 'سنة الميلاد' : 'Birth year'}
          <input
            placeholder="2012"
            ref={birthYearInput}
            inputMode="numeric"
            dir="ltr"
            readOnly={busy}
            required={needsYear}
            aria-invalid={yearInvalid || undefined}
            aria-describedby={yearInvalid ? errorId : undefined}
            value={birthYear}
            onChange={(e) => {
              change({ birthYear: e.target.value })
              if (yearInvalid) setNameError(null)
            }}
          />
        </label>
        <label>
          {ar ? 'المنطقة' : 'Location'}
          <input
            placeholder={ar ? 'المدينة أو الحي' : 'City or neighborhood'}
            maxLength={200}
            dir="auto"
            readOnly={busy}
            value={location}
            onChange={(e) => change({ location: e.target.value })}
          />
        </label>
        <label className="min-h-11 flex-row items-center self-end">
          <input
            type="checkbox"
            checked={attendance ? true : active}
            disabled={attendance !== undefined}
            onChange={(e) => change({ active: e.target.checked })}
          />{' '}
          {ar ? 'نشط' : 'Active'}
        </label>
      </div>
      <StudentContactPhones
        phones={contactPhones}
        preferred={primaryPhone}
        onPrimaryChange={(primaryPhone: PhoneField) => change({ primaryPhone })}
        onChange={(contactPhones) => change({ contactPhones })}
        ar={ar}
        readOnly={Boolean(submitDisabled)}
      />
      {nameError && (
        <p role="alert" id={errorId}>
          {nameError === 'first_name_required'
            ? ar
              ? 'الاسم الأول مطلوب.'
              : 'First name is required.'
            : nameError === 'name_length'
              ? ar
                ? 'يجب ألا يزيد الاسم الكامل عن 200 حرف.'
                : 'The full name must contain at most 200 characters.'
              : nameError === 'invalid_birth_year'
                ? ar
                  ? `أدخل سنة ميلاد بين 1900 و${maximumBirthYear}.`
                  : `Enter a birth year between 1900 and ${maximumBirthYear}.`
                : studentNameErrorMessage(nameError, ar)}
        </p>
      )}
      <StudentDuplicateWarning
        candidates={candidates}
        confirm={hasActiveDuplicate(duplicateIssue) ? () => submit(true) : undefined}
        disabled={submitDisabled}
        rename={Boolean(student)}
      />
      <div className="role-actions">
        <button className="primary" disabled={submitDisabled}>
          {ar ? 'حفظ الطالب' : 'Save student'}
        </button>
        <button className="secondary" type="button" onClick={cancel}>
          {ar ? 'إلغاء' : 'Cancel'}
        </button>
      </div>
      {suggestions.dialog}
    </form>
  )
}
