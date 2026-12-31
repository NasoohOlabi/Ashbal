import { WorkspaceEditList } from './WorkspaceEditList'
import { useWorkspaceEdits } from './useWorkspaceEdits'
import { WorkspaceBackButton } from './WorkspaceBackButton'
import { RefreshCw } from 'lucide-react'
import { useCallback, useEffect, useRef, useState } from 'react'
import { useLanguage } from './useLanguage'
import type { ProfileField } from '../shared/offlineStudent'
import {
  subscribeOfflineQueue,
  attendanceKey,
  getOfflineSnapshot,
  getSavedViews,
  listPendingAttendance,
  listPendingStudent,
  resolveStudentConflict,
  resolveStudentDuplicate,
  snapshotKey,
  studentOperationId,
  type PendingStudent,
  resolveAttendanceConflict,
  type PendingAttendance,
} from './offlineAttendanceStore'
import type { WorkspaceBack } from './WorkspaceNavigation'
import { queueLease } from './offlineQueueOwner'
import { StudentDuplicateWarning } from './StudentDuplicateWarning'
import { hasActiveDuplicate, studentNameErrorMessage } from './studentNameErrors'

const profileFieldLabels: Record<ProfileField, [string, string]> = {
  firstName: ['first name', 'الاسم الأول'],
  lastName: ['last name', 'اسم العائلة'],
  whatsapp: ['phone', 'الهاتف'],
  location: ['location', 'المنطقة'],
  birthYear: ['birth year', 'سنة الميلاد'],
  personalPhone: ['personal phone', 'الهاتف الشخصي'],
  fatherPhone: ["father's phone", 'هاتف الأب'],
  motherPhone: ["mother's phone", 'هاتف الأم'],
  otherPhone: ['other phone', 'هاتف آخر'],
  otherPhoneLabel: ['other phone label', 'تسمية الهاتف الآخر'],
  unspecifiedPhone: ['unspecified phone', 'هاتف غير محدد'],
}

