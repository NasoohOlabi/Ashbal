import { createContext, useContext } from 'react'

export type ToastRequest = {
  message: string
  kind: 'info' | 'warning' | 'error' | 'success'
  id?: string
}

export type ShowToast = (request: ToastRequest) => void

export const WorkspaceToastContext = createContext<ShowToast>(() => {})

export function useWorkspaceToast() {
  return useContext(WorkspaceToastContext)
}
