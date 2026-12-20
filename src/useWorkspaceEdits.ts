import {
  createContext,
  createElement,
  useContext,
  useEffect,
  useMemo,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from 'react'
import { WorkspaceLoading } from './WorkspaceLoading'
import { useLanguage } from './useLanguage'
import { localGrant } from './offlineAccess'
import { WorkspaceDelivery } from './workspaceDelivery'
import { emptyJournal } from './workspaceJournal'

const Context = createContext<WorkspaceDelivery | null>(null)
const noSubscription = () => () => {}
const noJournal = () => emptyJournal

export function WorkspaceEditsProvider({
  userId,
  children,
}: {
  userId: string
  children: ReactNode
}) {
  const { t } = useLanguage()
  const grant = localGrant(userId)
  const generation = grant?.account.canWrite ? grant.generation : undefined
  const delivery = useMemo(
    () => (generation ? new WorkspaceDelivery({ userId, generation }) : null),
    [generation, userId],
  )
  const [ready, setReady] = useState<WorkspaceDelivery | null>(null)
  useEffect(() => delivery?.start(() => setReady(delivery)), [delivery])
  // Restore this grant's edits before mounting forms, unless storage is unavailable.
  if (delivery && delivery !== ready)
    return createElement(WorkspaceLoading, { message: t('Loading your session…') })
  return createElement(Context.Provider, { value: delivery }, children)
}

export function useWorkspaceEdits() {
  const delivery = useContext(Context)
  const { entries, unreadable: journalUnreadable = false } = useSyncExternalStore(
    delivery?.subscribe ?? noSubscription,
    delivery?.snapshot ?? noJournal,
  )
  const changes = useMemo(() => entries.filter((item) => item.state !== 'accepted'), [entries])
  return { delivery, entries, changes, journalUnreadable }
}
