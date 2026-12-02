import { ArrowRightLeft, RefreshCw, Save, Trash2, X } from 'lucide-react'
import { useCallback, useEffect, useLayoutEffect, useMemo, useState } from 'react'
import type { Course } from '../shared/neon'
import { accountFetch } from './accountRequest'
import type { RosterGroupView } from './queryState'
import { readRosterGroupCatalog, type RosterGroup } from './rosterGroupCatalog'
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
  groupId,
  course,
  mode,
  onNavigate,
  onChanged,
  teachers,
  students,
}: {
  userId: string
  groupId?: string | null
  course: Pick<Course, 'id' | 'name'>
  mode: RosterGroupView
  onNavigate: (mode: RosterGroupView, groupId?: string) => void
  onChanged: () => void
  teachers: (Person & { eligible: boolean })[]
  students: (Parameters<typeof studentDisplayName>[0] & { studentId: string })[]
}) {
  const { language } = useLanguage()
  const courseId = course.id
  const t = (en: string, ar: string) => (language === 'ar' ? ar : en)
  const [groups, setGroups] = useState<RosterGroup[]>([])
  const [transferGroups, setTransferGroups] = useState<RosterGroup[]>([])
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(false)
  const [name, setName] = useState<string | null>(null)
  const [teacherId, setTeacherId] = useState<string | null>(null)
  const [studentId, setStudentId] = useState('')
  const [destination, setDestination] = useState('')
  const [search, setSearch] = useState('')
  const group = groups.find((item) => item.id === groupId)
  const showTransfer = mode === 'transfer' && !!group
  const searchStudents = useMemo(() => createStudentSearch(students), [students])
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
  if (form !== currentForm) {
    setForm(currentForm)
    setDraftId(crypto.randomUUID())
    setName(null)
    setTeacherId(null)
    setStudentId('')
    setDestination('')
    setSearch('')
    setError(false)
    setTransferGroups([])
  }
  const readGroups = useCallback(async () => {
    const { groups } = await readRosterGroupCatalog(userId, courseId)
    return groups.filter((group) => group.courseId === courseId)
  }, [userId, courseId])
  useEffect(() => {
    let active = true
    void readGroups()
      .then((groups) => {
        if (active) setGroups(groups)
      })
      .catch(() => {
        if (active) setError(true)
      })
      .finally(() => {
        if (active) setLoading(false)
      })
    return () => {
      active = false
    }
  }, [readGroups])
  useEffect(() => {
    if (!showTransfer) return
    let active = true
    void readRosterGroupCatalog(userId)
      .then((result) => {
        if (active) setTransferGroups(result.groups)
      })
      .catch(() => {
        if (active) setError(true)
      })
    return () => {
      active = false
    }
  }, [showTransfer, userId])
  async function reload() {
    const groups = await readGroups()
    if (mode === 'transfer') setTransferGroups((await readRosterGroupCatalog(userId)).groups)
    setGroups(groups)
  }
  async function save(path: string, body: unknown, next: RosterGroupView, id?: string) {
    setBusy(true)
    setError(false)
    try {
      const response = await accountFetch(path, userId, body)
      if (!response.ok) throw new Error('Groups request failed')
      onChanged()
      setGroups(await readGroups())
      onNavigate(next, id)
    } catch {
      setError(true)
    } finally {
      setBusy(false)
    }
  }
  const back = (label: string, target: RosterGroupView, id?: string) => (
    <WorkspaceBackButton label={label} onClick={() => onNavigate(target, id)} />
  )
  const errorNotice = error && (
    <p role="alert" className="roster-groups-error">
      {t(
        'Could not load or save groups. Please try again.',
        'تعذر تحميل المجموعات أو حفظها. حاول مجدداً.',
      )}
      <button
        type="button"
        className="secondary icon-button"
        onClick={() =>
          void reload()
            .then(() => setError(false))
            .catch(() => setError(true))
        }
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
        <p>{t('Group not found.', 'المجموعة غير موجودة.')}</p>
      </section>
    )
  const selectedStudentGroup = transferGroups.find((item) => item.studentIds.includes(studentId))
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
                      {item.teacherName ?? t('Unassigned', 'غير معين')}
                    </td>
                    <td data-label={t('Students', 'الطلاب')}>{item.studentIds.length}</td>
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
                {t('Students', 'الطلاب')}: {group.studentIds.length}
              </p>
            )}
            <div className="roster-groups-actions">
              <button
                className="primary icon-button"
                disabled={busy || !(name ?? group?.name ?? '').trim()}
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
                disabled={busy}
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
          <form
            className="panel roster-groups-panel roster-groups-form"
            onSubmit={(event) => {
              event.preventDefault()
              void save(
                '/api/groups/transfer',
                { studentId, groupId: destination === 'unassigned' ? null : destination },
                'group',
                group.id,
              )
            }}
          >
            <label>
              {t('Find a student', 'ابحث عن طالب')}
              <input value={search} onChange={(event) => setSearch(event.target.value)} />
            </label>
            <label>
              {t('Student', 'الطالب')}
              <select
                required
                value={studentId}
                onChange={(event) => {
                  const id = event.target.value
                  if (id) learning.select(id)
                  setStudentId(id)
                  setDestination(group.studentIds.includes(id) ? '' : group.id)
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
            {studentId && (
              <p>
                {t('Current group', 'المجموعة الحالية')}:{' '}
                {selectedStudentGroup?.name ?? t('Unassigned', 'غير معين')}
              </p>
            )}
            <label>
              {t('Destination group', 'المجموعة الجديدة')}
              <select
                required
                value={destination}
                onChange={(event) => setDestination(event.target.value)}
              >
                <option value="">{t('Choose a destination', 'اختر المجموعة الجديدة')}</option>
                <option value="unassigned">{t('Unassigned', 'غير معين')}</option>
                {transferGroups.map((item) => (
                  <option value={item.id} key={item.id}>
                    {item.name} · {item.courseName}
                  </option>
                ))}
              </select>
            </label>
            <div className="roster-groups-actions">
              <button
                className="primary icon-button"
                disabled={
                  busy ||
                  !studentId ||
                  !destination ||
                  (selectedStudentGroup?.id ?? 'unassigned') === destination
                }
                aria-label={t('Save', 'حفظ')}
                title={t('Save', 'حفظ')}
              >
                <Save size={18} aria-hidden="true" />
              </button>
              <button
                type="button"
                className="secondary icon-button"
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
