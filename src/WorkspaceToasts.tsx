import { Toast } from '@base-ui/react/toast'
import { X } from 'lucide-react'
import { useCallback, useRef, type ReactNode } from 'react'
import { useLanguage } from './useLanguage'
import { WorkspaceToastContext, type ShowToast } from './useWorkspaceToast'
import './workspace-toasts.css'

export function WorkspaceToastProvider({ children }: { children: ReactNode }) {
  return (
    <Toast.Provider limit={3} timeout={6000}>
      <WorkspaceToastContent>{children}</WorkspaceToastContent>
    </Toast.Provider>
  )
}

function WorkspaceToastContent({ children }: { children: ReactNode }) {
  const { language } = useLanguage()
  const { toasts, add } = Toast.useToastManager()
  const recent = useRef(new Map<string, number>())
  const showToast = useCallback<ShowToast>(
    ({ message, kind, id }) => {
      const key = JSON.stringify([id, kind, message])
      const now = Date.now()
      for (const [entry, emittedAt] of recent.current) {
        if (now - emittedAt >= 800) recent.current.delete(entry)
      }
      if (recent.current.has(key)) return
      recent.current.set(key, now)
      add({
        id: id ?? key,
        description: message,
        type: kind,
        priority: 'low',
        onClose() {
          recent.current.delete(key)
        },
      })
    },
    [add],
  )
  const closeLabel = language === 'ar' ? 'إغلاق الإشعار' : 'Close notification'
  const errorLabel = language === 'ar' ? 'خطأ: ' : 'Error: '

  return (
    <WorkspaceToastContext.Provider value={showToast}>
      {children}
      <Toast.Portal>
        <Toast.Viewport className="workspace-toasts" dir={language === 'ar' ? 'rtl' : 'ltr'}>
          {toasts.map((toast) => (
            <Toast.Root
              className="workspace-toast"
              key={toast.id}
              toast={toast}
              swipeDirection={language === 'ar' ? ['down', 'left'] : ['down', 'right']}
              data-workspace-toast
              data-kind={toast.type}
            >
              <Toast.Content className="workspace-toast-content">
                <Toast.Description className="workspace-toast-message">
                  {toast.type === 'error' && (
                    <span className="workspace-toast-sr-only">{errorLabel}</span>
                  )}
                  {toast.description}
                </Toast.Description>
                <Toast.Close
                  className="workspace-toast-close"
                  aria-label={closeLabel}
                  title={closeLabel}
                >
                  <X size={18} aria-hidden="true" />
                </Toast.Close>
              </Toast.Content>
            </Toast.Root>
          ))}
        </Toast.Viewport>
      </Toast.Portal>
    </WorkspaceToastContext.Provider>
  )
}
