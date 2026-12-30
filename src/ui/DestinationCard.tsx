import type { LucideIcon } from 'lucide-react'
import type { ReactNode } from 'react'
import {
  DestinationLink,
  type DestinationHeadingLevel,
  type DestinationTarget,
} from './DestinationLink'
import type { LocalizedText } from './localized'

export type DestinationCardProps = DestinationTarget & {
  heading: LocalizedText
  headingLevel?: DestinationHeadingLevel
  value?: ReactNode
  description?: LocalizedText
  icon?: LucideIcon
  directionalIcon?: boolean
  iconSize?: number
  actions?: ReactNode
  children?: ReactNode
  className?: string
  surfaceClassName?: string
  actionsClassName?: string
}

export function DestinationCard({
  heading,
  headingLevel = 3,
  value,
  description,
  icon,
  directionalIcon,
  iconSize,
  actions,
  children,
  className,
  surfaceClassName,
  actionsClassName,
  ...target
}: DestinationCardProps) {
  return (
    <DestinationLink
      {...target}
      as="article"
      heading={heading}
      headingLevel={headingLevel}
      {...(icon !== undefined ? { icon } : {})}
      {...(directionalIcon !== undefined ? { directionalIcon } : {})}
      {...(iconSize !== undefined ? { iconSize } : {})}
      {...(actions !== undefined ? { actions } : {})}
      className={className ? `panel p-0 ${className}` : 'panel p-0'}
      surfaceClassName={surfaceClassName ? `p-5 sm:p-7 ${surfaceClassName}` : 'p-5 sm:p-7'}
      actionsClassName={actionsClassName ? `pe-4 ${actionsClassName}` : 'pe-4'}
      meta={
        <>
          {value !== undefined && <div className="mt-1 text-2xl font-semibold">{value}</div>}
          {description && <p className="muted mt-1">{description}</p>}
        </>
      }
    >
      {children}
    </DestinationLink>
  )
}
