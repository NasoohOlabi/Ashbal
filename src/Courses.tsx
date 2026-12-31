import { whatsAppPages } from './whatsAppPages'
import { CopyViewLink } from './CopyViewLink'
import { Community } from './Community'
import { courseNameAr, courseNameEn } from './brand/names'
import { WorkspaceSectionLinks } from './WorkspaceSections'
import { WorkspaceBackButton } from './WorkspaceBackButton'
import './course-sections.css'
import dawnLantern from './assets/dawn-lantern.png'
import { WorkspacePageHeader } from './WorkspacePageHeader'
import { RowActions } from './RowActions'
import { TableControls, TableHeader, TableToolbar } from './DataTable'
import { useDataTable } from './useDataTable'
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Switch } from '@base-ui/react/switch'
import { pointerIntersection } from '@dnd-kit/collision'
import { Accessibility } from '@dnd-kit/dom'
import {
  DragDropProvider,
  DragOverlay,
  PointerSensor,
  useDraggable,
  useDroppable,
  useDragOperation,
} from '@dnd-kit/react'
import { useAdminBoardReplica } from './useRoleReplica'
import {
  ArrowRightLeft,
  Check,
  ChevronDown,
  Search,
  Download,
  GripVertical,
  History,
  ListOrdered,
  MessageCircle,
  Lock,
  LockOpen,
  Pencil,
  Plus,
  Star,
  UsersRound,
  UserRoundCog,
} from 'lucide-react'
import {
  courseDefaultSchema,
  neonAdminBoardSchema,
  type Course,
  type Enrollment,
} from '../shared/neon'
import type { CachedAccess } from './offlineAccess'
import { CourseExportDialog } from './CourseExportDialog'
import { projectEvents, type Attendance } from '../shared/ledger'
import { effectiveAttendance } from '../shared/effectiveAttendance'
import { catalogEdit, CatalogRevisions } from './accountRequest'
import { getNotebookView, request, type NotebookView } from './neon'
import { useStaffReplica } from './staffReplicaContext'
import {
  getSavedViews,
  getStoredNotebook,
  listPendingAttendance,
  snapshotKey,
} from './offlineAttendanceStore'
import { summaryAttendance } from './notebookSummary'
import { projectWorkspaceEvents } from './workspaceProjection'
import { useLanguage } from './useLanguage'
import { useWorkspaceToast } from './useWorkspaceToast'
import {
  backToSettings,
  courseListBack,
  openChildView,
  queryHref,
  replaceWorkspaceView,
  returnToParent,
  setQuery,
  useQueryState,
  type RosterGroupView,
} from './queryState'
import { CourseMemorization } from './Memorization'
import { CoursePoints } from './CoursePoints'
import { studentDisplayName, studentNameColumns } from './studentSearch'
import { instructorLabels } from './instructorLabels'
import { createStudentSearch } from './rankedStudentSearch'
import { useStudentSearchLearning } from './useStudentSearchLearning'
import { RosterGroups } from './RosterGroups'
import { workspaceChangeSchema } from '../shared/workspaceEdits'
import { useWorkspaceEdits } from './useWorkspaceEdits'
import { useRecordDraft } from './useRecordDraft'
import { useCourseGroups, groupEditOptions } from './useCourseGroups'

type Board = ReturnType<typeof neonAdminBoardSchema.parse>
const courseDefaultPath = '/api/admin/courses/default'
const unassignedGroup = 'unassigned'

type GroupMoveMember = {
  name: string
  enrollmentId: Enrollment['id']
  teacherId: Enrollment['teacherId']
}
type CourseGroup = {
  name: string
  members: (Omit<GroupMoveMember, 'teacherId'> & { provisional: boolean })[]
}

function GroupMember({
  name,
  enrollmentId,
  teacherId,
  canMove,
  ar,
  disabled,
  openMove,
}: GroupMoveMember & {
  canMove: boolean
  ar: boolean
  disabled: boolean
  openMove: (member: GroupMoveMember) => void
}) {
  const { ref, handleRef, isDragging } = useDraggable({
    id: enrollmentId,
    disabled: disabled || !canMove,
    data: { teacherId, name },
  })
  const moveLabel = ar ? `نقل ${name} إلى مجموعة` : `Move ${name} to group`
  const dragLabel = `${ar ? 'اسحب الطالب' : 'Drag student'}: ${name}`
  return (
    <li ref={ref} className={`course-group-member${isDragging ? ' is-dragging' : ''}`}>
      {canMove && (
        <button
          ref={handleRef}
          type="button"
          tabIndex={-1}
          className="course-group-grip"
          aria-label={dragLabel}
          title={dragLabel}
          disabled={disabled}
        >
          <GripVertical size={18} aria-hidden="true" />
        </button>
      )}
      <bdi className="min-w-0 flex-1 [overflow-wrap:anywhere]">{name}</bdi>
      {canMove && (
        <button
          type="button"
          className="secondary course-group-move"
          aria-label={moveLabel}
          aria-haspopup="dialog"
          title={moveLabel}
          disabled={disabled}
          onClick={() => openMove({ name, enrollmentId, teacherId })}
        >
          <ArrowRightLeft size={18} aria-hidden="true" />
        </button>
      )}
    </li>
  )
}

function GroupSection({
  teacherId,
  group,
  canMove,
  ar,
  disabled,
  openMove,
  eligible,
}: {
  teacherId: Enrollment['teacherId']
  eligible: boolean
  group: CourseGroup
  canMove: boolean
  ar: boolean
  disabled: boolean
  openMove: (member: GroupMoveMember) => void
}) {
  const { source } = useDragOperation()
  const { ref, isDropTarget } = useDroppable({
    id: teacherId ?? 'unassigned',
    disabled: disabled || !eligible || source?.data?.teacherId === teacherId,
    collisionDetector: pointerIntersection,
  })
  return (
    <details ref={ref} className="rounded-lg border border-[var(--dark-border,#cde1df)] px-3">
      <summary
        data-course-group={teacherId ?? 'unassigned'}
        data-drop-target={isDropTarget || undefined}
        className={`course-group-target min-h-11 cursor-pointer py-2.5 font-medium [overflow-wrap:anywhere]${isDropTarget ? ' is-drop-target' : ''}`}
      >
        <bdi>{group.name}</bdi> ({group.members.length})
      </summary>
      {group.members.length ? (
        <ul className="space-y-2 pb-3">
          {group.members.map(({ name, enrollmentId, provisional }) => (
            <GroupMember
              key={enrollmentId}
              {...{ name, enrollmentId, teacherId, ar, disabled, openMove }}
              canMove={canMove && !provisional}
            />
          ))}
        </ul>
      ) : (
        <p className="muted pb-3">{ar ? 'لا يوجد طلاب' : 'No students'}</p>
      )}
    </details>
  )
}

