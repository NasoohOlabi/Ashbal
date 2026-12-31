import {
  createContext,
  createElement,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react'
import { isStaleAccountRead, NeonRequestError, request } from './neon'
import {
  adminBoardReplica,
  parseRoleProjection,
  readRoleReplica,
  replicaScope,
  type RoleReplica,
  writeRoleReplica,
} from './roleReplica'
import { subscribeWorkspaceChanges } from './syncStream'
import { useWorkspaceEdits } from './useWorkspaceEdits'
import { projectBoard } from './workspaceProjection'

export function useRoleReplica<T>(
  definition: RoleReplica<T>,
  userId: string,
  accountId?: string,
  enabled: boolean | 'saved-only' = true,
) {
  const generation = replicaScope(definition, userId)?.generation
  const { delivery } = useWorkspaceEdits()
  const [snapshot, setSnapshot] = useState<{
    userId: string
    kind: string
    generation: string | undefined
    data: T
  } | null>(null)
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(true)
  const activeRefresh = useRef<(() => Promise<void>) | null>(null)
  const refresh = useCallback(() => activeRefresh.current?.(), [])

  useEffect(() => {
    if (!enabled) return
    let disposed = false
    let confirmed = false
    let flight: Promise<void> | null = null
    let trailing = false
    const stillCurrent = () =>
      !disposed && generation === replicaScope(definition, userId)?.generation
    if (generation)
      void readRoleReplica(definition, userId, generation)
        .then((data) => {
          if (data && !confirmed && stillCurrent())
            setSnapshot({ userId, kind: definition.kind, generation, data })
        })
        .catch(() => {})
    // Check an offline destination without fetching it on every student profile.
    if (enabled === 'saved-only')
      return () => {
        disposed = true
      }
    async function pull() {
      do {
        trailing = false
        try {
          const committed = delivery?.beginRead(
            definition.kind === adminBoardReplica.kind ? 'board' : definition.kind,
          )
          const value = await request(definition.path, userId)
          if (!stillCurrent()) return
          const id = replicaScope(definition, userId)?.account.id ?? accountId
          if (definition.matches && !id) throw new NeonRequestError(403)
          const data = parseRoleProjection(definition, value, id ?? '')
          confirmed = true
          if (generation)
            await writeRoleReplica(definition, userId, generation, data)
              .then((saved) => {
                if (saved) committed?.()
              })
              .catch(() => {})
          if (!stillCurrent()) return
          setSnapshot({ userId, kind: definition.kind, generation, data })
          setError('')
        } catch (cause) {
          if (!stillCurrent() || isStaleAccountRead(cause)) return
          if (cause instanceof NeonRequestError && (cause.status === 401 || cause.status === 403)) {
            confirmed = true
            setSnapshot(null)
          }
          setError(cause instanceof Error ? cause.message : new NeonRequestError(500).message)
        } finally {
          if (stillCurrent()) setLoading(false)
        }
      } while (trailing && stillCurrent())
    }
    function schedule() {
      if (flight) {
        trailing = true
        return flight
      }
      flight = pull().finally(() => {
        flight = null
      })
      return flight
    }
    activeRefresh.current = schedule
    const unsubscribeWrites = delivery?.onDelivered(schedule)
    const unsubscribe = subscribeWorkspaceChanges(userId, schedule, {
      skipLedger: definition.path === adminBoardReplica.path,
    })
    return () => {
      disposed = true
      activeRefresh.current = null
      unsubscribe()
      unsubscribeWrites?.()
    }
  }, [accountId, definition, delivery, enabled, generation, userId])

  const data =
    enabled &&
    snapshot?.userId === userId &&
    snapshot.kind === definition.kind &&
    snapshot.generation === generation
      ? snapshot.data
      : null
  return {
    data,
    error,
    loading: enabled === true && !data && loading,
    initialReadPending: loading,
    refresh,
  }
}

type AdminBoardReplica = ReturnType<
  typeof useRoleReplica<ReturnType<typeof adminBoardReplica.schema.parse>>
>
const AdminReplicaContext = createContext<AdminBoardReplica | null>(null)

export function AdminReplicaProvider({
  userId,
  children,
}: {
  userId: string
  children: ReactNode
}) {
  const board = useRoleReplica(adminBoardReplica, userId)
  const { entries } = useWorkspaceEdits()
  const data = useMemo(() => projectBoard(board.data, entries), [board.data, entries])
  return createElement(AdminReplicaContext.Provider, { value: { ...board, data } }, children)
}

export function useAdminBoardReplica() {
  const board = useContext(AdminReplicaContext)
  if (!board) throw new Error('AdminReplicaProvider is required for the admin board.')
  return board
}
