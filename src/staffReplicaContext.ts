import { createContext, useContext } from 'react'
import { openChildView } from './queryState'
import type { useLedger } from './useLedger'

type StaffReplica = ReturnType<typeof useLedger> & {
  photoIds?: Set<string>
  refreshPhotos: () => void
}
export const StaffLedgerContext = createContext<StaffReplica | null>(null)

export function useStaffReplica() {
  const ledger = useContext(StaffLedgerContext)
  if (!ledger) throw new Error('StaffReplicaProvider is required for the notebook.')
  return ledger
}

export function openStaffChanges() {
  openChildView({ view: 'changes' })
}
