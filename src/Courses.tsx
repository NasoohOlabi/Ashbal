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
  Download,
  GripVertical,
  History,
  ListOrdered,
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
import { getNotebookView, request } from './neon'
import { useLanguage } from './useLanguage'
import {
  courseListBack,
  openChildView,
  queryHref,
  returnToParent,
  setQuery,
  useQueryState,
  type RosterGroupView,
} from './queryState'
import { CourseMemorization } from './Memorization'
import { CoursePoints } from './CoursePoints'
import { studentDisplayName, withNameQualifier } from './studentSearch'
import { createStudentSearch } from './rankedStudentSearch'
import { useStudentSearchLearning } from './useStudentSearchLearning'
import { RosterGroups } from './RosterGroups'

type Board = ReturnType<typeof neonAdminBoardSchema.parse>
const courseDefaultPath = '/api/admin/courses/default'

type Draft = { id?: string; teacherId?: string }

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
  assignmentTeachers,
  enrollments,
  disabled,
  move,
}: {
  ar: boolean
  board: Board
  assignmentTeachers: Board['teachers']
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
  const groups = new Map<Enrollment['teacherId'], CourseGroup>()
  for (const teacher of board.teachers)
    groups.set(teacher.teacherId, { name: teacher.name, members: [] })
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
  const destinations = [
    ...assignmentTeachers.map(({ teacherId, name }) => ({ teacherId, name })),
    { teacherId: null, name: unassigned },
  ]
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
  submit: (id: string, name: string, requiresEnrollment: boolean) => Promise<void>
}) {
  const [id] = useState(() => course?.id ?? crypto.randomUUID())
  return (
    <form
      className="flex flex-wrap items-end gap-3"
      onSubmit={(event) => {
        event.preventDefault()
        const form = new FormData(event.currentTarget)
        const name = form.get('name')
        if (typeof name === 'string')
          void submit(id, name, form.get('enrollmentMode') !== 'automatic')
      }}
    >
      <label>
        {ar ? 'اسم الدورة' : 'Course name'}
        <input
          name="name"
          autoComplete="off"
          data-protonpass-ignore="true"
          required
          maxLength={200}
          defaultValue={course?.name ?? ''}
        />
      </label>
      <label>
        {ar ? 'طريقة التسجيل' : 'Enrollment mode'}
        <select
          name="enrollmentMode"
          defaultValue={course?.requiresEnrollment === false ? 'automatic' : 'manual'}
        >
          <option value="manual">{ar ? 'تسجيل يدوي' : 'Manual enrollment'}</option>
          <option value="automatic">
            {ar ? 'تلقائي عند أول سجل' : 'Automatic on first record'}
          </option>
        </select>
        <span className="muted block text-sm">
          {ar
            ? 'في الوضع التلقائي، يُسجّل الطالب عند حفظ أول سجل له في الدورة.'
            : 'Automatically enroll a student when their first course record is saved.'}
        </span>
      </label>
      <button className="primary" disabled={busy}>
        {ar ? 'حفظ الدورة' : 'Save course'}
      </button>
    </form>
  )
}

type CourseSection = 'students' | 'groups' | 'points' | 'history' | 'memorization'
type CoursePageSection = CourseSection | 'group-assignments'
export const dawnCourseName = 'رجال الفجر'

