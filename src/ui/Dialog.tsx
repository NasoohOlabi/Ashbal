import { Dialog as BaseDialog } from '@base-ui/react/dialog'
import { X } from 'lucide-react'
import type { ReactNode } from 'react'
import { useLanguage } from '../useLanguage'
import { IconButton } from './IconButton'
import type { LocalizedText } from './localized'

export type DialogProps = {
  open: boolean
  onOpenChange: (open: boolean) => void
  title: LocalizedText
  closeLabel: LocalizedText
  description?: LocalizedText
  children: ReactNode
  footer?: ReactNode
  className?: string
  dir?: 'ltr' | 'rtl'
}

export function Dialog({
  open,
  onOpenChange,
  title,
  closeLabel,
  description,
  children,
  footer,
  className,
  dir,
}: DialogProps) {
  const { language } = useLanguage()
  const direction = dir ?? (language === 'ar' ? 'rtl' : 'ltr')
  return (
    <BaseDialog.Root open={open} onOpenChange={(next) => onOpenChange(next)}>
      <BaseDialog.Portal>
        <BaseDialog.Backdrop className="fixed inset-0 z-40 bg-black/50" />
        <BaseDialog.Popup
          dir={direction}
          className={
            className
              ? `panel fixed inset-0 z-50 m-auto h-fit max-h-[90svh] w-[min(32rem,calc(100vw-2rem))] overflow-y-auto ${className}`
              : 'panel fixed inset-0 z-50 m-auto h-fit max-h-[90svh] w-[min(32rem,calc(100vw-2rem))] overflow-y-auto'
          }
        >
          <div className="flex items-start justify-between gap-3">
            <BaseDialog.Title className="text-lg font-semibold">{title}</BaseDialog.Title>
            <BaseDialog.Close render={<IconButton icon={X} label={closeLabel} size={18} />} />
          </div>
          {description && (
            <BaseDialog.Description className="muted mt-1">{description}</BaseDialog.Description>
          )}
          <div className="mt-3">{children}</div>
          {footer && <div className="mt-4 flex flex-wrap justify-end gap-2">{footer}</div>}
        </BaseDialog.Popup>
      </BaseDialog.Portal>
    </BaseDialog.Root>
  )
}
