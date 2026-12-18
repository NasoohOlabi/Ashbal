import { useEffect, useState, type ReactNode } from 'react'
import type { NeonTeacher } from '../shared/neon'
import type { CachedAccess } from './offlineAccess'
import type { NotebookFocus } from './neon'
import { useLanguage } from './useLanguage'
import { useLedger } from './useLedger'
import { useStudentSearchSync } from './useStudentSearchLearning'
import { useWorkspaceToastManager } from './useWorkspaceToast'

import { openStaffChanges, StaffLedgerContext } from './staffReplicaContext'

export function StaffReplicaProvider({
  neon,
  cached,
  notebookView,
  focus,
  children,
}: {
  neon: { userId: string; teacher: NeonTeacher }
  cached?: CachedAccess
  notebookView: boolean
  focus?: NotebookFocus
  children: ReactNode
}) {
  const [started, setStarted] = useState(notebookView)
  // Screens without notebook data should neither start a read nor change its scope.
  const [lastFocus, setLastFocus] = useState(focus)
  if (notebookView && JSON.stringify(lastFocus) !== JSON.stringify(focus)) setLastFocus(focus)
  const ledger = useLedger(
    neon,
    cached?.offline ?? false,
    started || notebookView,
    notebookView ? focus : lastFocus,
  )
  useStudentSearchSync(neon.teacher.canRead ? neon.userId : '')
  const { language } = useLanguage()
  const { show, dismiss } = useWorkspaceToastManager()
  const hasOnlinePending = !ledger.offline && ledger.offlinePendingCount > 0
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
  if (!started && (notebookView || ledger.offlinePendingCount > 0 || ledger.pending.length > 0))
    setStarted(true)
  useEffect(() => {
    if (cached?.offline && ledger.loaded && !ledger.offline) cached.reconnect()
  }, [cached, ledger.loaded, ledger.offline])
  return <StaffLedgerContext.Provider value={ledger}>{children}</StaffLedgerContext.Provider>
}
