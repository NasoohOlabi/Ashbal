import type { LucideIcon } from 'lucide-react'
import type { ComponentPropsWithRef } from 'react'
import type { LocalizedText } from './localized'

export type ButtonVariant = 'primary' | 'secondary' | 'danger'

export type ButtonProps = Omit<ComponentPropsWithRef<'button'>, 'children' | 'type'> & {
  variant: ButtonVariant
  label: LocalizedText
  type?: 'button' | 'submit' | 'reset'
  icon?: LucideIcon
  directionalIcon?: boolean
  iconSize?: number
  children?: never
}

const variantClasses: Record<ButtonVariant, string> = {
  primary: 'primary',
  secondary: 'secondary',
  danger: 'secondary text-red-700 border-red-300 hover:bg-red-50',
}

export function Button({
  variant,
  label,
  type = 'button',
  icon: Icon,
  directionalIcon = false,
  iconSize = 18,
  className,
  ...props
}: ButtonProps) {
  const baseClass = Icon
    ? `${variantClasses[variant]} inline-flex items-center justify-center gap-2`
    : variantClasses[variant]
  return (
    <button
      {...props}
      type={type}
      data-variant={variant}
      className={className ? `${baseClass} ${className}` : baseClass}
    >
      {Icon && (
        <Icon
          className={directionalIcon ? 'icon-directional' : undefined}
          size={iconSize}
          aria-hidden="true"
          focusable="false"
        />
      )}
      <span>{label}</span>
    </button>
  )
}
