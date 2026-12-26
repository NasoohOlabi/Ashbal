import { AlertDialog } from '@base-ui/react/alert-dialog'
import { ArchiveRestore, RefreshCw, Trash2 } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import {
  studentTrashPath,
  studentTrashSchema,
  type DeletedStudent,
  type StudentTrashAction,
} from '../shared/studentTrash'
import { NeonRequestError, request } from './neon'
import { useLanguage } from './useLanguage'
import { WorkspaceBackButton } from './WorkspaceBackButton'
import { WorkspacePageHeader } from './WorkspacePageHeader'

const trashTime = {
  ar: new Intl.DateTimeFormat('ar-SY', {
    dateStyle: 'medium',
    timeStyle: 'medium',
    timeZone: 'Asia/Damascus',
  }),
  en: new Intl.DateTimeFormat('en-GB', {
    dateStyle: 'medium',
    timeStyle: 'medium',
    timeZone: 'Asia/Damascus',
  }),
}

type ChangeTrash = (action: StudentTrashAction) => Promise<void>

export function ConfirmStudentTrash({
  action,
  studentName,
  nameQualifier,
  disabled,
  changeTrash,
  onConfirmed,
}: {
  action: StudentTrashAction
  studentName: string
  nameQualifier?: string | null
  disabled?: boolean
  changeTrash: ChangeTrash
  onConfirmed: () => void
}) {
  const { language, t, errorMessage } = useLanguage()
  const ar = language === 'ar'
  const [open, setOpen] = useState(false)
  const [typedName, setTypedName] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const cancel = useRef<HTMLButtonElement>(null)
  const restore = action.kind === 'restore'
  const label = restore
    ? ar
      ? 'استعادة كطالب غير نشط'
      : 'Restore as inactive'
    : action.kind === 'purge'
      ? ar
        ? 'حذف الطالب نهائيًا'
        : 'Purge student'
      : ar
        ? 'حذف الطالب'
        : 'Delete student'
  const submitLabel = restore
    ? label
    : action.kind === 'purge'
      ? ar
        ? 'حذف نهائي'
        : 'Permanently delete'
      : ar
        ? 'نقل إلى الطلاب المحذوفين'
        : 'Move to deleted students'
  const explanation = restore
    ? ar
      ? 'سيعود الطالب إلى السجل بصفة غير نشط مع الاحتفاظ بسجلاته السابقة.'
      : 'The student will return to the register as inactive, with their previous records.'
    : action.kind === 'purge'
      ? ar
        ? 'سيُحذف هذا الطالب من قاعدة البيانات نهائيًا. لا يمكن استعادته بعد ذلك.'
        : 'This permanently removes the student from the database. The student cannot be restored afterward.'
      : ar
        ? 'سينتقل الطالب إلى قائمة الطلاب المحذوفين مع الاحتفاظ بسجلاته السابقة.'
        : 'The student will move to Deleted students. Their previous records will be kept.'
  const allowed = !disabled && !busy && (restore || typedName === action.name)
  const Icon = restore ? ArchiveRestore : Trash2
  return (
    <AlertDialog.Root
      open={open}
      onOpenChange={(next) => {
        if (busy) return
        setOpen(next)
        setTypedName('')
        setError('')
      }}
    >
      <AlertDialog.Trigger
        className="icon-button"
        aria-label={label}
        title={label}
        disabled={disabled}
      >
        <Icon size={18} aria-hidden="true" />
      </AlertDialog.Trigger>
      <AlertDialog.Portal>
        <AlertDialog.Backdrop className="fixed inset-0 z-50 bg-black/55" />
        <AlertDialog.Popup
          className="grade-dialog fixed inset-0 z-50 h-fit rounded-xl"
          initialFocus={cancel}
          dir={ar ? 'rtl' : 'ltr'}
        >
          <AlertDialog.Title className="text-lg font-semibold">{label}</AlertDialog.Title>
          <AlertDialog.Description className="mt-2 break-words">
            <strong>
              <bdi>{studentName}</bdi>
            </strong>
            {nameQualifier && (
              <>
                {' '}
                · <bdi>{nameQualifier}</bdi>
              </>
            )}
            {action.kind !== 'delete' && (
              <>
                {' '}
                ·{' '}
                <time dateTime={action.deletedAt}>
                  {trashTime[language].format(new Date(action.deletedAt))}
                </time>
              </>
            )}
            <span className="mt-2 block">{explanation}</span>
          </AlertDialog.Description>
          <form
            className="mt-3"
            aria-busy={busy}
            onSubmit={async (event) => {
              event.preventDefault()
              event.stopPropagation()
              if (!allowed) return
              setBusy(true)
              setError('')
              try {
                await changeTrash(restore ? action : { ...action, name: typedName })
                setOpen(false)
                onConfirmed()
              } catch (cause) {
                setError(
                  cause instanceof NeonRequestError && cause.status === 409
                    ? ar
                      ? 'تغيّر السجل أو تعذّر إكمال الإجراء. ألغِ العملية وحدّث القائمة ثم أعد المحاولة.'
                      : 'This record changed or is no longer eligible. Cancel, refresh the list and try again.'
                    : errorMessage(
                        cause instanceof NeonRequestError
                          ? cause.message
                          : 'The request failed. Please try again.',
                      ),
                )
              } finally {
                setBusy(false)
              }
            }}
          >
            {!restore && (
              <label>
                {ar ? 'اكتب اسم الطالب الكامل' : 'Type the full student name'}
                <input
                  placeholder={ar ? 'أدخل الاسم الكامل' : 'Enter full name'}
                  dir="auto"
                  autoComplete="off"
                  spellCheck={false}
                  value={typedName}
                  readOnly={busy}
                  onChange={(event) => setTypedName(event.target.value)}
                />
              </label>
            )}
            {error && <p role="alert">{error}</p>}
            <div className="role-actions mt-2">
              <AlertDialog.Close ref={cancel} className="secondary min-h-11" disabled={busy}>
                {t('Cancel')}
              </AlertDialog.Close>
              <button type="submit" className="primary min-h-11" disabled={!allowed}>
                {submitLabel}
              </button>
            </div>
          </form>
        </AlertDialog.Popup>
      </AlertDialog.Portal>
    </AlertDialog.Root>
  )
}