function CourseGroups({
  ar,
  board,
  enrollments,
  disabled,
  move,
}: {
  ar: boolean
  board: Board
  enrollments: Enrollment[]
  disabled: boolean
  move: (enrollmentId: string, teacherId: Enrollment['teacherId']) => void
}) {
  const [member, setMember] = useState<GroupMoveMember | null>(null)
  const dialogRef = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const dialog = dialogRef.current
    if (dialog && !dialog.open) dialog.showModal()
  }, [member])
  function closeMove() {
    dialogRef.current?.close()
    setMember(null)
  }

  const unassigned = ar ? 'غير معيّن' : 'Unassigned'
  // The roster list can omit administrators who have no assigned students.
  const profiles = new Map(board.teachers.map(({ teacherId, name }) => [teacherId, name]))
  for (const profile of board.teacherDirectory) {
    if (profile.role === 'administrator') profiles.set(profile.teacherId, profile.name)
  }
  const staff = board.accounts.flatMap(({ teacherId, role }) => {
    if (!teacherId || (role !== 'teacher' && role !== 'administrator')) return []
    const name = profiles.get(teacherId)
    return name ? [{ id: teacherId, name, role }] : []
  })
  const labels = instructorLabels(staff, ar)
  const groups = new Map<Enrollment['teacherId'], CourseGroup>()
  for (const [teacherId, name] of profiles)
    groups.set(teacherId, { name: labels.get(teacherId) ?? name, members: [] })
  groups.set(null, { name: unassigned, members: [] })
  const activeByStudent = new Map(
    enrollments.filter((entry) => entry.active).map((entry) => [entry.studentId, entry]),
  )
  for (const student of board.students) {
    const entry = activeByStudent.get(student.studentId)
    if (!entry) continue
    const group = groups.get(entry.teacherId) ?? {
      name: entry.teacherName ?? (ar ? 'معلم غير متاح' : 'Unavailable teacher'),
      members: [],
    }
    group.members.push({
      name: studentDisplayName(student),
      enrollmentId: entry.id,
      provisional: entry.provisional === true,
    })
    groups.set(entry.teacherId, group)
  }
  const destinations = [...groups].flatMap(([teacherId, group]) =>
    teacherId === null || labels.has(teacherId) ? [{ teacherId, name: group.name }] : [],
  )
  const visibleGroups = [...groups].filter(
    ([teacherId, group]) => !teacherId || group.members.length,
  )
  return (
    <DragDropProvider
      sensors={[PointerSensor]}
      plugins={(defaults) => defaults.filter((plugin) => plugin !== Accessibility)}
      onDragEnd={(event) => {
        const { source, target } = event.operation
        if (event.canceled || disabled || !source || !target) return
        const enrollment = enrollments.find((entry) => entry.id === source.id && entry.active)
        const destination = destinations.find(
          (entry) => (entry.teacherId ?? 'unassigned') === target.id,
        )
        if (enrollment && destination && enrollment.teacherId !== destination.teacherId)
          move(enrollment.id, destination.teacherId)
      }}
    >
      {visibleGroups.map(([teacherId, group]) => (
        <GroupSection
          key={teacherId ?? 'unassigned'}
          {...{ teacherId, group, ar, disabled }}
          openMove={setMember}
          eligible={destinations.some((destination) => destination.teacherId === teacherId)}
          canMove={destinations.some((destination) => destination.teacherId !== teacherId)}
        />
      ))}
      {member && (
        <dialog
          ref={dialogRef}
          className="grade-dialog course-group-move-dialog rounded-xl border border-[var(--dark-border,#cde1df)]"
          aria-labelledby="group-move-title"
          dir={ar ? 'rtl' : 'ltr'}
          onCancel={(event) => {
            event.preventDefault()
            closeMove()
          }}
        >
          <h2 id="group-move-title" className="text-lg font-semibold [overflow-wrap:anywhere]">
            {ar ? 'نقل' : 'Move'} <bdi>{member.name}</bdi> {ar ? 'إلى مجموعة' : 'to group'}
          </h2>
          <div className="course-group-destinations">
            {destinations
              .filter((destination) => destination.teacherId !== member.teacherId)
              .map((destination) => (
                <button
                  key={destination.teacherId ?? 'unassigned'}
                  type="button"
                  className="secondary"
                  disabled={disabled}
                  onClick={() => {
                    closeMove()
                    move(member.enrollmentId, destination.teacherId)
                  }}
                >
                  <bdi>{destination.name}</bdi>
                </button>
              ))}
          </div>
          <button type="button" className="secondary justify-self-end" onClick={closeMove}>
            {ar ? 'إلغاء' : 'Cancel'}
          </button>
        </dialog>
      )}
      <DragOverlay className="course-group-overlay">
        {(source) => <bdi>{typeof source.data?.name === 'string' ? source.data.name : ''}</bdi>}
      </DragOverlay>
    </DragDropProvider>
  )
}

function CourseForm({
  course,
  ar,
  busy,
  submit,
}: {
  course?: Course
  ar: boolean
  busy: boolean
  submit: (
    values: Pick<
      Course,
      'id' | 'name' | 'requiresEnrollment' | 'pointsEnabled' | 'visibleToParents'
    >,
    revision?: string,
  ) => Promise<void>
}) {
  const [id] = useState(() => course?.id ?? crypto.randomUUID())
  const [{ name, pointsEnabled, visibleToParents, requiresEnrollment, revision }, change] =
    useRecordDraft({
      name: course?.name ?? '',
      pointsEnabled: course?.pointsEnabled !== false,
      visibleToParents: course?.visibleToParents !== false,
      requiresEnrollment: course?.requiresEnrollment !== false,
      revision: course?.revision,
    })
  const pointsLabel = ar ? 'إظهار النقاط والواجبات' : 'Show points and homework'
  return (
    <form
      className="course-form grid gap-5"
      onSubmit={(event) => {
        event.preventDefault()
        void submit({ id, name, requiresEnrollment, pointsEnabled, visibleToParents }, revision)
      }}
    >
      <label>
        {ar ? 'اسم الدورة' : 'Course name'}
        <input
          placeholder={ar ? 'مثلاً شتاء ٢٠٢٦' : 'e.g. Winter 2026'}
          name="name"
          autoComplete="off"
          data-protonpass-ignore="true"
          required
          maxLength={200}
          value={name}
          onChange={(event) => change({ name: event.target.value })}
        />
      </label>
      <label className="min-w-0">
        {ar ? 'طريقة التسجيل' : 'Enrollment mode'}
        <select
          name="enrollmentMode"
          value={requiresEnrollment ? 'manual' : 'automatic'}
          onChange={(event) => change({ requiresEnrollment: event.target.value !== 'automatic' })}
        >
          <option value="manual">{ar ? 'تسجيل يدوي' : 'Manual enrollment'}</option>
          <option value="automatic">
            {ar ? 'تلقائي عند أول سجل' : 'Automatic on first record'}
          </option>
        </select>
        <span className="muted block text-sm">
          {requiresEnrollment
            ? ar
              ? 'يجب أن يسجّل المسؤول الطالب في الدورة قبل إضافة أي سجل له.'
              : 'An administrator must enroll the student before you can add course records.'
            : ar
              ? 'يُسجّل الطالب تلقائيًا عند حفظ أول سجل له في الدورة.'
              : 'Saving the first course record automatically enrolls the student.'}
        </span>
      </label>
      <div className="col-span-full flex flex-wrap items-center justify-between gap-3 sm:flex-nowrap sm:text-sm border-t border-[#e8e4d4] pt-4">
        {(
          [
            [
              'visibleToParents',
              ar ? 'دورة داخلية (للكادر فقط)' : 'Internal course (staff only)',
              !visibleToParents,
            ],
            ['pointsEnabled', pointsLabel, pointsEnabled],
          ] as const
        ).map(([field, label, checked]) => (
          <Switch.Root
            key={field}
            aria-label={label}
            checked={checked}
            onCheckedChange={(value) =>
              change({ [field]: field === 'visibleToParents' ? !value : value })
            }
            disabled={busy}
            className="group inline-flex min-h-11 cursor-pointer items-center gap-2 rounded-lg text-start focus-visible:outline-2 focus-visible:outline-offset-2 data-disabled:cursor-default data-disabled:opacity-50"
          >
            <span className="flex h-5 w-9 shrink-0 items-center justify-start rounded-full bg-[#868169] p-0.5 group-data-checked:justify-end group-data-checked:bg-[#625d30]">
              <Switch.Thumb className="size-4 rounded-full bg-white" />
            </span>
            {label}
          </Switch.Root>
        ))}
        <button className="primary shrink-0 max-sm:w-full" disabled={busy}>
          {ar ? 'حفظ الدورة' : 'Save course'}
        </button>
      </div>
    </form>
  )
}

type CourseSection = 'students' | 'groups' | 'points' | 'history' | 'memorization'
type CoursePageSection = CourseSection | 'group-assignments'
export const dawnCourseName = 'رجال الفجر'