export function OfflineAttendance({
  userId,
  back,
  syncChanges,
  syncing,
  offline,
}: {
  userId: string
  back: WorkspaceBack
  syncChanges: (retryBlocked?: boolean) => Promise<boolean>
  syncing: boolean
  offline: boolean
}) {
  const { language, t } = useLanguage()
  const ar = language === 'ar'
  const { delivery, changes, journalUnreadable } = useWorkspaceEdits()
  const [pending, setPending] = useState<PendingAttendance[]>([])
  const [names, setNames] = useState(new Map<string, string>())
  const [studentPending, setStudentPending] = useState<PendingStudent[]>([])
  const [error, setError] = useState('')
  const reviewHeading = useRef<HTMLHeadingElement>(null)
  const [leaseExpired, setLeaseExpired] = useState(false)
  const [loaded, setLoaded] = useState(false)
  const [queueUnreadable, setUnreadable] = useState(false)
  const unreadable = queueUnreadable || journalUnreadable
  const revision = useRef(0)
  const refresh = useCallback(async () => {
    const lease = queueLease(userId)
    if (!lease) {
      setLeaseExpired(true)
      return
    }
    const current = ++revision.current
    const key = snapshotKey(userId)
    const [views, marks, students] = await Promise.all([
      getSavedViews(userId, key),
      listPendingAttendance(userId),
      listPendingStudent(userId),
    ])
    const snapshot = views ? null : await getOfflineSnapshot(userId, key)
    if (current !== revision.current) return
    if (!lease.current() || snapshotKey(userId) !== key) {
      setLeaseExpired(true)
      return
    }
    setNames(
      views
        ? new Map(
            views.catalog.students
              .filter(({ active }) => active)
              .map(({ studentId, name }) => [studentId, name]),
          )
        : new Map(snapshot?.students.map(({ id, name }) => [id, name])),
    )
    setPending(marks)
    setStudentPending(students)
    setUnreadable(false)
    setLoaded(true)
  }, [userId])
  const readQueue = useCallback(() => {
    void refresh().catch(() => setUnreadable(true))
  }, [refresh])
  useEffect(() => {
    const lease = queueLease(userId)
    queueMicrotask(readQueue)
    const unsubscribe = subscribeOfflineQueue(readQueue)
    const timer = window.setInterval(() => {
      if (!lease?.current()) setLeaseExpired(true)
    }, 1000)
    return () => {
      revision.current += 1
      unsubscribe()
      window.clearInterval(timer)
    }
  }, [readQueue, userId])
  useEffect(() => {
    reviewHeading.current?.focus({ preventScroll: true })
  }, [])
  const sync = async (retryBlocked = false) => {
    if (offline || syncing) return
    await delivery?.flush()
    const connected =
      (await syncChanges(retryBlocked)) &&
      !delivery?.snapshot().entries.some((entry) => entry.state === 'pending')
    if (connected) {
      readQueue()
      setError('')
    } else {
      setError(
        ar
          ? 'تعذّر تأكيد المزامنة. تحقّق من الاتصال وأعد المحاولة.'
          : 'Could not confirm sync. Check your connection and try again.',
      )
    }
  }
  const reviewCount = changes.filter((item) => item.state === 'review').length
  const pendingCount = pending.length + studentPending.length + changes.length - reviewCount
  const summary = [
    pendingCount > 0 && `${pendingCount} ${ar ? 'بانتظار المزامنة' : 'pending sync'}`,
    reviewCount > 0 && `${reviewCount} ${ar ? 'بحاجة إلى مراجعة' : 'for review'}`,
  ]
    .filter(Boolean)
    .join(' · ')
  if (leaseExpired)
    return (
      <section className="max-w-4xl space-y-4">
        <p role="alert">
          {ar
            ? '\u0627\u0646\u062a\u0647\u062a \u0635\u0644\u0627\u062d\u064a\u0629 \u0627\u0644\u0648\u0635\u0648\u0644'
            : 'Offline access expired. Connect and sign in again.'}
        </p>
        <WorkspaceBackButton label={back.label} onClick={back.onClick} />
      </section>
    )
  const changeStatus = (
    kind?: 'conflict' | 'duplicate' | 'id_conflict' | 'forbidden' | 'saved' | 'unchanged',
  ) => {
    switch (kind) {
      case 'conflict':
      case 'duplicate':
        return ar ? 'تعارض — يلزم المراجعة' : 'Conflict — review required'
      case 'id_conflict':
        return ar ? 'يلزم مراجعة المسؤول' : 'Needs administrator review'
      case 'forbidden':
        return ar
          ? 'متوقف — حاول المزامنة عند استعادة الصلاحية'
          : 'Blocked — retry when access returns'
      default:
        return ar ? 'بانتظار المزامنة' : 'Pending sync'
    }
  }
  return (
    <section className="max-w-4xl space-y-4">
      <header className="workspace-welcome flex-wrap">
        <div className="space-y-1">
          <h1 ref={reviewHeading} tabIndex={-1}>
            {ar ? '\u062a\u063a\u064a\u064a\u0631\u0627\u062a\u064a' : 'My changes'}
          </h1>
          <p role="status" className="muted">
            {!loaded && !unreadable ? t('Loading records\u2026') : summary}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          {pendingCount > 0 && (
            <button
              className="primary"
              disabled={syncing || offline}
              onClick={() => void sync(true)}
            >
              {ar ? '\u0645\u0632\u0627\u0645\u0646\u0629 \u0627\u0644\u0622\u0646' : 'Sync now'}
            </button>
          )}
          <WorkspaceBackButton label={back.label} onClick={back.onClick} />
        </div>
      </header>
      {unreadable && (
        <div className="flex items-center gap-2">
          <p role="alert">
            {ar
              ? 'تعذّرت قراءة التغييرات المحفوظة على هذا الجهاز.'
              : 'Could not read saved changes on this device.'}
          </p>
          <button
            type="button"
            className="icon-button"
            aria-label={t('Try again')}
            title={t('Try again')}
            onClick={() => {
              if (journalUnreadable) void delivery?.retryRead?.()
              readQueue()
            }}
          >
            <RefreshCw size={20} aria-hidden="true" />
          </button>
        </div>
      )}
      {error && <p role="alert">{error}</p>}
      {loaded && !unreadable && pendingCount === 0 && reviewCount === 0 && (
        <p role="status" className="panel">
          {ar ? 'لا توجد تغييرات بانتظار المزامنة.' : 'No changes waiting to sync.'}
        </p>
      )}
      {changes.length > 0 && <WorkspaceEditList onError={setError} />}
      {(pending.length > 0 || studentPending.length > 0) && (
        <section className="space-y-2" aria-label={ar ? 'التغييرات المنتظرة' : 'Pending changes'}>
          {pending.map((item) => (
            <div key={item.event.id} className="panel space-y-3">
              <p className="font-semibold">
                <bdi>
                  {names.get(item.event.payload.studentId) ??
                    (ar ? 'طالب غير متاح' : 'Student unavailable')}
                </bdi>
              </p>
              <p className="muted">
                {t('Attendance')} · <bdi>{item.event.payload.date}</bdi> ·{' '}
                {changeStatus(item.outcome?.kind)}
                {item.outcome?.kind !== 'conflict' && (
                  <> · {t(item.event.payload.status ?? 'Not marked')}</>
                )}
              </p>
              {item.outcome?.kind === 'conflict' && (
                <div className="flex flex-wrap gap-2">
                  <p className="basis-full">
                    {ar
                      ? '\u0627\u0644\u0639\u0644\u0627\u0645\u0629 \u0627\u0644\u0645\u062d\u0641\u0648\u0638\u0629'
                      : 'Saved mark'}
                    :{' '}
                    {item.outcome.current?.status
                      ? t(item.outcome.current.status)
                      : t('Not marked')}{' '}
                    - {ar ? '\u0639\u0644\u0627\u0645\u062a\u064a' : 'My mark'}:{' '}
                    {t(
                      pending.findLast(
                        (candidate) => attendanceKey(candidate) === attendanceKey(item),
                      )?.event.payload.status ?? 'Not marked',
                    )}
                  </p>
                  <button
                    className="secondary"
                    onClick={() =>
                      void resolveAttendanceConflict(userId, item.event.id, 'server')
                        .then(refresh)
                        .catch(() => setError('Could not resolve conflict.'))
                    }
                  >
                    {ar
                      ? '\u0627\u0644\u0627\u062d\u062a\u0641\u0627\u0638 \u0628\u0639\u0644\u0627\u0645\u0629 \u0627\u0644\u062e\u0627\u062f\u0645'
                      : 'Keep saved mark'}
                  </button>
                  <button
                    className="secondary"
                    onClick={() =>
                      void resolveAttendanceConflict(userId, item.event.id, 'local')
                        .then(async () => {
                          await refresh()
                          await sync()
                        })
                        .catch(() => setError('Could not resolve conflict.'))
                    }
                  >
                    {ar
                      ? '\u0627\u0633\u062a\u062e\u062f\u0627\u0645 \u0639\u0644\u0627\u0645\u062a\u064a'
                      : 'Use my mark'}
                  </button>
                </div>
              )}
            </div>
          ))}
          {studentPending.map((item) => {
            const operation = item.operation
            const id = studentOperationId(operation)
            const student =
              operation.kind === 'note' ? operation.event.payload.studentId : operation.studentId
            const latestContact = studentPending.findLast(
              ({ operation }) => operation.kind === 'contact' && operation.studentId === student,
            )?.operation
            const duplicate = item.outcome?.kind === 'duplicate' ? item.outcome.issue : undefined
            const conflict = item.outcome?.kind === 'conflict' ? item.outcome : undefined
            const resolveDuplicate = (choice: 'confirm' | 'discard') =>
              void resolveStudentDuplicate(userId, id, choice)
                .then(async () => {
                  await refresh()
                  await sync()
                })
                .catch(() => setError(ar ? 'تعذّر حل التعارض.' : 'Could not resolve conflict.'))
            return (
              <div key={id} className="panel space-y-3">
                <p className="font-semibold">
                  <bdi>{names.get(student) ?? (ar ? 'طالب غير متاح' : 'Student unavailable')}</bdi>
                </p>
                {duplicate && (
                  <>
                    <p>{studentNameErrorMessage(duplicate.error, ar)}</p>
                    <StudentDuplicateWarning
                      candidates={duplicate.duplicateCandidates ?? []}
                      confirm={
                        hasActiveDuplicate(duplicate)
                          ? () => resolveDuplicate('confirm')
                          : undefined
                      }
                      disabled={syncing}
                      rename
                    />
                    <button
                      className="secondary"
                      disabled={syncing}
                      onClick={() => resolveDuplicate('discard')}
                    >
                      {ar ? 'تجاهل التعديل' : 'Discard edit'}
                    </button>
                  </>
                )}
                <p className="muted">
                  {operation.kind === 'note'
                    ? ar
                      ? 'ملاحظة'
                      : 'Note'
                    : operation.kind === 'contact'
                      ? ar
                        ? 'هاتف'
                        : 'Phone'
                      : ar
                        ? 'معلومات الطالب'
                        : 'Student information'}{' '}
                  · {changeStatus(item.outcome?.kind)}
                </p>
                {operation.kind === 'profile-v1' &&
                  conflict?.profileConflicts?.map((field) => {
                    const [en, arabic] = profileFieldLabels[field]
                    const label = ar ? arabic : en
                    return (
                      <div key={field} className="flex flex-wrap gap-2">
                        <p className="basis-full">
                          {ar ? `${label} المحفوظ` : `Saved ${label}`}:{' '}
                          <bdi>{conflict.profile?.[field] ?? '—'}</bdi> ·{' '}
                          {ar ? `${label} الذي أدخلته` : `Your ${label}`}:{' '}
                          <bdi>{operation.changes[field] ?? '—'}</bdi>
                        </p>
                        <button
                          className="secondary"
                          onClick={() =>
                            void resolveStudentConflict(userId, id, 'server', field)
                              .then(async () => {
                                await refresh()
                                await sync()
                              })
                              .catch(() =>
                                setError(ar ? 'تعذّر حل التعارض.' : 'Could not resolve conflict.'),
                              )
                          }
                        >
                          {ar ? `الاحتفاظ بالقيمة المحفوظة لحقل ${label}` : `Keep saved ${label}`}
                        </button>
                        <button
                          className="secondary"
                          onClick={() =>
                            void resolveStudentConflict(userId, id, 'local', field)
                              .then(async () => {
                                await refresh()
                                await sync()
                              })
                              .catch(() =>
                                setError(ar ? 'تعذّر حل التعارض.' : 'Could not resolve conflict.'),
                              )
                          }
                        >
                          {ar ? `استخدام القيمة التي أدخلتها لحقل ${label}` : `Use my ${label}`}
                        </button>
                      </div>
                    )
                  })}
                {item.outcome?.kind === 'conflict' && operation.kind === 'contact' && (
                  <div className="flex flex-wrap gap-2">
                    <p className="basis-full">
                      {ar ? 'الهاتف المحفوظ' : 'Saved phone'}:{' '}
                      <bdi>{item.outcome.currentWhatsapp ?? '-'}</bdi> ·{' '}
                      {ar ? 'هاتفي' : 'Your phone'}:{' '}
                      <bdi>
                        {(latestContact?.kind === 'contact'
                          ? latestContact.whatsapp
                          : operation.whatsapp) ?? '-'}
                      </bdi>
                    </p>
                    <button
                      className="secondary"
                      onClick={() =>
                        void resolveStudentConflict(userId, id, 'server')
                          .then(refresh)
                          .catch(() => setError('Could not resolve conflict.'))
                      }
                    >
                      {ar ? 'استخدام المحفوظ' : 'Keep saved phone'}
                    </button>
                    <button
                      className="secondary"
                      onClick={() =>
                        void resolveStudentConflict(userId, id, 'local')
                          .then(async () => {
                            await refresh()
                            await sync()
                          })
                          .catch(() => setError('Could not resolve conflict.'))
                      }
                    >
                      {ar ? 'استخدام هاتفي' : 'Use my phone'}
                    </button>
                  </div>
                )}
              </div>
            )
          })}
        </section>
      )}
    </section>
  )
}
