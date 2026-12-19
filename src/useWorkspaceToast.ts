import { createContext, useContext } from 'react'

export type ToastRequest = {
  message: string
  kind: 'info' | 'warning' | 'error' | 'success'
  id?: string
  maxDuration?: number
  action?: { label: string; onClick: () => void }
}

export type ShowToast = (request: ToastRequest) => void

export const WorkspaceToastContext = createContext<{
  show: ShowToast
  dismiss: (id: string) => void
}>({
  show: () => {},
  dismiss: () => {},
})

export function useWorkspaceToastManager() {
  return useContext(WorkspaceToastContext)
}

export function useWorkspaceToast() {
  return useWorkspaceToastManager().show
}