function CourseSections({
  course,
  ar,
  current,
}: {
  course: Pick<Course, 'id' | 'pointsEnabled'>
  ar: boolean
  current: CoursePageSection
}) {
  const { rosterGroupView } = useQueryState()
  const levels =
    current === 'group-assignments'
      ? 1
      : current === 'groups' && rosterGroupView !== 'list'
        ? ['teacher', 'transfer', 'remove'].includes(rosterGroupView)
          ? 2
          : 1
        : 0
  const sections = [
    {
      id: 'students',
      short: ar ? 'طلاب' : 'Roster',
      label: ar ? 'الطلاب' : 'Students',
      accessible: ar ? 'إدارة طلاب الدورة' : 'Manage course students',
    },
    {
      id: 'groups',
      short: ar ? 'فرق' : 'Groups',
      label: ar ? '\u0627\u0644\u0645\u062c\u0645\u0648\u0639\u0627\u062a' : 'Groups',
      accessible: ar
        ? '\u0625\u062f\u0627\u0631\u0629 \u0627\u0644\u0645\u062c\u0645\u0648\u0639\u0627\u062a'
        : 'Manage groups',
    },
    {
      id: 'points',
      short: ar ? 'نقاط' : 'Points',
      label: ar ? 'النقاط' : 'Points',
      accessible: ar ? 'نقاط الدورة' : 'Course points',
    },
    {
      id: 'homework',
      short: ar ? 'واجبات' : 'Tasks',
      label: ar ? 'الواجبات' : 'Homework',
      accessible: ar ? 'واجبات الدورة' : 'Course homework',
    },
    {
      id: 'history',
      short: ar ? 'سجل' : 'Log',
      label: ar ? 'السجل' : 'History',
      accessible: ar ? 'سجل الدورة' : 'Course history',
    },
    {
      id: 'memorization',
      short: ar ? 'حفظ' : 'Pages',
      label: ar ? 'الحفظ' : 'Memorization',
      accessible: ar ? 'حفظ الدورة' : 'Course memorization',
    },
  ] as const
  const visibleSections = sections.filter(
    ({ id }) =>
      course.pointsEnabled !== false ||
      (id !== 'points' && id !== 'memorization' && id !== 'homework'),
  )
  return (
    <WorkspaceSectionLinks
      ar={ar}
      label={ar ? 'أقسام الدورة' : 'Course sections'}
      className="course-sections"
      current={current === 'group-assignments' ? 'groups' : current}
      sections={visibleSections.map(({ id, label, accessible, short }) => ({
        id,
        accessible,
        label: (
          <>
            <span className="course-sections-full-label">{label}</span>
            <span className="course-sections-short-label">{short}</span>
          </>
        ),
        href: `?${new URLSearchParams(
          id === 'homework'
            ? { page: 'app', view: 'homework', course: course.id, homeworkView: 'summary' }
            : { page: 'app', view: 'courses', course: course.id, courseView: id },
        )}`,
        navigate: () => {
          if (id === 'homework') {
            openChildView({
              view: 'homework',
              course: course.id,
              homeworkView: 'summary',
              student: '',
            })
            return
          }
          if (current !== id)
            replaceWorkspaceView(
              {
                view: 'courses',
                course: course.id,
                courseView: id,
                tab: '',
                q: '',
                group: '',
                student: '',
                rosterGroup: '',
                rosterGroupView: '',
              },
              levels,
            )
        },
      }))}
    />
  )
}

export function CoursePageHeader({
  course,
  ar,
  current,
  actions,
}: {
  course: Pick<Course, 'id' | 'name' | 'pointsEnabled'>
  ar: boolean
  current: CoursePageSection
  actions?: React.ReactNode
}) {
  const section = {
    students: ar
      ? '\u0625\u062f\u0627\u0631\u0629 \u0627\u0644\u0637\u0644\u0627\u0628'
      : 'Manage students',
    groups: ar
      ? '\u0625\u062f\u0627\u0631\u0629 \u0627\u0644\u0645\u062c\u0645\u0648\u0639\u0627\u062a'
      : 'Manage groups',
    'group-assignments': ar ? 'تعيينات معلمي الدورة' : 'Course teacher assignments',
    points: ar ? 'النقاط' : 'Points',
    history: ar ? '\u0627\u0644\u0633\u062c\u0644' : 'History',
    memorization: ar ? 'الحفظ' : 'Memorization',
  }[current]
  const back =
    current === 'group-assignments'
      ? {
          label: ar ? 'العودة إلى المجموعات' : 'Back to groups',
          onClick: () => returnToParent({ courseView: 'groups' }),
        }
      : courseListBack(ar)
  const header = (
    <WorkspacePageHeader
      parent={<WorkspaceBackButton {...back} />}
      title={
        <>
          <bdi>{course.name}</bdi>
          {' \u2014 '}
          {section}
        </>
      }
      actions={actions}
    >
      <CourseSections course={course} ar={ar} current={current} />
    </WorkspacePageHeader>
  )
  if (course.name !== dawnCourseName) return header
  return (
    <div className="course-dawn-header">
      <img className="course-dawn-lantern" src={dawnLantern} alt="" aria-hidden="true" />
      {header}
    </div>
  )
}

const studentBatch = 32

// A course can have hundreds of rows, each with several live form controls.
// Keep the full sorted/filtered model for search, export and bulk actions.
// Only mount more rows as scrolling or keyboard focus approaches them.
function MembershipRows<T extends { studentId: string }>({
  rows,
  children,
}: {
  rows: T[]
  children: (student: T) => React.ReactNode
}) {
  const body = useRef<HTMLTableSectionElement>(null)
  const [limit, setLimit] = useState(studentBatch)
  const more = rows.length > limit && typeof IntersectionObserver !== 'undefined'
  const last = more ? rows[limit - 1].studentId : undefined
  useEffect(() => {
    const row = body.current?.lastElementChild
    if (!last || !row) return
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry.isIntersecting) setLimit(limit + studentBatch)
      },
      { rootMargin: '800px 0px' },
    )
    observer.observe(row)
    return () => observer.disconnect()
  }, [last, limit])
  return (
    <tbody
      ref={body}
      onFocusCapture={(event) => {
        if (more && event.currentTarget.lastElementChild?.contains(event.target))
          setLimit(limit + studentBatch)
      }}
    >
      {(more ? rows.slice(0, limit) : rows).map(children)}
    </tbody>
  )
}

