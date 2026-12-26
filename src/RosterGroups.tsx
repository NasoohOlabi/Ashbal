import { ArrowRightLeft, RefreshCw, Save, Trash2, X } from 'lucide-react'
import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { Course, Enrollment } from '../shared/neon'
import { workspaceChangeSchema } from '../shared/workspaceEdits'
import { useWorkspaceEdits } from './useWorkspaceEdits'
import { useCourseGroups, groupEditOptions } from './useCourseGroups'
import { accountFetch } from './accountRequest'
import type { RosterGroupView } from './queryState'
import {
  readRosterGroupCatalog,
  saveEnrollmentGroups,
  type RosterGroup,
} from './rosterGroupCatalog'
import { createStudentSearch } from './rankedStudentSearch'
import { studentDisplayName } from './studentSearch'
import { useStudentSearchLearning } from './useStudentSearchLearning'
import { useLanguage } from './useLanguage'
import { WorkspaceBackButton } from './WorkspaceBackButton'
import { WorkspacePageHeader } from './WorkspacePageHeader'
import './roster-groups.css'

type Person = { id: string; name: string }

export function RosterGroups({
  userId,
  offline,
  readOnly,
  groupId,
  course,
  mode,
  onNavigate,
  onChanged,
  onEnrollmentChanged,
  teachers,
  students,
  enrollments,
}: {
  userId: string
  offline: boolean
  readOnly: boolean
  groupId?: string | null
  course: Pick<Course, 'id' | 'name'>
  mode: RosterGroupView
  onNavigate: (mode: RosterGroupView, groupId?: string) => void
  onChanged: () => void
  onEnrollmentChanged: () => Promise<boolean>
  teachers: (Person & { eligible: boolean })[]
  students: (Parameters<typeof studentDisplayName>[0] & { studentId: string })[]
  enrollments: Enrollment[]
}) {
  const { language } = useLanguage()
  const courseId = course.id
  const t = (en: string, ar: string) => (language === 'ar' ? ar : en)
  const { delivery } = useWorkspaceEdits()
  const { groups = [], loading, error: readError, refresh } = useCourseGroups(userId, courseId)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(false)
  const [transferError, setTransferError] = useState<'save' | 'refresh' | null>(null)
  const [name, setName] = useState<string | null>(null)
  const [teacherId, setTeacherId] = useState<string | null>(null)
  const [studentId, setStudentId] = useState('')
  const [destination, setDestination] = useState('')
  const [search, setSearch] = useState('')
  const group = groups.find((item) => item.id === groupId)
  const showTransfer = mode === 'transfer' && !!group
  const [rosterGroups, setRosterGroups] = useState<RosterGroup[] | null>(null)
  const destinations = rosterGroups ?? groups
  const rosterAssignments = useMemo(() => {
    const assignments = new Map<string, string>()
    for (const item of rosterGroups ?? [])
      for (const id of item.studentIds) assignments.set(id, item.id)
    return assignments
  }, [rosterGroups])
  const activeEnrollments = useMemo(
    () =>
      new Map(
        enrollments
          .filter((entry) => entry.courseId === courseId && entry.active && !entry.provisional)
          .map((entry) => [entry.studentId, entry]),
      ),
    [courseId, enrollments],
  )
  const searchStudents = useMemo(
    () =>
      createStudentSearch(
        rosterGroups
          ? students
          : students.filter(({ studentId }) => activeEnrollments.has(studentId)),
      ),
    [activeEnrollments, rosterGroups, students],
  )
  const groupCounts = new Map<string, number>()
  for (const entry of activeEnrollments.values()) {
    if (entry.groupId) groupCounts.set(entry.groupId, (groupCounts.get(entry.groupId) ?? 0) + 1)
  }
  const transferQuery = showTransfer ? search : ''
  const learning = useStudentSearchLearning(
    JSON.stringify([userId, 'administrator', 'roster-transfer', courseId]),
    transferQuery,
  )
  const matches = transferQuery.trim()
    ? searchStudents(transferQuery, { preference: learning.preference })
    : []
  useLayoutEffect(() => {
    if (transferQuery.trim()) learning.observe(matches.map(({ studentId }) => studentId))
  })
  const currentForm = `${mode}:${groupId ?? ''}`
  const [form, setForm] = useState(currentForm)
  const [draftId, setDraftId] = useState(() => crypto.randomUUID())
  const activeForm = useRef<string | null>(null)
  useLayoutEffect(() => {
    activeForm.current = draftId
    return () => {
      activeForm.current = null
    }
  }, [draftId])
  if (form !== currentForm) {
    setForm(currentForm)
    setDraftId(crypto.randomUUID())
    setRosterGroups(null)
    setName(null)
    setTeacherId(null)
    setStudentId('')
    setDestination('')
    setSearch('')
    setError(false)
    setTransferError(null)
  }
  async function save(path: string, body: unknown, next: RosterGroupView, id?: string) {
    setBusy(true)
    setError(false)
    try {
      if (delivery && path === '/api/groups/save') {
        await delivery.save(workspaceChangeSchema.parse({ path, body }), {
          base: group?.revision,
          create: !group,
        })
      } else {
        const response = await accountFetch(path, userId, body)
        if (!response.ok) throw new Error('Groups request failed')
        onChanged()
        await refresh()
      }
      onNavigate(next, id)
    } catch {
      setError(true)
    } finally {
      setBusy(false)
    }
  }
  const selectedStudent = rosterGroups
    ? students.some((s) => s.studentId === studentId)
    : activeEnrollments.has(studentId)
  const groupFor = (id: string) =>
    rosterGroups ? rosterAssignments.get(id) : activeEnrollments.get(id)?.groupId
  const selectedGroupId = groupFor(studentId) ?? null
  const selectedStudentGroup = destinations.find((item) => item.id === selectedGroupId)
  const destinationId = destination === 'unassigned' ? null : destination
  const validTransfer =
    selectedStudent &&
    destinationId !== selectedGroupId &&
    (destinationId === null || destinations.some((item) => item.id === destinationId))
  async function changeScope(permanent: boolean) {
    setSearch('')
    setStudentId('')
    setDestination('')
    setTransferError(null)
    setError(false)
    if (!permanent) return setRosterGroups(null)
    setBusy(true)
    try {
      const catalog = await readRosterGroupCatalog(userId)
      if (activeForm.current === draftId) setRosterGroups(catalog.groups)
    } catch {
      if (activeForm.current === draftId) setError(true)
    } finally {
      setBusy(false)
    }
  }
  async function transfer() {
    if (!group || busy || (!validTransfer && transferError !== 'refresh')) return
    setBusy(true)
    let written = transferError === 'refresh'
    setTransferError(null)
    try {
      if (!written) {
        if (rosterGroups) {
          const response = await accountFetch('/api/groups/transfer', userId, {
            studentId,
            groupId: destinationId,
          })
          if (!response.ok) throw new Error('Roster transfer failed')
          onChanged()
        } else if (delivery) {
          const row = activeEnrollments.get(studentId)
          if (!row) throw new Error('Student unavailable')
          await delivery.save(
            {
              path: '/api/groups/enrollments',
              body: { courseId, studentIds: [studentId], groupId: destinationId },
            },
            groupEditOptions(
              [row],
              groups.find((item) => item.id === destinationId),
            ),
          )
        } else await saveEnrollmentGroups(userId, courseId, [studentId], destinationId)
        written = true
      }
      if (!rosterGroups && !delivery && !(await onEnrollmentChanged()))
        throw new Error('Could not reload course groups')
      if (activeForm.current === draftId) onNavigate('group', group.id)
    } catch {
      if (activeForm.current === draftId) setTransferError(written ? 'refresh' : 'save')
    } finally {
      setBusy(false)
    }
  }
  const back = (label: string, target: RosterGroupView, id?: string) => (
    <WorkspaceBackButton label={label} onClick={() => onNavigate(target, id)} />
  )
  const errorNotice = (error || readError) && (
    <p role="alert" className="roster-groups-error">
      {t(
        'Could not load or save groups. Please try again.',
        'تعذر تحميل المجموعات أو حفظها. حاول مجدداً.',
      )}
      <button
        type="button"
        className="secondary icon-button"
        onClick={() => {
          setError(false)
          void refresh()
        }}
        aria-label={t('Refresh groups', 'تحديث المجموعات')}
        title={t('Refresh groups', 'تحديث المجموعات')}
      >
        <RefreshCw size={18} aria-hidden="true" />
      </button>
    </p>
  )
  if (loading) return <p role="status">{t('Loading groups…', 'جارٍ تحميل المجموعات…')}</p>
  if (mode !== 'list' && mode !== 'new' && !group)
    return (
      <section>
        {back(t('Groups', 'المجموعات'), 'list')}
        {errorNotice}
        {!error && <p>{t('Group not found.', 'المجموعة غير موجودة.')}</p>}
      </section>
    )
  const transferControlsDisabled =
    busy || transferError === 'refresh' || (!rosterGroups && !activeEnrollments.size)
  const unassignedLabel = t('No group', 'بلا مجموعة')
  const transferSaveLabel = transferError ? t('Retry', 'إعادة المحاولة') : t('Save', 'حفظ')
  return (
    <section className="roster-groups">
      {mode === 'list' && (
        <>
          {errorNotice}
          <div className="panel roster-groups-panel">
            <table>
              <thead>
                <tr>
                  <th>{t('Group', 'المجموعة')}</th>
                  <th>{t('Teacher', 'المعلم')}</th>
                  <th>{t('Students', 'الطلاب')}</th>
                </tr>
              </thead>
              <tbody>
                {groups.map((item) => (
                  <tr key={item.id}>
                    <td data-label={t('Group', 'المجموعة')}>
                      <button
                        className="roster-groups-link"
                        onClick={() => onNavigate('group', item.id)}
                      >
                        {item.name}
                      </button>
                    </td>
                    <td data-label={t('Teacher', 'المعلم')}>
                      {teachers.find((teacher) => teacher.id === item.teacherId)?.name ??
                        item.teacherName ??
                        t('Unassigned', 'غير معين')}
                    </td>
                    <td data-label={t('Students', 'الطلاب')}>{groupCounts.get(item.id) ?? 0}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            {!groups.length && <p>{t('No groups yet.', 'لا توجد مجموعات بعد.')}</p>}
          </div>
        </>
      )}
      {(mode === 'new' || mode === 'group' || mode === 'teacher') && (
        <>
          <WorkspacePageHeader
            title={group?.name ?? t('Add group', 'إضافة مجموعة')}
            parent={back(t('Groups', 'المجموعات'), 'list')}
            actions={
              group && (
                <>
                  <button
                    className="secondary icon-button"
                    onClick={() => onNavigate('transfer', group.id)}
                    aria-label={t('Move student', 'نقل طالب')}
                    title={t('Move student', 'نقل طالب')}
                  >
                    <ArrowRightLeft size={18} aria-hidden="true" />
                  </button>
                  <button
                    className="secondary icon-button"
                    disabled={offline || readOnly}
                    onClick={() => onNavigate('remove', group.id)}
                    aria-label={t('Remove group', 'حذف المجموعة')}
                    title={t('Remove group', 'حذف المجموعة')}
                  >
                    <Trash2 size={18} aria-hidden="true" />
                  </button>
                </>
              )
            }
          >
            <p className="muted">
              <bdi>{course.name}</bdi>
            </p>
          </WorkspacePageHeader>
          {errorNotice}
          <form
            className="panel roster-groups-panel roster-groups-form"
            onSubmit={(event) => {
              event.preventDefault()
              void save(
                '/api/groups/save',
                {
                  id: group?.id ?? draftId,
                  name: (name ?? group?.name ?? '').trim(),
                  teacherId: (teacherId ?? group?.teacherId) || null,
                  courseId,
                },
                'group',
                group?.id ?? draftId,
              )
            }}
          >
            <label>
              {t('Group name', 'اسم المجموعة')}
              <input
                placeholder={t('e.g. Morning group', 'مثلاً مجموعة الصباح')}
                required
                maxLength={100}
                value={name ?? group?.name ?? ''}
                onChange={(event) => setName(event.target.value)}
              />
            </label>
            <label>
              {t('Teacher', 'المعلم')}
              <select
                value={teacherId ?? group?.teacherId ?? ''}
                onChange={(event) => setTeacherId(event.target.value)}
              >
                <option value="">{t('Unassigned', 'غير معين')}</option>
                {teachers
                  .filter((teacher) => teacher.eligible || teacher.id === group?.teacherId)
                  .map((teacher) => (
                    <option value={teacher.id} key={teacher.id}>
                      {teacher.name}
                    </option>
                  ))}
              </select>
            </label>
            {group && (
              <p>
                {t('Students', 'الطلاب')}: {groupCounts.get(group.id) ?? 0}
              </p>
            )}
            <div className="roster-groups-actions">
              <button
                className="primary icon-button"
                disabled={busy || readOnly || !(name ?? group?.name ?? '').trim()}
                aria-label={t('Save', 'حفظ')}
                title={t('Save', 'حفظ')}
              >
                <Save size={18} aria-hidden="true" />
              </button>
              <button
                type="button"
                className="secondary icon-button"
                onClick={() => onNavigate('list')}
                aria-label={t('Cancel', 'إلغاء')}
                title={t('Cancel', 'إلغاء')}
              >
                <X size={18} aria-hidden="true" />
              </button>
            </div>
          </form>
        </>
      )}
      {mode === 'remove' && group && (
        <>
          <WorkspacePageHeader
            title={t('Remove group', 'حذف المجموعة')}
            parent={back(group.name, 'group', group.id)}
          />
          {errorNotice}
          <div className="panel roster-groups-panel">
            <p>
              {t(
                'Remove this group? Its students will become unassigned and their records will be preserved.',
                'هل تريد حذف المجموعة؟ سيصبح طلابها غير معينين وستُحفظ سجلاتهم.',
              )}
            </p>
            <div className="roster-groups-actions">
              <button
                className="primary icon-button"
                disabled={busy || offline || readOnly}
                onClick={() => void save('/api/groups/remove', { id: group.id }, 'list')}
                aria-label={t('Confirm removal', 'تأكيد الحذف')}
                title={t('Confirm removal', 'تأكيد الحذف')}
              >
                <Trash2 size={18} aria-hidden="true" />
              </button>
              <button
                className="secondary icon-button"
                onClick={() => onNavigate('group', group.id)}
                aria-label={t('Cancel', 'إلغاء')}
                title={t('Cancel', 'إلغاء')}
              >
                <X size={18} aria-hidden="true" />
              </button>
            </div>
          </div>
        </>
      )}
      {mode === 'transfer' && group && (
        <>
          <WorkspacePageHeader
            title={t('Move student', 'نقل طالب')}
            parent={back(group.name, 'group', group.id)}
          />
          {errorNotice}
          {transferError && (
            <p role="alert" className="roster-groups-error">
              {transferError === 'refresh'
                ? t(
                    'The group was saved. Retry to reload the course enrollments.',
                    'حُفظت مجموعة الدورة. أعد المحاولة لتحديث تسجيلات الدورة.',
                  )
                : t(
                    'Could not move the student. Check their enrollment and try again.',
                    'تعذر نقل الطالب. تحقق من تسجيله في الدورة وأعد المحاولة.',
                  )}
            </p>
          )}
          <form
            className="panel roster-groups-panel roster-groups-form"
            onSubmit={(event) => {
              event.preventDefault()
              void transfer()
            }}
          >
            <label>
              {t('Assignment', 'التعيين')}
              <select
                value={rosterGroups ? 'roster' : 'course'}
                disabled={busy || offline || readOnly || transferError === 'refresh'}
                onChange={(event) => void changeScope(event.target.value === 'roster')}
              >
                <option value="course">
                  {t('Course group', 'مجموعة الدورة')} — {course.name}
                </option>
                <option value="roster">
                  {t('Permanent roster group', 'مجموعة سجل الطلاب الدائمة')}
                </option>
              </select>
            </label>
            {!rosterGroups && !activeEnrollments.size && (
              <p>
                {t(
                  'No active enrollments in this course.',
                  'لا يوجد طلاب مسجلون حاليًا في هذه الدورة.',
                )}
              </p>
            )}
            <label>
              {t('Find a student', 'ابحث عن طالب')}
              <input
                placeholder={t('Search by name', 'ابحث بالاسم')}
                type="search"
                dir="auto"
                value={search}
                disabled={transferControlsDisabled}
                onChange={(event) => {
                  setSearch(event.target.value)
                  setStudentId('')
                  setDestination('')
                  setTransferError(null)
                }}
              />
            </label>
            {transferQuery.trim() && !transferControlsDisabled && !matches.length && (
              <p role="status">{t('No matching students.', 'لا يوجد طالب يطابق البحث.')}</p>
            )}
            <label>
              {t('Student', 'الطالب')}
              <select
                value={selectedStudent ? studentId : ''}
                disabled={transferControlsDisabled}
                onChange={(event) => {
                  const id = event.target.value
                  if (id) learning.select(id)
                  setStudentId(id)
                  setDestination(id && groupFor(id) !== group.id ? group.id : '')
                  setTransferError(null)
                }}
              >
                <option value="">{t('Choose a student', 'اختر طالباً')}</option>
                {matches.map((student) => (
                  <option value={student.studentId} key={student.studentId}>
                    {studentDisplayName(student)}
                  </option>
                ))}
              </select>
            </label>
            {selectedStudent && (
              <p>
                {rosterGroups
                  ? t('Current roster group', 'مجموعة السجل الحالية')
                  : t('Current course group', 'مجموعة الدورة الحالية')}{' '}
                <bdi>
                  {selectedStudentGroup?.name ??
                    (selectedGroupId
                      ? t('Unavailable group', 'مجموعة غير متاحة')
                      : unassignedLabel)}
                </bdi>
              </p>
            )}
            <label>
              {t('Destination group', 'المجموعة الجديدة')}
              <select
                value={destination}
                disabled={transferControlsDisabled || !selectedStudent}
                onChange={(event) => {
                  setDestination(event.target.value)
                  setTransferError(null)
                }}
              >
                <option value="">{t('Choose a destination', 'اختر المجموعة الجديدة')}</option>
                {selectedGroupId && <option value="unassigned">{unassignedLabel}</option>}
                {destinations
                  .filter((item) => item.id !== selectedGroupId)
                  .map((item) => (
                    <option value={item.id} key={item.id} dir="auto">
                      {rosterGroups ? item.courseName + ' — ' : ''}
                      {item.name}
                    </option>
                  ))}
              </select>
            </label>
            <div className="roster-groups-actions">
              <button
                className="primary icon-button"
                disabled={
                  busy ||
                  readOnly ||
                  (offline && !!rosterGroups) ||
                  (!validTransfer && transferError !== 'refresh')
                }
                aria-label={transferSaveLabel}
                title={transferSaveLabel}
              >
                {transferError ? (
                  <RefreshCw size={18} aria-hidden="true" />
                ) : (
                  <Save size={18} aria-hidden="true" />
                )}
              </button>
              <button
                type="button"
                className="secondary icon-button"
                disabled={busy}
                onClick={() => onNavigate('group', group.id)}
                aria-label={t('Cancel', 'إلغاء')}
                title={t('Cancel', 'إلغاء')}
              >
                <X size={18} aria-hidden="true" />
              </button>
            </div>
          </form>
        </>
      )}
    </section>
  )
}
