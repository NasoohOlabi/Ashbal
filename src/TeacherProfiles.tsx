import { Save, Trash2, X } from 'lucide-react'
import { useState, type ReactNode } from 'react'
import type { z } from 'zod'
import { neonAdminBoardSchema } from '../shared/neon'
import { useRecordDraft } from './useRecordDraft'
import { WorkspaceBackButton } from './WorkspaceBackButton'
import { WorkspacePageHeader } from './WorkspacePageHeader'
import type { RosterTeacherView } from './queryState'
import { RosterPhotoAction, RosterPhotoThumbnail, RosterPortrait } from './RosterPhoto'
import { isRosterPhotoId, useRosterPhoto, useRosterPhotoIndex } from './rosterPhotos'

type Teacher = z.infer<typeof neonAdminBoardSchema>['teacherDirectory'][number]
type Navigate = (mode: RosterTeacherView, id?: string) => void
type SaveRequest = (path: string, body: unknown, revision?: string) => Promise<boolean>

export function TeacherProfiles({
  teachers,
  teacherId,
  mode,
  onNavigate,
  backLabel = '',
  save,
  busy,
  offline,
  ar,
  accountAccess,
  photoUserId,
  photoRefresh,
  canEditPhoto,
}: {
  teachers: Teacher[]
  teacherId: string
  mode: RosterTeacherView
  onNavigate: Navigate
  backLabel?: string
  save: SaveRequest
  busy: boolean
  offline: boolean
  ar: boolean
  accountAccess?: ReactNode
  photoUserId?: string
  photoRefresh: number
  canEditPhoto: boolean
}) {
  const teacher = teachers.find((item) => item.teacherId === teacherId)
  const t = (en: string, arabic: string) => (ar ? arabic : en)
  const photoIds = useRosterPhotoIndex(
    'teacher',
    mode === 'list' ? photoUserId : undefined,
    photoRefresh,
  )
  if (mode === 'list')
    return (
      <section className="panel role-section">
        <table className="mobile-record-table role-table teacher-profiles-table">
          <thead>
            <tr>
              <th scope="col">{t('Name', 'الاسم')}</th>
              <th scope="col">{t('Phone', 'الهاتف')}</th>
              <th scope="col">{t('Groups', 'المجموعات')}</th>
              <th scope="col">{t('Access', 'الوصول')}</th>
            </tr>
          </thead>
          <tbody>
            {teachers.map((item) => (
              <tr key={item.teacherId}>
                <td dir="auto" data-label={t('Name', 'الاسم')}>
                  <button
                    className="roster-groups-link roster-photo-name"
                    onClick={() => onNavigate('edit', item.teacherId)}
                  >
                    {photoUserId && photoIds?.has(item.teacherId) && (
                      <RosterPhotoThumbnail
                        userId={photoUserId}
                        kind="teacher"
                        id={item.teacherId}
                        refresh={photoRefresh}
                      />
                    )}
                    <bdi>{item.name}</bdi>
                  </button>
                </td>
                <td dir="auto" data-label={t('Phone', 'الهاتف')}>
                  {item.phone || '—'}
                </td>
                <td dir="auto" data-label={t('Groups', 'المجموعات')}>
                  {item.groups.join(ar ? '، ' : ', ') || '—'}
                </td>
                <td data-label={t('Access', 'الوصول')}>
                  <span className="table-pill">
                    {item.approvedAccess
                      ? t('Approved access', 'وصول معتمد')
                      : t('No active access', 'لا وصول نشط')}
                  </span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {!teachers.length && <p>{t('No teachers.', 'لا يوجد معلمون.')}</p>}
      </section>
    )
  const back = () => onNavigate(mode === 'remove' ? 'edit' : 'list', teacherId)
  if (mode !== 'new' && !teacher)
    return (
      <WorkspacePageHeader
        title={t('Teacher unavailable', 'المعلم غير متاح')}
        parent={<WorkspaceBackButton label={backLabel} onClick={back} />}
      />
    )
  if (mode === 'remove' && teacher)
    return (
      <>
        <WorkspacePageHeader
          title={t('Remove teacher', 'إزالة المعلم')}
          parent={<WorkspaceBackButton label={backLabel} onClick={back} />}
        />
        <section className="panel role-section">
          <p>
            {t('Remove', 'إزالة')} <strong dir="auto">{teacher.name}</strong>?
          </p>
          <p>
            {t(
              'Current group links will be cleared. History will be kept.',
              'ستُزال روابط المجموعات الحالية وسيُحتفظ بالسجل.',
            )}
          </p>
          <button
            className="primary icon-button"
            disabled={busy || offline}
            aria-label={t('Confirm removal', 'تأكيد الإزالة')}
            title={t('Confirm removal', 'تأكيد الإزالة')}
            onClick={() => {
              void save('/api/admin/teachers/remove', { id: teacher.teacherId }).then((ok) => {
                if (ok) onNavigate('list')
              })
            }}
          >
            <Trash2 size={18} aria-hidden="true" />
          </button>
        </section>
      </>
    )
  return (
    <>
      <TeacherForm
        key={teacher?.teacherId ?? 'new'}
        teacher={teacher}
        save={save}
        busy={busy}
        offline={offline}
        ar={ar}
        back={back}
        backLabel={backLabel}
        onNavigate={onNavigate}
        photoUserId={photoUserId}
        canEditPhoto={canEditPhoto}
      />
      {mode === 'edit' && accountAccess}
    </>
  )
}

function TeacherForm({
  teacher,
  save,
  busy,
  offline,
  ar,
  back,
  backLabel,
  onNavigate,
  photoUserId,
  canEditPhoto,
}: {
  teacher?: Teacher
  save: SaveRequest
  busy: boolean
  offline: boolean
  ar: boolean
  back: () => void
  backLabel: string
  onNavigate: Navigate
  photoUserId?: string
  canEditPhoto: boolean
}) {
  const t = (en: string, arabic: string) => (ar ? arabic : en)
  const [id] = useState(() => teacher?.teacherId ?? crypto.randomUUID())
  const [{ name, phone, email, notes, revision }, change] = useRecordDraft({
    name: teacher?.name ?? '',
    phone: teacher?.phone ?? '',
    email: teacher?.email ?? '',
    notes: teacher?.notes ?? '',
    revision: teacher?.revision,
  })
  const photo = useRosterPhoto('teacher', teacher?.teacherId, photoUserId)
  return (
    <>
      <WorkspacePageHeader
        title={teacher ? t('Edit teacher', 'تعديل المعلم') : t('Add teacher', 'إضافة معلم')}
        parent={<WorkspaceBackButton label={backLabel} onClick={back} />}
        actions={
          teacher && (
            <>
              {canEditPhoto && photoUserId && isRosterPhotoId(id) && (
                <RosterPhotoAction
                  userId={photoUserId}
                  kind="teacher"
                  id={id}
                  name={teacher.name}
                  ar={ar}
                  photo={photo}
                />
              )}
              {teacher.role !== 'administrator' && (
                <button
                  className="secondary icon-button"
                  disabled={busy || offline}
                  aria-label={t('Remove teacher', 'إزالة المعلم')}
                  title={t('Remove teacher', 'إزالة المعلم')}
                  onClick={() => onNavigate('remove', id)}
                >
                  <Trash2 size={18} aria-hidden="true" />
                </button>
              )}
            </>
          )
        }
      />
      <form
        className="panel roster-groups-panel roster-groups-form"
        onSubmit={(event) => {
          event.preventDefault()
          void save(
            '/api/admin/teachers/save',
            {
              id,
              name: name.trim(),
              phone: phone.trim() || null,
              email: email.trim() || null,
              notes: notes.trim() || null,
            },
            revision,
          ).then((ok) => {
            if (ok) onNavigate('list')
          })
        }}
      >
        <label>
          {t('Name', 'الاسم')}
          <span className="roster-photo-name">
            <RosterPortrait image={photo.image} />
            <input
              placeholder={t('Enter teacher’s name', 'أدخل اسم المعلم')}
              required
              maxLength={100}
              value={name}
              onChange={(event) => change({ name: event.target.value })}
              disabled={busy}
            />
          </span>
        </label>
        <label>
          {t('Phone', 'الهاتف')}
          <input
            placeholder="09xx xxx xxx"
            type="tel"
            maxLength={40}
            value={phone}
            onChange={(event) => change({ phone: event.target.value })}
            disabled={busy}
          />
        </label>
        <label>
          {t('Email', 'البريد الإلكتروني')}
          <input
            placeholder="name@example.com"
            type="email"
            maxLength={320}
            value={email}
            onChange={(event) => change({ email: event.target.value })}
            disabled={busy}
          />
        </label>
        <label>
          {t('Notes', 'ملاحظات')}
          <textarea
            placeholder={t('Add notes', 'أضف ملاحظات')}
            className="w-full"
            maxLength={2000}
            value={notes}
            onChange={(event) => change({ notes: event.target.value })}
            disabled={busy}
          />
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
            onClick={back}
            aria-label={t('Cancel', 'إلغاء')}
            title={t('Cancel', 'إلغاء')}
          >
            <X size={18} aria-hidden="true" />
          </button>
        </div>
      </form>
    </>
  )
}