export function Courses({
  canWrite,
  userId,
  courses,
  enrollments,
  refreshAfterWrite,
  personalDefault,
  chooseDefault,
  cached,
}: {
  canWrite: boolean
  userId: string
  courses: Course[]
  enrollments: Enrollment[]
  refreshAfterWrite: () => Promise<boolean>
  personalDefault: string
  chooseDefault: (course: string) => void
  cached?: CachedAccess
}) {
  const { language, errorMessage } = useLanguage()
  const ar = language === 'ar'
  const addStudentLabel = ar ? 'إضافة طالب جديد إلى هذه الدورة' : 'Add new student to this course'
  const query = useQueryState()
  const course = courses.find((item) => item.id === query.course)
  const globalDefault = courses.find((item) => item.globalDefault)?.id ?? ''
  const { data: board, error: boardError, refresh: refreshBoard } = useAdminBoardReplica()
  const offline = Boolean(cached)
  const { delivery, entries: workspaceEdits } = useWorkspaceEdits()
  const ledger = useStaffReplica()
  const readOnly = !canWrite || (offline && !delivery)
  const offlineRef = useRef(offline)
  useEffect(() => {
    offlineRef.current = offline
  }, [offline])
  const [draftIds, setDraftIds] = useState<Record<string, string>>({})
  const [error, setError] = useState('')
  const [saved, setSaved] = useState<boolean | string>(false)
  const savedEntry = workspaceEdits.find((entry) => entry.id === saved)
  const [busy, setBusy] = useState(false)
  const exportButton = useRef<HTMLButtonElement>(null)
  const [exportData, setExportData] = useState<{
    courseId: string
    attendance?: { value: Attendance }[]
    unavailable?: boolean
  } | null>(null)
  const [selected, setSelected] = useState<Record<string, string[]>>({})
  const [expandedStudent, setExpandedStudent] = useState<string | null>(null)
  const [bulkChoice, setBulkChoice] = useState<{ courseId: string; value: string } | null>(null)
  const [groupDrafts, setGroupDrafts] = useState<Record<string, { groupId: string | null }>>({})
  const [groupWritesPending, setGroupWritesPending] = useState(0)
  const waPage = whatsAppPages(ar).find((item) => item.destination === query.courseView)
  const catalogCourseId =
    waPage || (query.courseView === 'students' && query.studentMode !== 'books')
      ? course?.id
      : undefined
  const {
    groups: courseGroups,
    error: catalogError,
    refresh: refreshGroups,
  } = useCourseGroups(userId, catalogCourseId)
  const [failedSaves, setFailedSaves] = useState<Record<string, () => void>>({})
  const [pendingChecks, setPendingChecks] = useState<Record<string, boolean>>({})
  const revisions = useRef(new CatalogRevisions())
  const writeQueue = useRef<Promise<void>>(Promise.resolve())
  const readbackQueue = useRef<Promise<void>>(Promise.resolve())
  const pendingSaves = useRef(0)
  useEffect(() => {
    if (!saved) return
    const timer = window.setTimeout(() => setSaved(false), 4_000)
    return () => window.clearTimeout(timer)
  }, [saved])
  function submit(
    path: string,
    body: unknown,
    onSuccess?: () => void,
    saveKey?: string,
    options?: {
      refreshOnly?: boolean
      check?: { key: string; checked: boolean }
      edit?: ReturnType<typeof catalogEdit>
      feedback?: { start: () => void; written: () => void; settle: () => void }
    },
  ) {
    const { refreshOnly = false, check, feedback } = options ?? {}
    const local = delivery && path !== courseDefaultPath
    if (readOnly || (offline && !local)) return Promise.resolve(false)
    let edit =
      options?.edit ??
      (typeof path === 'string'
        ? catalogEdit(body, path.startsWith('/api/admin/courses') ? courses : enrollments)
        : undefined)
    if (check) setPendingChecks((current) => ({ ...current, [check.key]: check.checked }))
    feedback?.start()
    let writing = Boolean(feedback)
    const finishWrite = () => {
      if (!writing) return
      writing = false
      feedback?.written()
    }
    pendingSaves.current += 1
    setBusy(true)
    let pendingId: string | undefined
    const write = writeQueue.current.then(async () => {
      if (offlineRef.current && !local)
        throw new Error(
          ar
            ? `اتصل ب${courseNameAr} لحفظ تغييرات الدورة.`
            : `Connect to the ${courseNameEn} to save course changes.`,
        )
      if (!refreshOnly) {
        if (delivery && local) {
          const change = workspaceChangeSchema.parse({ path, body })
          const options =
            change.path === '/api/groups/enrollments'
              ? groupEditOptions(
                  change.body.studentIds.flatMap((id) => courseEntriesByStudent.get(id) ?? []),
                  courseGroups?.find((group) => group.id === change.body.groupId),
                )
              : {
                  base: edit?.base,
                  partialBase: edit?.partialBase,
                  create:
                    (change.path === '/api/admin/courses' &&
                      !courses.some((row) => row.id === change.body.id)) ||
                    (change.path === '/api/admin/enrollments/membership' &&
                      !enrollments.some((row) => row.id === change.body.id)),
                }
          pendingId = await delivery.save(change, options)
        } else if (edit) {
          if (!options?.edit) edit = revisions.current.advance(edit)
          const result = await request(path, userId, body, true, edit)
          if (
            path === '/api/admin/enrollments/assignment' ||
            path === '/api/admin/enrollments/materials'
          )
            revisions.current.acknowledge(edit, result)
          if (path === courseDefaultPath) courseDefaultSchema.parse(result)
        }
      }
      finishWrite()
    })
    writeQueue.current = write.catch(() => undefined)
    const operation = readbackQueue.current.then(async () => {
      setError('')
      setSaved(false)
      if (saveKey)
        setFailedSaves((current) => {
          const next = { ...current }
          delete next[saveKey]
          return next
        })
      let writeSucceeded = refreshOnly
      try {
        await write
        writeSucceeded = true
        if (!local && path === '/api/admin/courses/status') {
          await refreshBoard()
        }
        if (!local && !(await refreshAfterWrite())) {
          if (path === courseDefaultPath) throw new Error('Could not refresh the global default.')
          if (saveKey) throw new Error('Could not refresh student changes')
        }
        onSuccess?.()
        setSaved(pendingId ?? true)
        return true
      } catch (cause) {
        if (saveKey)
          setFailedSaves((current) => ({
            ...current,
            [saveKey]: () =>
              void submit(path, body, onSuccess, saveKey, {
                ...options,
                refreshOnly: writeSucceeded,
                edit,
              }),
          }))
        else setError(errorMessage(cause instanceof Error ? cause.message : 'Save failed'))
        return false
      } finally {
        finishWrite()
        feedback?.settle()
        if (check)
          setPendingChecks((current) => {
            const next = { ...current }
            delete next[check.key]
            return next
          })
        pendingSaves.current -= 1
        if (!pendingSaves.current) setBusy(false)
      }
    })
    readbackQueue.current = operation.then(() => undefined)
    return operation
  }
  function assignCourseGroup(
    courseId: string,
    studentIds: string[],
    groupId: string | null,
    kind: 'single' | 'bulk',
    onSuccess?: () => void,
  ) {
    const draft = { groupId }
    const keys = studentIds.map((studentId) => `${courseId}:${studentId}`)
    return submit(
      '/api/groups/enrollments',
      { courseId, studentIds, groupId },
      onSuccess,
      `course-group:${courseId}:${kind}`,
      {
        feedback: {
          start: () => {
            setGroupWritesPending((count) => count + 1)
            setGroupDrafts((current) => ({
              ...current,
              ...Object.fromEntries(keys.map((key) => [key, draft])),
            }))
          },
          written: () => setGroupWritesPending((count) => count - 1),
          settle: () =>
            setGroupDrafts((current) => {
              const next = { ...current }
              for (const key of keys) {
                if (next[key] === draft) delete next[key]
              }
              return next
            }),
        },
      },
    )
  }
  const go = (courseView: string, courseId = query.course) =>
    openChildView({ courseView, course: courseId, q: '', group: '', student: '' })
  function navigateGroups(mode: RosterGroupView, id = query.rosterGroup) {
    const values = {
      rosterGroupView: mode === 'list' ? '' : mode,
      rosterGroup: mode === 'list' || mode === 'new' ? '' : id,
    }
    if (mode === 'list' && query.rosterGroupView === 'remove') returnToParent(values, 2)
    else if (mode === 'list') returnToParent(values)
    else if (mode === 'group' && ['teacher', 'transfer', 'remove'].includes(query.rosterGroupView))
      returnToParent(values)
    else if (mode === 'group' && query.rosterGroupView === 'new') setQuery(values)
    else openChildView(values)
  }
  const back = courseListBack(ar, { clearStudentFilters: true })
  const notify = useWorkspaceToast()
  const courseEntries = enrollments.filter((item) => item.courseId === query.course)
  const courseEntriesByStudent = new Map(courseEntries.map((entry) => [entry.studentId, entry]))
  const courseGroupsById = new Map(courseGroups?.map((group) => [group.id, group.name]))
  const exportLabel = ar ? 'تصدير Excel' : 'Export Excel'
  async function loadExportAttendance(courseId: string) {
    const key = snapshotKey(userId)
    const scope = { kind: 'summary', course: courseId } as const
    try {
      let records
      if (ledger.loaded && !ledger.focus) {
        records = projectEvents(ledger.events).attendance
      } else {
        const saved = await getSavedViews(userId, key, scope).catch(() => null)
        // A catalog-only restart still has the full notebook on disk.
        // Load it only when the user requests the attendance sheet.
        const snapshot: NotebookView =
          saved?.view ??
          (saved &&
            (await getStoredNotebook(key, saved.largeNotebook).catch(() => null))?.notebook) ??
          (await getNotebookView(userId, scope))
        const pending = await listPendingAttendance(userId)
        const events = projectWorkspaceEvents(
          snapshot.events,
          workspaceEdits,
          snapshot.teacher.name,
        )
        const ids = new Set(events.map((event) => event.id))
        const projected = projectEvents([
          ...events,
          ...pending.map((item) => item.event).filter((event) => !ids.has(event.id)),
        ])
        records =
          snapshot.focus?.kind === 'summary'
            ? summaryAttendance(snapshot.focus.summary, projected.attendanceVersions)
            : projected.attendance
      }
      if (key !== snapshotKey(userId)) return
      const attendance = effectiveAttendance(records, courseEntries, board?.students ?? [])
      setExportData((current) =>
        current?.courseId === courseId ? { courseId, attendance } : current,
      )
    } catch {
      setExportData((current) =>
        current?.courseId === courseId ? { courseId, unavailable: true } : current,
      )
    }
  }
  const searchStudents = useMemo(
    () => createStudentSearch(board?.students ?? []),
    [board?.students],
  )
  const membershipQuery = board && course && query.courseView === 'students' ? query.q : ''
  const membershipLearning = useStudentSearchLearning(
    JSON.stringify([userId, 'administrator', 'course-members', course?.id ?? '']),
    membershipQuery,
  )
  const matching = searchStudents(membershipQuery, { preference: membershipLearning.preference })
  const courseTable = useDataTable('courses', courses, [
    { id: 'name', label: ar ? 'الدورة' : 'Course', value: (item) => item.name },
    {
      id: 'status',
      choices: ar ? ['مفتوحة', 'مغلقة'] : ['Open', 'Closed'],
      label: ar ? 'الحالة' : 'Status',
      value: (item) => (item.open ? (ar ? 'مفتوحة' : 'Open') : ar ? 'مغلقة' : 'Closed'),
    },
  ])
  const materials = [
    { item: 'folder', label: ar ? 'استلم الملف' : 'Folder received', date: 'folderReceivedOn' },
    {
      item: 'quranJuz',
      label: ar ? 'استلم جزء القرآن' : 'Qur’an juz’ received',
      date: 'quranJuzReceivedOn',
    },
  ] as const
  const membershipColumns: Parameters<typeof useDataTable<(typeof matching)[number]>>[2] = [
    {
      id: 'first',
      label: ar ? 'الاسم الأول' : 'First name',
      filterMode: 'studentName',
      value: (s) => studentNameColumns(s).first,
    },
    {
      id: 'last',
      filterMode: 'studentName',
      label: ar ? 'اسم العائلة' : 'Last name',
      value: (s) => studentNameColumns(s).last,
    },
    {
      id: 'groupName',
      label: ar ? 'مجموعة سجل الطلاب' : 'Roster group',
      value: (s) => s.groupName ?? '',
    },
    {
      id: 'courseGroup',
      label: ar ? 'مجموعة الدورة' : 'Course group',
      value: (s) => {
        const draft = groupDrafts[`${course?.id}:${s.studentId}`]
        const id = draft ? draft.groupId : courseEntriesByStudent.get(s.studentId)?.groupId
        return courseGroupsById.get(id ?? '') ?? ''
      },
    },
    {
      id: 'enrolled',
      choices: ar ? ['نعم', 'لا'] : ['Yes', 'No'],
      label: ar ? 'مسجل' : 'Enrolled',
      value: (s) =>
        courseEntriesByStudent.get(s.studentId)?.active ? (ar ? 'نعم' : 'Yes') : ar ? 'لا' : 'No',
    },
    ...materials.map(({ item, label, date }) => ({
      id: item,
      label,
      choices: ar ? ['نعم', 'لا'] : ['Yes', 'No'],
      value: (s: (typeof matching)[number]) => {
        const received = courseEntriesByStudent.get(s.studentId)?.[date]
        return received ? (ar ? 'نعم' : 'Yes') : ar ? 'لا' : 'No'
      },
    })),
  ]
  const membershipTable = useDataTable(
    'course-students',
    matching,
    membershipColumns.filter(
      (column) =>
        query.studentMode === 'all' ||
        (query.studentMode === 'groups'
          ? !['folder', 'quranJuz'].includes(column.id)
          : ['first', 'last', 'enrolled', 'folder', 'quranJuz'].includes(column.id)),
    ),
  )
  useLayoutEffect(() => {
    if (membershipQuery.trim())
      membershipLearning.observe(membershipTable.rows.map(({ studentId }) => studentId))
  })
  const canAssignGroup = (studentId: string) => {
    const entry = courseEntriesByStudent.get(studentId)
    return entry?.active && !entry.provisional
  }
  const selectedIds = (selected[course?.id ?? ''] ?? []).filter(canAssignGroup)
  const visibleIds = membershipTable.rows.map(({ studentId }) => studentId).filter(canAssignGroup)
  const bulkGroup = bulkChoice && bulkChoice.courseId === course?.id ? bulkChoice.value : ''
  const bulkGroupAvailable = bulkGroup === unassignedGroup || courseGroupsById.has(bulkGroup)
  const bulkGroupSaveKey = `course-group:${course?.id}:bulk`
  const singleGroupSaveKey = `course-group:${course?.id}:single`
  const retryGroupKey = failedSaves[singleGroupSaveKey] ? singleGroupSaveKey : bulkGroupSaveKey
  const retryGroupSave = failedSaves[retryGroupKey]
  const retries = Object.entries(failedSaves)
    .filter(([key]) => !key.startsWith('course-group:'))
    .map(([, retry]) => retry)
  const noGroup = ar ? 'بلا مجموعة' : 'No group'
  const courseView = query.courseView
  const groupsList = courseView === 'groups' && query.rosterGroupView === 'list'
  const courseHeader =
    course &&
    (courseView === 'students' ||
      groupsList ||
      courseView === 'group-assignments' ||
      courseView === 'points' ||
      courseView === 'memorization') ? (
      <CoursePageHeader
        course={course}
        ar={ar}
        current={courseView}
        actions={
          courseView === 'students' ? (
            <div className="table-toolbar-actions">
              <TableControls model={membershipTable} />
              <CopyViewLink />
              <button
                ref={exportButton}
                type="button"
                className="secondary icon-button"
                aria-label={exportLabel}
                title={exportLabel}
                disabled={!board}
                onClick={() => setExportData({ courseId: course.id })}
              >
                <Download size={18} aria-hidden="true" />
              </button>
            </div>
          ) : groupsList ? (
            <button
              type="button"
              className="primary icon-button"
              onClick={() => navigateGroups('new')}
              disabled={!board || readOnly}
              aria-label={ar ? 'إضافة مجموعة' : 'Add group'}
              title={ar ? 'إضافة مجموعة' : 'Add group'}
            >
              <Plus size={18} aria-hidden="true" />
            </button>
          ) : undefined
        }
      />
    ) : null
  const dawnHeader = course?.name === dawnCourseName ? courseHeader : null
  const panel = (
    <section
      className={`panel space-y-5 ${
        query.courseView === 'create' || query.courseView === 'edit'
          ? 'mx-auto w-full max-w-xl'
          : ''
      }`}
    >
      <div className="course-save-status" role="status">
        {saved && savedEntry?.state !== 'review' && (
          <span className="flex items-center gap-2 rounded-lg px-4 py-2.5 text-sm font-medium text-white shadow-lg">
            <Check aria-hidden="true" size={18} />
            {savedEntry?.state === 'pending'
              ? ar
                ? 'حُفظت على جهازك. المزامنة قيد الانتظار.'
                : 'Saved on this device. Waiting to sync.'
              : ar
                ? 'تم الحفظ'
                : 'Saved'}
          </span>
        )}
      </div>
      {!query.courseView && (
        <TableToolbar model={courses.length ? courseTable : undefined}>
          <div className="workspace-page-context">
            <WorkspaceBackButton {...backToSettings(ar)} />
            <h1 className="title">{ar ? 'الدورات' : 'Courses'}</h1>
          </div>
        </TableToolbar>
      )}
      {cached?.offline && query.courseView !== 'points' && !delivery && (
        <p role="status">
          {ar
            ? `اتصل ب${courseNameAr} لحفظ تغييرات الدورة.`
            : `Connect to the ${courseNameEn} to save course changes.`}
        </p>
      )}
      {(error || (!board && boardError)) && <p role="alert">{error || boardError}</p>}
      {retries.length > 0 && (
        <div className="flex flex-wrap items-center gap-3">
          <p role="alert">
            {ar ? 'تعذر تأكيد حفظ تغييرات الطلاب.' : 'Could not confirm the student changes.'}
          </p>
          <button
            className="secondary"
            disabled={busy || readOnly}
            onClick={() => retries.forEach((retry) => retry())}
          >
            {ar ? 'إعادة المحاولة' : 'Retry'}
          </button>
        </div>
      )}
      {!query.courseView && (
        <>
          <button className="primary" onClick={() => go('create', '')}>
            {ar ? 'إنشاء دورة' : 'Create course'}
          </button>
          {!courses.length && <p>{ar ? 'لا توجد دورات بعد.' : 'No courses yet.'}</p>}
          {courses.length > 0 && (
            <div
              className="role-table-scroll course-list-scroll"
              role="region"
              aria-label={ar ? 'قائمة الدورات' : 'Course list'}
              tabIndex={0}
            >
              <table className="role-table course-list-table w-full table-fixed" role="table">
                <TableHeader model={courseTable} actions />
                <tbody role="rowgroup">
                  {courseTable.rows.map((item) => (
                    <tr key={item.id} role="row">
                      <td role="cell">
                        <a
                          className="course-name-link"
                          onClick={(event) => {
                            if (
                              event.button !== 0 ||
                              event.metaKey ||
                              event.ctrlKey ||
                              event.shiftKey ||
                              event.altKey
                            )
                              return
                            event.preventDefault()
                            go('students', item.id)
                          }}
                          href={`?${new URLSearchParams({ page: 'app', view: 'courses', course: item.id, courseView: 'students' })}`}
                        >
                          <bdi>{item.name}</bdi>
                        </a>
                        {item.id === personalDefault && (
                          <span className="course-current">
                            {ar ? 'الدورة الحالية' : 'Current course'}
                          </span>
                        )}
                      </td>
                      <td role="cell">
                        {item.open ? (ar ? 'مفتوحة' : 'Open') : ar ? 'مغلقة' : 'Closed'}
                      </td>
                      <td role="cell">
                        <RowActions
                          name={item.name}
                          rowShortcut
                          ar={ar}
                          inlineIcons
                          actions={[
                            ...(item.id === personalDefault
                              ? []
                              : [
                                  {
                                    label: ar ? 'تعيين كافتراضية' : 'Make default',
                                    icon: Star,
                                    disabled: !item.open,
                                    onClick: () => chooseDefault(item.id),
                                  },
                                ]),
                            {
                              label: ar ? 'إدارة الطلاب' : 'Manage students',
                              icon: UsersRound,
                              onClick: () => go('students', item.id),
                            },
                            {
                              label: ar
                                ? '\u0625\u062f\u0627\u0631\u0629 \u0627\u0644\u0645\u062c\u0645\u0648\u0639\u0627\u062a'
                                : 'Manage groups',
                              icon: UserRoundCog,
                              onClick: () => go('groups', item.id),
                            },
                            ...(item.pointsEnabled === false
                              ? []
                              : [
                                  {
                                    label: ar ? 'النقاط' : 'Points',
                                    icon: ListOrdered,
                                    onClick: () => go('points', item.id),
                                  },
                                ]),
                            {
                              label: ar ? 'السجل' : 'History',
                              icon: History,
                              onClick: () => go('history', item.id),
                            },
                            {
                              label: ar ? 'تعديل' : 'Edit',
                              icon: Pencil,
                              onClick: () => go('edit', item.id),
                            },
                            {
                              label: item.open
                                ? ar
                                  ? 'إغلاق الدورة'
                                  : 'Close course'
                                : ar
                                  ? 'إعادة فتح الدورة'
                                  : 'Reopen course',
                              icon: item.open ? Lock : LockOpen,
                              disabled: busy || readOnly,
                              onClick: () =>
                                void submit('/api/admin/courses/status', {
                                  id: item.id,
                                  open: !item.open,
                                }),
                            },
                          ]}
                        />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {courses.length > 0 && (
            <div className="grid max-w-2xl gap-3 sm:grid-cols-2">
              <div className="grid min-w-0 gap-1.5">
                <label htmlFor="my-default-course">{ar ? 'دورتي الافتراضية' : 'My default'}</label>
                <select
                  id="my-default-course"
                  className="w-full min-w-0"
                  value={personalDefault}
                  onChange={(event) => chooseDefault(event.target.value)}
                >
                  <option value="">
                    {ar ? 'استخدام الدورة الافتراضية للجميع' : 'Use global default'}
                  </option>
                  {courses
                    .filter((item) => item.open || item.id === personalDefault)
                    .map((item) => (
                      <option key={item.id} value={item.id} dir="auto">
                        {item.name}
                      </option>
                    ))}
                </select>
              </div>
              <div className="grid min-w-0 gap-1.5">
                <label htmlFor="global-default-course">
                  {ar ? 'الدورة الافتراضية للجميع' : 'Global default'}
                </label>
                <select
                  id="global-default-course"
                  className="w-full min-w-0"
                  value={globalDefault}
                  disabled={busy || readOnly || offline}
                  onChange={(event) =>
                    void submit(courseDefaultPath, { courseId: event.target.value || null })
                  }
                >
                  <option value="">{ar ? 'بلا دورة افتراضية للجميع' : 'No global default'}</option>
                  {courses
                    .filter((item) => item.open || item.id === globalDefault)
                    .map((item) => (
                      <option key={item.id} value={item.id} dir="auto" disabled={!item.open}>
                        {item.name}
                      </option>
                    ))}
                </select>
              </div>
            </div>
          )}
        </>
      )}
      {(query.courseView === 'create' || (query.courseView === 'edit' && course)) && (
        <>
          <WorkspacePageHeader
            parent={<WorkspaceBackButton {...back} />}
            title={
              query.courseView === 'create'
                ? ar
                  ? '\u0625\u0646\u0634\u0627\u0621 \u062f\u0648\u0631\u0629'
                  : 'Create course'
                : ar
                  ? '\u062a\u0639\u062f\u064a\u0644 \u0627\u0644\u062f\u0648\u0631\u0629'
                  : 'Edit course'
            }
          />
          <CourseForm
            key={query.courseView === 'create' ? 'create' : course?.id}
            course={query.courseView === 'edit' ? course : undefined}
            ar={ar}
            busy={busy || readOnly}
            submit={async (values, revision) => {
              const source = window.location.search
              if (
                !(await submit('/api/admin/courses', values, undefined, undefined, {
                  edit: catalogEdit(values, [{ id: values.id, revision }]),
                })) ||
                window.location.search !== source
              )
                return
              if (query.settingsSection === 'hub')
                notify({ kind: 'success', message: ar ? 'تم الحفظ' : 'Saved' })
              back.onClick()
            }}
          />
        </>
      )}
      {waPage && (
        <div className="wa-page">
          <WorkspacePageHeader
            title={(ar ? 'واتساب · ' : 'WhatsApp · ') + waPage.label}
            parent={<WorkspaceBackButton {...back} />}
          />
          {offline || !canWrite ? (
            <p role="status">
              {ar
                ? 'يلزم اتصال بالإنترنت وصلاحية الإدارة.'
                : 'An online administrator is required.'}
            </p>
          ) : (
            <>
              <label className="wa-course">
                {ar ? 'الدورة' : 'Course'}
                <select
                  value={course?.id ?? ''}
                  onChange={(event) => setQuery({ course: event.target.value })}
                >
                  <option value="" disabled>
                    {ar ? 'اختر الدورة' : 'Choose a course'}
                  </option>
                  {courses.map((item) => (
                    <option key={item.id} value={item.id}>
                      {item.name}
                    </option>
                  ))}
                </select>
              </label>
              {course && board && (
                <Community
                  canSwitchCourse={courses.length > 1}
                  page={waPage.destination}
                  key={course.id}
                  ar={ar}
                  courseId={course.id}
                  userId={userId}
                  entries={courseEntries}
                  students={board.students}
                  refreshContacts={canWrite && !offline ? refreshBoard : undefined}
                  catalog={courseGroupsById}
                />
              )}
              {catalogError && <p role="alert">{catalogError}</p>}
            </>
          )}
        </div>
      )}
      {query.courseView && query.courseView !== 'create' && !waPage && !course && (
        <WorkspacePageHeader
          title={
            ar
              ? '\u0627\u0644\u062f\u0648\u0631\u0629 \u063a\u064a\u0631 \u0645\u062a\u0627\u062d\u0629'
              : 'Course unavailable'
          }
          parent={<WorkspaceBackButton {...back} />}
        />
      )}
      {!dawnHeader && courseHeader}
      {course && query.courseView === 'memorization' && (
        <>
          <CourseMemorization
            key={course.id}
            courseId={course.id}
            userId={userId}
            onStudent={(student) =>
              openChildView({ view: 'memorization', student, courseView: 'memorization' })
            }
          />
        </>
      )}
      {course && query.courseView === 'groups' && (
        <>
          {groupsList && (
            <a
              className="course-name-link inline-flex min-h-11 items-center"
              href={queryHref({ courseView: 'group-assignments' })}
              onClick={(event) => {
                if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return
                event.preventDefault()
                openChildView({ courseView: 'group-assignments' })
              }}
            >
              {ar ? 'تعيينات معلمي الدورة' : 'Course teacher assignments'}
            </a>
          )}
          {board && (
            <RosterGroups
              offline={offline}
              readOnly={readOnly}
              key={course.id}
              userId={userId}
              course={course}
              groupId={query.rosterGroup}
              mode={query.rosterGroupView}
              onNavigate={navigateGroups}
              onChanged={() => {
                void refreshBoard()
                void refreshAfterWrite()
              }}
              onEnrollmentChanged={refreshAfterWrite}
              teachers={board.teacherDirectory.map(
                ({ teacherId: id, name, approvedAccess, rosterOnly }) => ({
                  id,
                  name,
                  eligible: rosterOnly || approvedAccess,
                }),
              )}
              students={board.students}
              enrollments={courseEntries}
            />
          )}
        </>
      )}
      {course && query.courseView === 'group-assignments' && (
        <>
          {board && (
            <CourseGroups
              key={course.id}
              ar={ar}
              board={board}
              enrollments={courseEntries}
              disabled={busy || readOnly}
              move={(id, teacherId) =>
                void submit(
                  '/api/admin/enrollments/assignment',
                  { kind: 'group', courseId: course.id, ids: [id], teacherId },
                  undefined,
                  `group:${course.id}:${id}`,
                )
              }
            />
          )}
        </>
      )}
      {course && (query.courseView === 'students' || query.courseView === 'points') && (
        <>
          {query.courseView === 'points' ? (
            <CoursePoints
              key={`${userId}:${course.id}`}
              courseId={course.id}
              userId={userId}
              offline={offline}
              onStudent={(student) =>
                openChildView({ view: 'student', student, courseView: 'points' })
              }
            />
          ) : (
            <>
              {board && exportData?.courseId === course.id && (
                <CourseExportDialog
                  course={course}
                  entries={courseEntries}
                  students={board.students}
                  attendance={exportData.attendance ?? []}
                  attendanceReady={!!exportData.attendance}
                  unavailable={exportData.unavailable}
                  loadAttendance={() => void loadExportAttendance(course.id)}
                  ar={ar}
                  onClose={() => {
                    setExportData(null)
                    exportButton.current?.focus()
                  }}
                />
              )}
              <div className="course-student-tools flex flex-wrap items-end gap-3">
                <div className="membership-search flex min-w-0 flex-[1_1_10rem] items-end gap-2">
                  <label className="relative min-w-0 flex-1">
                    <span className="sr-only">{ar ? 'البحث عن طالب' : 'Find a student'}</span>
                    <Search
                      className="absolute start-3 top-3.5 pointer-events-none"
                      size={18}
                      aria-hidden
                    />
                    <input
                      className="ps-10"
                      placeholder={ar ? 'ابحث بالاسم' : 'Search by name'}
                      type="search"
                      value={query.q}
                      onChange={(event) => setQuery({ q: event.target.value })}
                      dir="auto"
                    />
                  </label>
                  <button
                    type="button"
                    className="primary icon-button shrink-0 px-0"
                    aria-label={addStudentLabel}
                    title={addStudentLabel}
                    onClick={() => openChildView({ view: 'add-student', courseView: 'students' })}
                  >
                    <Plus size={22} aria-hidden="true" />
                  </button>
                </div>
                {board && canWrite && !offline && (
                  <button
                    className="icon-button"
                    aria-label={ar ? 'واتساب' : 'WhatsApp'}
                    title={ar ? 'واتساب' : 'WhatsApp'}
                    type="button"
                    onClick={() => go('whatsapp-diff')}
                  >
                    <MessageCircle size={20} aria-hidden="true" />
                  </button>
                )}
                <label>
                  <span className="sr-only">{ar ? 'طريقة العرض' : 'View'}</span>
                  <select
                    aria-label={ar ? 'عرض الطلاب' : 'Student view'}
                    value={query.studentMode}
                    onChange={(event) => setQuery({ studentMode: event.target.value })}
                  >
                    <option value="all">{ar ? 'القائمة' : 'Roster'}</option>
                    <option value="groups">{ar ? 'المجموعات' : 'Groups'}</option>
                    <option value="books">{ar ? 'المستلزمات' : 'Materials'}</option>
                  </select>
                </label>
                {query.studentMode === 'all' && (
                  <span className="membership-heading" aria-hidden="true">
                    {ar ? 'مسجل' : 'Enrolled'}
                  </span>
                )}
              </div>
              {catalogCourseId && !courseGroups && !catalogError && (
                <p role="status">{ar ? 'جارٍ تحميل مجموعات الدورة…' : 'Loading course groups…'}</p>
              )}
              {catalogCourseId && catalogError && (
                <div className="flex flex-wrap items-center gap-3">
                  <p role="alert">
                    {ar ? 'تعذر تحميل مجموعات الدورة.' : 'Could not load course groups.'}
                  </p>
                  <button type="button" className="secondary" onClick={() => void refreshGroups()}>
                    {ar ? 'إعادة تحميل المجموعات' : 'Reload groups'}
                  </button>
                </div>
              )}
              {retryGroupSave && (
                <div className="flex flex-wrap items-center gap-3">
                  <p role="alert">
                    {ar
                      ? 'تعذر تأكيد حفظ مجموعة الدورة.'
                      : 'Could not confirm the course group change.'}
                  </p>
                  <button
                    type="button"
                    className="secondary"
                    disabled={busy || readOnly}
                    onClick={retryGroupSave}
                  >
                    {ar ? 'إعادة المحاولة' : 'Retry'}
                  </button>
                  <button
                    type="button"
                    className="secondary"
                    disabled={busy}
                    onClick={() =>
                      setFailedSaves((current) => {
                        const next = { ...current }
                        delete next[retryGroupKey]
                        return next
                      })
                    }
                  >
                    {ar ? 'تجاهل رسالة الخطأ' : 'Dismiss error'}
                  </button>
                </div>
              )}
              {query.studentMode === 'groups' && (
                <div className="flex flex-wrap items-end gap-3">
                  <div className="flex flex-wrap items-center gap-3">
                    <button
                      className="secondary"
                      disabled={busy || !!retryGroupSave || !visibleIds.length}
                      onClick={() =>
                        setSelected((current) => ({
                          ...current,
                          [course.id]: [...new Set([...selectedIds, ...visibleIds])],
                        }))
                      }
                    >
                      {membershipTable.rows.length > studentBatch
                        ? ar
                          ? `تحديد كل المطابقين (${visibleIds.length})`
                          : `Select all matches (${visibleIds.length})`
                        : ar
                          ? 'تحديد الظاهرين'
                          : 'Select visible'}
                    </button>
                    <span role="status">
                      {ar ? `المحدد: ${selectedIds.length}` : `Selected: ${selectedIds.length}`}
                    </span>
                  </div>
                  {selectedIds.length > 0 && (
                    <>
                      <button
                        className="secondary"
                        disabled={busy || !!retryGroupSave}
                        onClick={() => setSelected((current) => ({ ...current, [course.id]: [] }))}
                      >
                        {ar ? 'مسح التحديد' : 'Clear selection'}
                      </button>
                      <label className="min-w-0 max-w-full">
                        {ar
                          ? 'مجموعة الدورة للطلاب المحددين'
                          : 'Course group for selected students'}
                        <select
                          className="course-student-group-select"
                          value={bulkGroupAvailable ? bulkGroup : ''}
                          disabled={busy || !courseGroups || !!retryGroupSave}
                          onChange={(event) =>
                            setBulkChoice({ courseId: course.id, value: event.target.value })
                          }
                        >
                          <option value="">
                            {ar ? 'اختر مجموعة الدورة' : 'Choose course group'}
                          </option>
                          <option value={unassignedGroup}>{noGroup}</option>
                          {courseGroups?.map((group) => (
                            <option key={group.id} value={group.id} dir="auto">
                              {group.name}
                            </option>
                          ))}
                        </select>
                      </label>
                      <button
                        className="primary"
                        disabled={
                          busy ||
                          !courseGroups ||
                          !bulkGroupAvailable ||
                          !!failedSaves[singleGroupSaveKey]
                        }
                        onClick={() => {
                          const retryBulk = failedSaves[bulkGroupSaveKey]
                          if (retryBulk) {
                            retryBulk()
                            return
                          }
                          const ids = selectedIds
                          void assignCourseGroup(
                            course.id,
                            ids,
                            bulkGroup === unassignedGroup ? null : bulkGroup,
                            'bulk',
                            () => {
                              setSelected((current) => ({
                                ...current,
                                [course.id]: (current[course.id] ?? []).filter(
                                  (id) => !ids.includes(id),
                                ),
                              }))
                              setBulkChoice((current) => (current === bulkChoice ? null : current))
                            },
                          )
                        }}
                      >
                        {ar ? 'تطبيق على المحددين' : 'Apply to selected'}
                      </button>
                    </>
                  )}
                </div>
              )}
              <div
                className="role-table-scroll"
                role="region"
                aria-label={ar ? 'طلاب الدورة' : 'Course students'}
                tabIndex={0}
              >
                <table
                  aria-rowcount={membershipTable.rows.length + 1}
                  className={`mobile-record-table role-table course-students-table course-students-${query.studentMode}`}
                >
                  <TableHeader model={membershipTable} />
                  <MembershipRows key={course.id} rows={membershipTable.rows}>
                    {(student) => {
                      const entry = courseEntriesByStudent.get(student.studentId)
                      const draftKey = `${course.id}:${student.studentId}`
                      const groupDraft = groupDrafts[draftKey]
                      const groupId = (groupDraft ? groupDraft.groupId : entry?.groupId) ?? ''
                      const groupEligible = canAssignGroup(student.studentId)
                      const saveMembership = (active: boolean) => {
                        const id = entry?.id ?? draftIds[draftKey] ?? crypto.randomUUID()
                        if (!entry)
                          setDraftIds((current) => ({
                            ...current,
                            [draftKey]: id,
                          }))
                        void submit(
                          entry && !entry.provisional
                            ? '/api/admin/enrollments/assignment'
                            : '/api/admin/enrollments/membership',
                          entry && !entry.provisional
                            ? { kind: 'edit', courseId: course.id, id, active }
                            : {
                                id,
                                courseId: course.id,
                                studentId: student.studentId,
                                active,
                              },
                          active
                            ? undefined
                            : () =>
                                setSelected((current) => ({
                                  ...current,
                                  [course.id]: (current[course.id] ?? []).filter(
                                    (id) => id !== student.studentId,
                                  ),
                                })),
                          `membership:${draftKey}`,
                          { check: { key: draftKey, checked: active } },
                        )
                      }
                      const expanded = expandedStudent === draftKey
                      const detailsLabel =
                        (ar ? 'المجموعة والمستلزمات' : 'Group and materials') +
                        ' · ' +
                        studentDisplayName(student)
                      const studentLink = (
                        <a
                          className="course-name-link"
                          aria-label={
                            student.nameQualifier ? studentDisplayName(student) : undefined
                          }
                          href={`?${new URLSearchParams({ page: 'app', view: 'student', student: student.studentId, course: course.id, courseView: 'students' })}`}
                          onClick={(event) => {
                            event.preventDefault()
                            membershipLearning.select(student.studentId)
                            openChildView({ view: 'student', student: student.studentId })
                          }}
                        >
                          <bdi>{studentNameColumns(student).first}</bdi>
                          {query.studentMode === 'all' && (
                            <span className="membership-compact">
                              {' '}
                              <bdi>{studentNameColumns(student).last}</bdi>
                            </span>
                          )}
                        </a>
                      )
                      return (
                        <tr key={student.studentId} data-expanded={expanded}>
                          <td data-label={ar ? 'الاسم الأول' : 'First name'}>
                            {query.studentMode === 'groups' && groupEligible ? (
                              <div className="course-student-check course-student-name">
                                <input
                                  type="checkbox"
                                  aria-label={`${ar ? 'تحديد' : 'Select'}: ${studentDisplayName(student)}`}
                                  checked={selectedIds.includes(student.studentId)}
                                  disabled={!!retryGroupSave}
                                  onChange={(event) => {
                                    const checked = event.target.checked
                                    if (checked) membershipLearning.select(student.studentId)
                                    setSelected((current) => {
                                      const ids = current[course.id] ?? []
                                      return {
                                        ...current,
                                        [course.id]: checked
                                          ? [...new Set([...ids, student.studentId])]
                                          : ids.filter((id) => id !== student.studentId),
                                      }
                                    })
                                  }}
                                />
                                {studentLink}
                              </div>
                            ) : (
                              studentLink
                            )}
                          </td>
                          <td dir="auto" data-label={ar ? 'اسم العائلة' : 'Last name'}>
                            {studentNameColumns(student).last || '—'}
                          </td>
                          {query.studentMode !== 'books' && (
                            <td data-label={ar ? 'مجموعة سجل الطلاب' : 'Roster group'}>
                              <bdi className={student.groupName ? 'table-pill' : undefined}>
                                {student.groupName || '—'}
                              </bdi>
                              {query.studentMode === 'all' && entry?.active && (
                                <span className="membership-compact">
                                  {' '}
                                  ·{' '}
                                  <bdi>
                                    {groupId
                                      ? (courseGroupsById.get(groupId) ?? entry.groupName ?? '—')
                                      : noGroup}
                                  </bdi>
                                </span>
                              )}
                            </td>
                          )}
                          {query.studentMode !== 'books' && (
                            <td
                              className="course-student-group"
                              data-label={ar ? 'مجموعة الدورة' : 'Course group'}
                            >
                              {query.studentMode === 'all' && (
                                <span className="membership-compact">
                                  {ar ? 'مجموعة الدورة' : 'Course group'}
                                </span>
                              )}
                              {groupEligible && courseGroups ? (
                                <select
                                  className="course-student-group-select"
                                  dir="auto"
                                  aria-label={`${ar ? 'مجموعة الدورة' : 'Course group'}: ${studentDisplayName(student)}`}
                                  value={groupId}
                                  disabled={
                                    groupWritesPending > 0 ||
                                    !!retryGroupSave ||
                                    pendingChecks[draftKey] !== undefined
                                  }
                                  onChange={(event) =>
                                    void assignCourseGroup(
                                      course.id,
                                      [student.studentId],
                                      event.target.value || null,
                                      'single',
                                    )
                                  }
                                >
                                  <option value="">{noGroup}</option>
                                  {groupId && !courseGroupsById.has(groupId) && (
                                    <option value={groupId} disabled>
                                      {ar ? 'مجموعة غير متاحة' : 'Unavailable group'}
                                    </option>
                                  )}
                                  {courseGroups.map((group) => (
                                    <option key={group.id} value={group.id} dir="auto">
                                      {group.name}
                                    </option>
                                  ))}
                                </select>
                              ) : (
                                <bdi>
                                  {courseGroupsById.get(groupId) ??
                                    entry?.groupName ??
                                    (!entry?.active
                                      ? ar
                                        ? 'سجّل الطالب أولاً'
                                        : 'Enroll first'
                                      : '—')}
                                </bdi>
                              )}
                            </td>
                          )}
                          <td data-label={ar ? 'مسجل' : 'Enrolled'}>
                            <input
                              type="checkbox"
                              role="switch"
                              aria-label={`${ar ? 'مسجل' : 'Enrolled'}: ${studentDisplayName(student)}`}
                              aria-checked={pendingChecks[draftKey] ?? entry?.active ?? false}
                              checked={pendingChecks[draftKey] ?? entry?.active ?? false}
                              disabled={busy || readOnly}
                              onChange={(event) => {
                                membershipLearning.select(student.studentId)
                                saveMembership(event.target.checked)
                              }}
                            />
                            {query.studentMode === 'all' && (
                              <button
                                type="button"
                                className="membership-expand icon-button"
                                aria-expanded={expanded}
                                aria-label={detailsLabel}
                                title={detailsLabel}
                                onClick={() => setExpandedStudent(expanded ? null : draftKey)}
                              >
                                <ChevronDown size={18} aria-hidden />
                              </button>
                            )}
                            {entry?.provisional && (
                              <span className="muted block text-sm">
                                {ar
                                  ? 'متاح تلقائيًا وبانتظار حفظ أول سجل'
                                  : 'Available automatically; not yet enrolled'}
                              </span>
                            )}
                          </td>
                          {query.studentMode !== 'groups' &&
                            materials.map(({ item, label, date }) => {
                              return (
                                <td key={item} data-label={label}>
                                  <label className="inline-flex size-11 items-center justify-center align-middle">
                                    <input
                                      type="checkbox"
                                      aria-label={`${label}: ${studentDisplayName(student)}`}
                                      checked={
                                        pendingChecks[`${item}:${draftKey}`] ?? !!entry?.[date]
                                      }
                                      disabled={busy || readOnly || !entry}
                                      onChange={(event) =>
                                        entry &&
                                        void submit(
                                          '/api/admin/enrollments/materials',
                                          {
                                            id: entry.id,
                                            ...(entry.provisional
                                              ? { studentId: student.studentId }
                                              : {}),
                                            item,
                                            received: event.target.checked,
                                          },
                                          undefined,
                                          `${item}:${draftKey}`,
                                          {
                                            check: {
                                              key: `${item}:${draftKey}`,
                                              checked: event.target.checked,
                                            },
                                          },
                                        )
                                      }
                                    />
                                    {query.studentMode === 'all' && (
                                      <span className="membership-compact">{label}</span>
                                    )}
                                  </label>
                                </td>
                              )
                            })}
                        </tr>
                      )
                    }}
                  </MembershipRows>
                </table>
              </div>
            </>
          )}
        </>
      )}
    </section>
  )
  return dawnHeader ? (
    <>
      {dawnHeader}
      {panel}
    </>
  ) : (
    panel
  )
}
