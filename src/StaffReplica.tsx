import { useEffect, useState, type ReactNode } from 'react'
import type { NeonTeacher } from '../shared/neon'
import type { CachedAccess } from './offlineAccess'
import type { NotebookFocus } from './neon'
import { useLanguage } from './useLanguage'
import { useLedger } from './useLedger'
import { useQueryState } from './queryState'
import { useRosterPhotoIndex } from './rosterPhotos'
import { useStudentSearchSync } from './useStudentSearchLearning'
import { useWorkspaceToastManager } from './useWorkspaceToast'

import { openStaffChanges, StaffLedgerContext } from './staffReplicaContext'

export function StaffReplicaProvider({
  neon,
  cached,
  notebookView,
  catalogOnly,
  focus,
  children,
}: {
  neon: { userId: string; teacher: NeonTeacher }
  cached?: CachedAccess
  notebookView: boolean
  catalogOnly: boolean
  focus?: NotebookFocus
  children: ReactNode
}) {
  const [started, setStarted] = useState(notebookView)
  // Every notebook response includes the course catalog. Keep the current
  // attendance or roster scope while visiting sections that only need courses.
  const query = useQueryState()
  const current = {
    focus,
    implicitCourse:
      query.view === 'notebook' &&
      (query.courseParam === null ||
        (neon.teacher.role === 'teacher' && !query.course && focus?.kind === 'register')),
  }
  const [lastFocus, setLastFocus] = useState(current)
  const requested = !notebookView || (catalogOnly && started) ? lastFocus : current
  if (JSON.stringify(lastFocus) !== JSON.stringify(requested)) setLastFocus(requested)
  const ledger = useLedger(neon, cached?.offline ?? false, started || notebookView, requested)
  // Keep the roster index through inbox visits. Individual portraits still
  // require a visible row and an authorized request.
  const [showPhotos, setShowPhotos] = useState(false)
  const [photoRevision, setPhotoRevision] = useState(0)
  const roster = query.view === 'notebook' && query.tab === 'roster'
  if (query.view !== 'messages' && showPhotos !== roster) setShowPhotos(roster)
  const photoIds = useRosterPhotoIndex(
    'student',
    showPhotos && !cached && !ledger.offline && (ledger.snapshotTeacher ?? neon.teacher).canRead
      ? neon.userId
      : undefined,
    photoRevision,
  )
  useStudentSearchSync(neon.teacher.canRead ? neon.userId : '')
  const { language } = useLanguage()
  const { show, dismiss } = useWorkspaceToastManager()
  const hasOnlinePending =
    query.view !== 'changes' && !ledger.offline && ledger.offlinePendingCount > 0
  const needsReview = ledger.offlineNeedsReview
  useEffect(() => {
    if (!hasOnlinePending) return
    const id = 'staff-pending'
    const ar = language === 'ar'
    const showPending = () =>
      show({
        id,
        kind: 'warning',
        message: needsReview
          ? ar
            ? 'توجد تغييرات تحتاج إلى مراجعتك.'
            : 'Some changes need your review.'
          : ar
            ? 'حُفظت على جهازك. المزامنة قيد الانتظار.'
            : 'Saved on this device. Waiting to sync.',
        action: {
          label: needsReview
            ? ar
              ? 'مراجعة التغييرات'
              : 'Review changes'
            : ar
              ? 'تغييراتي'
              : 'My changes',
          onClick: openStaffChanges,
        },
      })
    if (needsReview) showPending()
    const timer = needsReview ? undefined : window.setTimeout(showPending, 1200)
    return () => {
      window.clearTimeout(timer)
      dismiss(id)
    }
  }, [hasOnlinePending, needsReview, language, show, dismiss])
  if (!started && (notebookView || ledger.notebookPendingCount > 0 || ledger.pending.length > 0))
    setStarted(true)
  useEffect(() => {
    if (cached?.offline && ledger.loaded && !ledger.offline) cached.reconnect()
  }, [cached, ledger.loaded, ledger.offline])
  return (
    <StaffLedgerContext.Provider
      value={{
        ...ledger,
        loaded: catalogOnly ? ledger.catalogReady : ledger.loaded,
        photoIds,
        refreshPhotos: () => setPhotoRevision((value) => value + 1),
      }}
    >
      {children}
    </StaffLedgerContext.Provider>
  )
}