type TrashLoad =
  { kind: 'loading' } | { kind: 'ready'; students: DeletedStudent[] } | { kind: 'error' }

export function StudentTrash({
  userId,
  offline,
  canWrite,
  connectionRequired,
  changeTrash,
  back,
}: {
  userId: string
  offline: boolean
  canWrite: boolean
  connectionRequired: string
  changeTrash: ChangeTrash
  back: { label: string; onClick: () => void }
}) {
  const { language, t } = useLanguage()
  const ar = language === 'ar'
  const [retry, setRetry] = useState(0)
  const [load, setLoad] = useState<TrashLoad>({ kind: 'loading' })
  useEffect(() => {
    if (offline || !canWrite) return
    const abort = new AbortController()
    void request(studentTrashPath, userId, undefined, true, undefined, abort.signal)
      .then((response) => {
        const { students } = studentTrashSchema.parse(response)
        if (!abort.signal.aborted) setLoad({ kind: 'ready', students })
      })
      .catch(() => {
        if (!abort.signal.aborted) setLoad({ kind: 'error' })
      })
    return () => abort.abort()
  }, [offline, canWrite, userId, retry])

  const deletedLabel = ar ? 'تاريخ الحذف' : 'Date deleted'
  const actionsLabel = ar ? 'الإجراءات' : 'Actions'
  const removeFromList = (target: DeletedStudent) => {
    setLoad((current) =>
      current.kind === 'ready'
        ? {
            kind: 'ready',
            students: current.students.filter(
              (student) =>
                student.studentId !== target.studentId || student.deletedAt !== target.deletedAt,
            ),
          }
        : current,
    )
  }
  return (
    <>
      <WorkspacePageHeader
        title={ar ? 'الطلاب المحذوفون' : 'Deleted students'}
        parent={<WorkspaceBackButton {...back} />}
        actions={
          <button
            type="button"
            className="icon-button"
            aria-label={t('Refresh')}
            title={t('Refresh')}
            disabled={offline || !canWrite || load.kind === 'loading'}
            onClick={() => {
              setLoad({ kind: 'loading' })
              setRetry((current) => current + 1)
            }}
          >
            <RefreshCw size={20} aria-hidden="true" />
          </button>
        }
      />
      <section className="panel role-section">
        {offline ? (
          <p role="status">{connectionRequired}</p>
        ) : !canWrite ? (
          <p role="status">
            {ar ? 'تحتاج إلى صلاحية تعديل الطلاب.' : 'You need permission to edit students.'}
          </p>
        ) : load.kind === 'loading' ? (
          <p role="status">{ar ? 'جارٍ التحميل…' : 'Loading…'}</p>
        ) : load.kind === 'error' ? (
          <p role="alert">
            {ar ? 'تعذّر تحميل الطلاب المحذوفين.' : 'Could not load deleted students.'}
          </p>
        ) : !load.students.length ? (
          <p role="status">{ar ? 'لا يوجد طلاب محذوفون.' : 'No deleted students.'}</p>
        ) : (
          <table className="mobile-record-table role-table student-trash-table">
            <thead>
              <tr>
                <th scope="col">{t('Student')}</th>
                <th scope="col">{deletedLabel}</th>
                <th scope="col">{actionsLabel}</th>
              </tr>
            </thead>
            <tbody>
              {load.students.map((student) => {
                const { studentId, name, deletedAt, canPurge } = student
                return (
                  <tr key={`${studentId}:${deletedAt}`}>
                    <td data-label={t('Student')}>
                      <bdi>{name}</bdi>
                    </td>
                    <td data-label={deletedLabel}>
                      <time dateTime={deletedAt}>
                        {trashTime[language].format(new Date(deletedAt))}
                      </time>
                    </td>
                    <td data-label={actionsLabel}>
                      <div className="flex flex-wrap items-center gap-1">
                        <ConfirmStudentTrash
                          action={{ kind: 'restore', studentId, deletedAt }}
                          studentName={name}
                          changeTrash={changeTrash}
                          onConfirmed={() => removeFromList(student)}
                        />
                        <ConfirmStudentTrash
                          action={{ kind: 'purge', studentId, deletedAt, name }}
                          studentName={name}
                          disabled={!canPurge}
                          changeTrash={changeTrash}
                          onConfirmed={() => removeFromList(student)}
                        />
                        {!canPurge && (
                          <span className="muted text-sm">
                            {ar
                              ? 'يتعذّر الحذف النهائي لوجود سجل سابق أو بيانات مرتبطة.'
                              : 'Permanent deletion is unavailable because this student has history or linked records.'}
                          </span>
                        )}
                      </div>
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        )}
      </section>
    </>
  )
}
