import type { LucideIcon } from 'lucide-react'
import type { ComponentPropsWithRef } from 'react'
import type { LocalizedText } from './localized'

export type IconButtonProps = Omit<
  ComponentPropsWithRef<'button'>,
  'aria-label' | 'children' | 'title' | 'type'
> & {
  label: LocalizedText
  icon: LucideIcon
  directional?: boolean
  size?: number
  children?: never
}

export function IconButton({
  label,
  icon: Icon,
  directional = false,
  size = 20,
  className,
  ...props
}: IconButtonProps) {
  return (
    <button
      {...props}
      type="button"
      className={className ? `icon-button ${className}` : 'icon-button'}
      aria-label={label}
      title={label}
    >
      <Icon
        className={directional ? 'icon-directional' : undefined}
        size={size}
        aria-hidden="true"
        focusable="false"
      />
    </button>
  )
}