function CourseSections({
  courseId,
  ar,
  current,
}: {
  courseId: string
  ar: boolean
  current: CoursePageSection
}) {
  const sections = [
    {
      id: 'students',
      label: ar ? 'الطلاب' : 'Students',
      accessible: ar ? 'إدارة طلاب الدورة' : 'Manage course students',
    },
    {
      id: 'groups',
      label: ar ? '\u0627\u0644\u0645\u062c\u0645\u0648\u0639\u0627\u062a' : 'Groups',
      accessible: ar
        ? '\u0625\u062f\u0627\u0631\u0629 \u0627\u0644\u0645\u062c\u0645\u0648\u0639\u0627\u062a'
        : 'Manage groups',
    },
    {
      id: 'points',
      label: ar ? 'النقاط' : 'Points',
      accessible: ar ? 'نقاط الدورة' : 'Course points',
    },
    {
      id: 'history',
      label: ar ? 'السجل' : 'History',
      accessible: ar ? 'سجل الدورة' : 'Course history',
    },
    {
      id: 'memorization',
      label: ar ? 'الحفظ' : 'Memorization',
      accessible: ar ? 'حفظ الدورة' : 'Course memorization',
    },
  ] as const
  return (
    <WorkspaceSectionLinks
      ar={ar}
      label={ar ? 'أقسام الدورة' : 'Course sections'}
      className="course-sections"
      current={current === 'group-assignments' ? 'groups' : current}
      sections={sections.map(({ id, label, accessible }) => ({
        id,
        accessible,
        label:
          id === 'memorization' && !ar ? (
            <>
              <span className="course-sections-full-label">{label}</span>
              <span className="course-sections-short-label">Pages</span>
            </>
          ) : (
            label
          ),
        href: `?${new URLSearchParams({ page: 'app', view: 'courses', course: courseId, courseView: id })}`,
        navigate: () => {
          if (current !== id)
            setQuery(
              {
                view: 'courses',
                course: courseId,
                courseView: id,
                tab: '',
                q: '',
                group: '',
                student: '',
                rosterGroup: '',
                rosterGroupView: '',
              },
              true,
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
  course: Pick<Course, 'id' | 'name'>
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
      <CourseSections courseId={course.id} ar={ar} current={current} />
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

export function Courses({
  userId,
  courses,
  enrollments,
  refreshAfterWrite,
  personalDefault,
  chooseDefault,
  cached,
}: {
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
  const assignmentTeachers = useMemo(() => {
    if (!board) return []
    const teacherIds = new Set(
      board.accounts.filter(({ role }) => role === 'teacher').map(({ teacherId }) => teacherId),
    )
    return board.teachers.filter(({ teacherId }) => teacherIds.has(teacherId))
  }, [board])
  const offline = Boolean(cached)
  const offlineRef = useRef(offline)
  useEffect(() => {
    offlineRef.current = offline
  }, [offline])
  const [drafts, setDrafts] = useState<Record<string, Draft>>({})
  const [error, setError] = useState('')
  const [saved, setSaved] = useState(false)
  const [busy, setBusy] = useState(false)
  const [exporting, setExporting] = useState(false)
  const exportButton = useRef<HTMLButtonElement>(null)
  const [exportData, setExportData] = useState<{
    courseId: string
    attendance: { value: Attendance }[]
  } | null>(null)
  const [selected, setSelected] = useState<Record<string, string[]>>({})
  const [selectedBulkTeacher, setBulkTeacher] = useState('unchanged')
  const bulkTeacher =
    selectedBulkTeacher === 'none' ||
    assignmentTeachers.some(({ teacherId }) => teacherId === selectedBulkTeacher)
      ? selectedBulkTeacher
      : 'unchanged'
  const [failedSaves, setFailedSaves] = useState<Record<string, () => void>>({})
  const [pendingMembership, setPendingMembership] = useState<Record<string, boolean>>({})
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
      membership?: { key: string; active: boolean }
      edit?: ReturnType<typeof catalogEdit>
    },
  ) {
    const { refreshOnly = false, membership } = options ?? {}
    if (offline) return Promise.resolve(false)
    let edit =
      options?.edit ??
      catalogEdit(body, path.startsWith('/api/admin/courses') ? courses : enrollments)
    if (membership)
      setPendingMembership((current) => ({ ...current, [membership.key]: membership.active }))
    pendingSaves.current += 1
    setBusy(true)
    const write = writeQueue.current.then(async () => {
      if (offlineRef.current)
        throw new Error(
          ar
            ? `اتصل ب${courseNameAr} لحفظ تغييرات الدورة.`
            : `Connect to the ${courseNameEn} to save course changes.`,
        )
      if (!refreshOnly) {
        if (!options?.edit) edit = revisions.current.advance(edit)
        const result = await request(path, userId, body, true, edit)
        if (
          path === '/api/admin/enrollments/assignment' ||
          path === '/api/admin/enrollments/materials'
        )
          revisions.current.acknowledge(edit, result)
        if (path === courseDefaultPath) courseDefaultSchema.parse(result)
      }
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
        if (path === '/api/admin/courses/status') {
          await refreshBoard()
        }
        if (!(await refreshAfterWrite())) {
          if (path === courseDefaultPath) throw new Error('Could not refresh the global default.')
          if (saveKey) throw new Error('Could not refresh student changes')
        }
        onSuccess?.()
        setSaved(true)
        return true
      } catch (cause) {
        if (saveKey)
          setFailedSaves((current) => ({
            ...current,
            [saveKey]: () =>
              void submit(path, body, onSuccess, saveKey, {
                refreshOnly: writeSucceeded,
                membership,
                edit,
              }),
          }))
        else if (path === courseDefaultPath)
          setError(errorMessage(cause instanceof Error ? cause.message : 'Save failed'))
        else setError(cause instanceof Error ? cause.message : 'Save failed')
        return false
      } finally {
        if (membership)
          setPendingMembership((current) => {
            const next = { ...current }
            delete next[membership.key]
            return next
          })
        pendingSaves.current -= 1
        if (!pendingSaves.current) setBusy(false)
      }
    })
    readbackQueue.current = operation.then(() => undefined)
    return operation
  }
  const go = (courseView: string, courseId = query.course) =>
    setQuery({ courseView, course: courseId, q: '', group: '', student: '' }, true)
  function navigateGroups(mode: RosterGroupView, id = query.rosterGroup) {
    const values = {
      rosterGroupView: mode === 'list' ? '' : mode,
      rosterGroup: mode === 'list' || mode === 'new' ? '' : id,
    }
    if (mode === 'list' && query.rosterGroupView === 'remove') setQuery(values)
    else if (mode === 'list') returnToParent(values)
    else if (mode === 'group' && ['teacher', 'transfer', 'remove'].includes(query.rosterGroupView))
      returnToParent(values)
    else if (mode === 'group' && query.rosterGroupView === 'new') setQuery(values)
    else openChildView(values)
  }
  const back = courseListBack(ar, { clearStudentFilters: true })
  const courseEntries = enrollments.filter((item) => item.courseId === query.course)
  const exportLabel = ar ? 'تصدير Excel' : 'Export Excel'
  async function openExport(courseId: string) {
    setExporting(true)
    setError('')
    try {
      const snapshot = await getNotebookView(userId, { kind: 'summary', course: courseId })
      const attendance =
        snapshot.focus?.kind === 'summary'
          ? snapshot.focus.summary.attendance
          : projectEvents(snapshot.events).attendance
      setExportData({
        courseId,
        attendance: effectiveAttendance(
          attendance,
          snapshot.enrollments.filter((entry) => entry.courseId === courseId),
          snapshot.students,
        ),
      })
    } catch {
      setError(ar ? 'تعذر تحميل بيانات التصدير.' : 'Could not load export data.')
    } finally {
      setExporting(false)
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
    { id: 'first', label: ar ? 'الاسم الأول' : 'First name', value: (s) => s.firstName },
    {
      id: 'last',
      label: ar ? 'اسم العائلة' : 'Last name',
      value: (s) => withNameQualifier(s.lastName, s.nameQualifier),
    },
    {
      id: 'groupName',
      label: ar ? 'اسم المجموعة' : 'Group name',
      value: (s) => s.groupName ?? '',
    },
    {
      id: 'teacher',
      label: ar ? 'المعلم' : 'Teacher',
      value: (s) => {
        const teacherId =
          drafts[`${course?.id}:${s.studentId}`]?.teacherId ??
          courseEntries.find((entry) => entry.studentId === s.studentId)?.teacherId
        return board?.teachers.find((teacher) => teacher.teacherId === teacherId)?.name ?? ''
      },
    },
    {
      id: 'enrolled',
      choices: ar ? ['نعم', 'لا'] : ['Yes', 'No'],
      label: ar ? 'مسجل' : 'Enrolled',
      value: (s) =>
        courseEntries.find((entry) => entry.studentId === s.studentId)?.active
          ? ar
            ? 'نعم'
            : 'Yes'
          : ar
            ? 'لا'
            : 'No',
    },
    ...materials.map(({ item, label, date }) => ({
      id: item,
      label,
      choices: ar ? ['نعم', 'لا'] : ['Yes', 'No'],
      value: (s: (typeof matching)[number]) => {
        const received = courseEntries.find((entry) => entry.studentId === s.studentId)?.[date]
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
  const selectedIds = selected[course?.id ?? ''] ?? []
  const visibleIds = membershipTable.rows.flatMap((student) => {
    const entry = courseEntries.find(
      (item) => item.studentId === student.studentId && item.active && !item.provisional,
    )
    return entry ? [entry.id] : []
  })
  const retries = Object.values(failedSaves)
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
              <button
                ref={exportButton}
                type="button"
                className="secondary icon-button"
                aria-label={exportLabel}
                title={exportLabel}
                disabled={!board || offline || exporting}
                onClick={() => void openExport(course.id)}
              >
                <Download size={18} aria-hidden="true" />
              </button>
            </div>
          ) : groupsList ? (
            <button
              type="button"
              className="primary icon-button"
              onClick={() => navigateGroups('new')}
              disabled={!board || offline}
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
    <section className="panel space-y-5">
      <div className="course-save-status" role="status">
        {saved && (
          <span className="flex items-center gap-2 rounded-lg bg-[var(--dark-active,#004d57)] px-4 py-2.5 text-sm font-medium text-white shadow-lg">
            <Check aria-hidden="true" size={18} />
            {ar ? 'تم الحفظ' : 'Saved'}
          </span>
        )}
      </div>
      {!query.courseView && (
        <TableToolbar model={courses.length ? courseTable : undefined}>
          <h1 className="title">{ar ? 'الدورات' : 'Courses'}</h1>
        </TableToolbar>
      )}
      {cached?.offline && (
        <p role="status">
          {ar
            ? `اتصل ب${courseNameAr} لعرض نقاط الدورة وحفظ التغييرات.`
            : `Connect to the ${courseNameEn} to view course points and save changes.`}
        </p>
      )}
      {(error || boardError) && <p role="alert">{error || boardError}</p>}
      {retries.length > 0 && (
        <div className="flex flex-wrap items-center gap-3">
          <p role="alert">
            {ar ? 'تعذر تأكيد حفظ تغييرات الطلاب.' : 'Could not confirm the student changes.'}
          </p>
          <button
            className="secondary"
            disabled={busy || offline}
            onClick={() => retries.forEach((retry) => retry())}
          >
            {ar ? 'إعادة المحاولة' : 'Retry'}
          </button>
        </div>
      )}
      {!query.courseView && (
        <>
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
                  disabled={busy || offline}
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
                            {
                              label: ar ? 'النقاط' : 'Points',
                              icon: ListOrdered,
                              onClick: () => go('points', item.id),
                            },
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
                              disabled: busy || offline,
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
            busy={busy || offline}
            submit={async (id, name, requiresEnrollment) => {
              if (await submit('/api/admin/courses', { id, name, requiresEnrollment })) go('', '')
            }}
          />
        </>
      )}
      {query.courseView && query.courseView !== 'create' && !course && (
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
          {offline ? (
            <p role="status">
              {ar
                ? `اتصل ب${courseNameAr} لعرض حفظ الدورة.`
                : `Connect to the ${courseNameEn} to view course memorization.`}
            </p>
          ) : (
            <CourseMemorization
              key={course.id}
              courseId={course.id}
              userId={userId}
              onStudent={(student) =>
                openChildView({ view: 'memorization', student, courseView: 'memorization' })
              }
            />
          )}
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
          {offline ? (
            <p>
              {ar
                ? `اتصل ب${courseNameAr} لعرض مجموعات الدورة.`
                : `Connect to the ${courseNameEn} to view course groups.`}
            </p>
          ) : (
            board && (
              <RosterGroups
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
                teachers={board.teacherDirectory.map(
                  ({ teacherId: id, name, approvedAccess, rosterOnly }) => ({
                    id,
                    name,
                    eligible: rosterOnly || approvedAccess,
                  }),
                )}
                students={board.students}
              />
            )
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
              assignmentTeachers={assignmentTeachers}
              enrollments={courseEntries}
              disabled={busy || offline}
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
            <>
              {!offline && (
                <CoursePoints
                  key={course.id}
                  courseId={course.id}
                  userId={userId}
                  onStudent={(student) =>
                    openChildView({ view: 'student', student, courseView: 'points' })
                  }
                />
              )}
            </>
          ) : (
            <>
              {board && exportData?.courseId === course.id && (
                <CourseExportDialog
                  course={course}
                  entries={courseEntries}
                  students={board.students}
                  attendance={exportData.attendance}
                  ar={ar}
                  onClose={() => {
                    setExportData(null)
                    exportButton.current?.focus()
                  }}
                />
              )}
              <div className="course-student-tools flex flex-wrap items-end gap-3">
                <label>
                  {ar ? 'طريقة العرض' : 'View'}
                  <select
                    aria-label={ar ? 'عرض الطلاب' : 'Student view'}
                    value={query.studentMode}
                    onChange={(event) => setQuery({ studentMode: event.target.value })}
                  >
                    <option value="all">{ar ? 'كل الأعمدة' : 'All columns'}</option>
                    <option value="groups">{ar ? 'المجموعات' : 'Groups'}</option>
                    <option value="books">{ar ? 'المستلزمات' : 'Materials'}</option>
                  </select>
                </label>
                <div className="flex min-w-0 flex-[1_1_10rem] items-end gap-2">
                  <label className="min-w-0 flex-1">
                    {ar ? 'البحث عن طالب' : 'Find a student'}
                    <input
                      type="search"
                      value={query.q}
                      onChange={(event) => setQuery({ q: event.target.value })}
                      dir="auto"
                    />
                  </label>
                  <button
                    type="button"
                    className="icon-button shrink-0"
                    aria-label={addStudentLabel}
                    title={addStudentLabel}
                    onClick={() => openChildView({ view: 'add-student', courseView: 'students' })}
                  >
                    <Plus size={22} aria-hidden="true" />
                  </button>
                </div>
              </div>
              {query.studentMode === 'groups' && (
                <div className="flex flex-wrap items-end gap-3">
                  <div className="flex flex-wrap items-center gap-3">
                    <button
                      className="secondary"
                      disabled={busy || !visibleIds.length}
                      onClick={() =>
                        setSelected((current) => ({
                          ...current,
                          [course.id]: [...new Set([...selectedIds, ...visibleIds])],
                        }))
                      }
                    >
                      {ar ? 'تحديد الظاهرين' : 'Select visible'}
                    </button>
                    <span role="status">
                      {ar ? `المحدد: ${selectedIds.length}` : `Selected: ${selectedIds.length}`}
                    </span>
                  </div>
                  {selectedIds.length > 0 && (
                    <>
                      <button
                        className="secondary"
                        disabled={busy || !selectedIds.length}
                        onClick={() => setSelected((current) => ({ ...current, [course.id]: [] }))}
                      >
                        {ar ? 'مسح التحديد' : 'Clear selection'}
                      </button>
                      <label>
                        {ar ? 'المعلم للمحدد' : 'Teacher for selected'}
                        <select
                          value={bulkTeacher}
                          onChange={(event) => setBulkTeacher(event.target.value)}
                        >
                          <option value="unchanged">{ar ? 'بدون تغيير' : 'Keep unchanged'}</option>
                          <option value="none">{ar ? 'بلا معلم' : 'No teacher'}</option>
                          {assignmentTeachers.map((teacher) => (
                            <option key={teacher.teacherId} value={teacher.teacherId}>
                              {teacher.name}
                            </option>
                          ))}
                        </select>
                      </label>
                      <button
                        className="primary"
                        disabled={
                          busy || offline || !selectedIds.length || bulkTeacher === 'unchanged'
                        }
                        onClick={() => {
                          const ids = selectedIds
                          const snapshot = drafts
                          const draftKeys = courseEntries
                            .filter((entry) => ids.includes(entry.id))
                            .map((entry) => `${course.id}:${entry.studentId}`)
                          void submit(
                            '/api/admin/enrollments/assignment',
                            {
                              kind: 'group',
                              courseId: course.id,
                              ids,
                              ...(bulkTeacher !== 'unchanged'
                                ? { teacherId: bulkTeacher === 'none' ? null : bulkTeacher }
                                : {}),
                            },
                            () => {
                              setDrafts((current) =>
                                Object.fromEntries(
                                  Object.entries(current).map(([key, draft]) => {
                                    if (!draftKeys.includes(key)) return [key, draft]
                                    const next = { ...draft }
                                    if (
                                      bulkTeacher !== 'unchanged' &&
                                      next.teacherId === snapshot[key]?.teacherId
                                    )
                                      delete next.teacherId
                                    return [key, next]
                                  }),
                                ),
                              )
                              setSelected((current) => ({
                                ...current,
                                [course.id]: (current[course.id] ?? []).filter(
                                  (id) => !ids.includes(id),
                                ),
                              }))
                            },
                            `group:${course.id}`,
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
                  className={`mobile-record-table role-table course-students-table course-students-${query.studentMode}`}
                >
                  <TableHeader model={membershipTable} />
                  <tbody>
                    {membershipTable.rows.map((student) => {
                      const entry = courseEntries.find(
                        (item) => item.studentId === student.studentId,
                      )
                      const draftKey = `${course.id}:${student.studentId}`
                      const storedDraft = drafts[draftKey]
                      const draft = {
                        id: storedDraft?.id ?? entry?.id ?? '',
                        teacherId: storedDraft?.teacherId ?? entry?.teacherId ?? '',
                      }
                      const clearTeacherDraft = (value: string) => {
                        setDrafts((current) => {
                          const stored = current[draftKey]
                          if (!stored || stored.teacherId !== value) return current
                          const next = { ...stored }
                          delete next.teacherId
                          return { ...current, [draftKey]: next }
                        })
                      }
                      const saveMembership = (active: boolean) => {
                        if (!active && entry)
                          setSelected((current) => ({
                            ...current,
                            [course.id]: (current[course.id] ?? []).filter((id) => id !== entry.id),
                          }))
                        const id = draft.id || crypto.randomUUID()
                        if (!entry)
                          setDrafts((current) => ({
                            ...current,
                            [draftKey]: { ...current[draftKey], id },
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
                                teacherId: draft.teacherId || null,
                                active,
                              },
                          entry && !entry.provisional
                            ? undefined
                            : () => clearTeacherDraft(draft.teacherId),
                          `membership:${draftKey}`,
                          { membership: { key: draftKey, active } },
                        )
                      }
                      return (
                        <tr key={student.studentId}>
                          <td data-label={ar ? 'الاسم الأول' : 'First name'}>
                            {query.studentMode === 'groups' &&
                            entry?.active &&
                            !entry.provisional ? (
                              <div className="course-student-check course-student-name">
                                <input
                                  type="checkbox"
                                  aria-label={`${ar ? 'تحديد' : 'Select'}: ${studentDisplayName(student)}`}
                                  checked={selectedIds.includes(entry.id)}
                                  onChange={(event) => {
                                    const checked = event.target.checked
                                    if (checked) membershipLearning.select(student.studentId)
                                    setSelected((current) => {
                                      const ids = current[course.id] ?? []
                                      return {
                                        ...current,
                                        [course.id]: checked
                                          ? [...ids, entry.id]
                                          : ids.filter((id) => id !== entry.id),
                                      }
                                    })
                                  }}
                                />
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
                                  <bdi>{student.firstName}</bdi>
                                </a>
                              </div>
                            ) : (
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
                                <bdi>{student.firstName}</bdi>
                              </a>
                            )}
                          </td>
                          <td dir="auto" data-label={ar ? 'اسم العائلة' : 'Last name'}>
                            {withNameQualifier(student.lastName || '—', student.nameQualifier)}
                          </td>
                          {query.studentMode !== 'books' && (
                            <td data-label={ar ? 'اسم المجموعة' : 'Group name'}>
                              <bdi className={student.groupName ? 'table-pill' : undefined}>
                                {student.groupName || '—'}
                              </bdi>
                            </td>
                          )}
                          {query.studentMode !== 'books' && (
                            <td
                              className="course-student-teacher"
                              data-label={ar ? 'المعلم' : 'Teacher'}
                            >
                              <select
                                aria-label={`${ar ? 'المعلم' : 'Teacher'}: ${studentDisplayName(student)}`}
                                value={draft.teacherId}
                                disabled={offline || entry?.provisional || (busy && !entry)}
                                onChange={(event) => {
                                  const teacherId = event.target.value
                                  setDrafts((current) => ({
                                    ...current,
                                    [draftKey]: { ...current[draftKey], teacherId },
                                  }))
                                  if (entry && !entry.provisional)
                                    void submit(
                                      '/api/admin/enrollments/assignment',
                                      {
                                        kind: 'edit',
                                        courseId: course.id,
                                        id: entry.id,
                                        teacherId: teacherId || null,
                                      },
                                      () => clearTeacherDraft(teacherId),
                                      `teacher:${draftKey}`,
                                    )
                                }}
                              >
                                <option value="">{ar ? 'بلا معلم' : 'No teacher'}</option>
                                {draft.teacherId &&
                                  !assignmentTeachers.some(
                                    ({ teacherId }) => teacherId === draft.teacherId,
                                  ) && (
                                    <option value={draft.teacherId} hidden disabled>
                                      {ar ? 'معلم غير متاح' : 'Unavailable teacher'}
                                    </option>
                                  )}
                                {assignmentTeachers.map((teacher) => (
                                  <option key={teacher.teacherId} value={teacher.teacherId}>
                                    {teacher.name}
                                  </option>
                                ))}
                              </select>
                            </td>
                          )}
                          <td data-label={ar ? 'مسجل' : 'Enrolled'}>
                            <input
                              type="checkbox"
                              role="switch"
                              aria-label={`${ar ? 'مسجل' : 'Enrolled'}: ${studentDisplayName(student)}`}
                              checked={pendingMembership[draftKey] ?? entry?.active ?? false}
                              disabled={busy || offline}
                              onChange={(event) => {
                                membershipLearning.select(student.studentId)
                                saveMembership(event.target.checked)
                              }}
                            />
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
                                      checked={!!entry?.[date]}
                                      disabled={busy || offline || !entry}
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
                                        )
                                      }
                                    />
                                  </label>
                                </td>
                              )
                            })}
                        </tr>
                      )
                    })}
                  </tbody>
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
