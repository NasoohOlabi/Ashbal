import { ArrowRightLeft, Plus, RefreshCw, Save, UserRoundCog, X } from 'lucide-react'
import { useCallback, useEffect, useState } from 'react'
import { z } from 'zod'
import { accountFetch } from './accountRequest'
import type { RosterGroupView } from './queryState'
import { rankStudents } from './studentSearch'
import { useLanguage } from './useLanguage'
import { WorkspaceBackButton } from './WorkspaceBackButton'
import { WorkspacePageHeader } from './WorkspacePageHeader'
import './roster-groups.css'

const groupsSchema = z.object({
  groups: z.array(
    z.object({
      id: z.uuid(),
      name: z.string(),
      teacherId: z.uuid().nullable(),
      teacherName: z.string().nullable(),
      studentIds: z.array(z.uuid()),
    }),
  ),
})
type Group = z.infer<typeof groupsSchema>['groups'][number]
type Person = { id: string; name: string }

export function RosterGroups({
  userId,
  groupId,
  mode,
  onNavigate,
  onChanged,
  teachers,
  students,
}: {
  userId: string
  groupId?: string | null
  mode: RosterGroupView
  onNavigate: (mode: RosterGroupView, groupId?: string) => void
  onChanged: () => void
  teachers: (Person & { eligible: boolean })[]
  students: Person[]
}) {
  const { language } = useLanguage()
  const t = (en: string, ar: string) => (language === 'ar' ? ar : en)
  const [groups, setGroups] = useState<Group[]>([])
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(false)
  const [name, setName] = useState('')
  const [teacherId, setTeacherId] = useState('')
  const [studentId, setStudentId] = useState('')
  const [destination, setDestination] = useState('')
  const [search, setSearch] = useState('')
  const group = groups.find((item) => item.id === groupId)
  const currentForm = `${mode}:${groupId ?? ''}`
  const [form, setForm] = useState(currentForm)
  const [draftId, setDraftId] = useState(() => crypto.randomUUID())
  if (form !== currentForm) {
    setForm(currentForm)
    setDraftId(crypto.randomUUID())
    setName('')
    setTeacherId('')
    setStudentId('')
    setDestination('')
    setSearch('')
    setError(false)
  }
  const readGroups = useCallback(async () => {
    const response = await accountFetch('/api/groups', userId)
    if (!response.ok) throw new Error('Groups request failed')
    return groupsSchema.parse(await response.json()).groups
  }, [userId])
  const load = () => readGroups().then(setGroups)
  useEffect(() => {
    let active = true
    void readGroups()
      .then((result) => {
        if (active) setGroups(result)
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
  async function save(path: string, body: unknown, next: RosterGroupView, id?: string) {
    setBusy(true)
    setError(false)
    try {
      const response = await accountFetch(path, userId, body)
      if (!response.ok) throw new Error('Groups request failed')
      onChanged()
      await load()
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
          void load()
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
  const members = group ? students.filter((student) => group.studentIds.includes(student.id)) : []
  const selectedStudentGroup = groups.find((item) => item.studentIds.includes(studentId))
  const assignedIds = new Set(groups.flatMap((item) => item.studentIds))
  const unassigned = students.filter((student) => !assignedIds.has(student.id))
  return (
    <section className="roster-groups">
      {mode === 'list' && (
        <>
          <WorkspacePageHeader
            title={t('Groups', 'المجموعات')}
            actions={
              <button
                className="primary icon-button"
                onClick={() => onNavigate('new')}
                aria-label={t('Add group', 'إضافة مجموعة')}
                title={t('Add group', 'إضافة مجموعة')}
              >
                <Plus size={18} aria-hidden="true" />
              </button>
            }
          />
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
          <div className="panel roster-groups-panel">
            <h2>{t('Unassigned students', 'الطلاب غير المعينين')}</h2>
            {unassigned.length ? (
              <ul>
                {unassigned.map((student) => (
                  <li key={student.id}>{student.name}</li>
                ))}
              </ul>
            ) : (
              <p>{t('No unassigned students.', 'لا يوجد طلاب غير معينين.')}</p>
            )}
          </div>
        </>
      )}
      {mode === 'new' && (
        <>
          <WorkspacePageHeader
            title={t('Add group', 'إضافة مجموعة')}
            parent={back(t('Groups', 'المجموعات'), 'list')}
          />
          {errorNotice}
          <form
            className="panel roster-groups-panel roster-groups-form"
            onSubmit={(event) => {
              event.preventDefault()
              void save(
                '/api/groups/save',
                { id: draftId, name: name.trim(), teacherId },
                'group',
                draftId,
              )
            }}
          >
            <label>
              {t('Group name', 'اسم المجموعة')}
              <input
                required
                maxLength={100}
                value={name}
                onChange={(event) => setName(event.target.value)}
              />
            </label>
            <label>
              {t('Teacher', 'المعلم')}
              <select
                required
                value={teacherId}
                onChange={(event) => setTeacherId(event.target.value)}
              >
                <option value="">{t('Choose a teacher', 'اختر معلماً')}</option>
                {teachers
                  .filter((teacher) => teacher.eligible)
                  .map((teacher) => (
                    <option value={teacher.id} key={teacher.id}>
                      {teacher.name}
                    </option>
                  ))}
              </select>
            </label>
            <div className="roster-groups-actions">
              <button
                className="primary icon-button"
                disabled={busy || !name.trim()}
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
      {mode === 'group' && group && (
        <>
          <WorkspacePageHeader
            parent={back(t('Groups', 'المجموعات'), 'list')}
            title={group.name}
            actions={
              <>
                <button
                  className="secondary icon-button"
                  onClick={() => onNavigate('teacher', group.id)}
                  aria-label={t('Change teacher', 'تغيير المعلم')}
                  title={t('Change teacher', 'تغيير المعلم')}
                >
                  <UserRoundCog size={18} aria-hidden="true" />
                </button>
                <button
                  className="secondary icon-button"
                  onClick={() => onNavigate('transfer', group.id)}
                  aria-label={t('Move student', 'نقل طالب')}
                  title={t('Move student', 'نقل طالب')}
                >
                  <ArrowRightLeft size={18} aria-hidden="true" />
                </button>
              </>
            }
          >
            <p>
              {t('Teacher', 'المعلم')} {group.teacherName ?? t('Unassigned', 'غير معين')}
            </p>
          </WorkspacePageHeader>
          {errorNotice}
          <div className="panel roster-groups-panel">
            <h2>{t('Students', 'الطلاب')}</h2>
            {members.length ? (
              <ul>
                {members.map((student) => (
                  <li key={student.id}>{student.name}</li>
                ))}
              </ul>
            ) : (
              <p>{t('No students assigned.', 'لا يوجد طلاب في المجموعة.')}</p>
            )}
          </div>
        </>
      )}
      {mode === 'teacher' && group && (
        <>
          <WorkspacePageHeader
            title={t('Change teacher', 'تغيير المعلم')}
            parent={back(group.name, 'group', group.id)}
          />
          {errorNotice}
          <form
            className="panel roster-groups-panel roster-groups-form"
            onSubmit={(event) => {
              event.preventDefault()
              void save(
                '/api/groups/save',
                { id: group.id, name: group.name, teacherId: teacherId || group.teacherId },
                'group',
                group.id,
              )
            }}
          >
            <label>
              {t('New teacher', 'المعلم الجديد')}
              <select
                required
                value={teacherId || group.teacherId || ''}
                onChange={(event) => setTeacherId(event.target.value)}
              >
                <option value="">{t('Choose a teacher', 'اختر معلماً')}</option>
                {teachers
                  .filter((teacher) => teacher.eligible)
                  .map((teacher) => (
                    <option value={teacher.id} key={teacher.id}>
                      {teacher.name}
                    </option>
                  ))}
              </select>
            </label>
            <div className="roster-groups-actions">
              <button
                className="primary icon-button"
                disabled={busy || !teacherId || teacherId === group.teacherId}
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
                  setStudentId(id)
                  setDestination(group.studentIds.includes(id) ? '' : group.id)
                }}
              >
                <option value="">{t('Choose a student', 'اختر طالباً')}</option>
                {rankStudents(students, search).map((student) => (
                  <option value={student.id} key={student.id}>
                    {student.name}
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
                {groups.map((item) => (
                  <option value={item.id} key={item.id}>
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
