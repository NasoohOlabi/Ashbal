import type { LucideIcon } from 'lucide-react'
import { useId, type MouseEvent, type ReactNode } from 'react'
import type { LocalizedText } from './localized'

export type DestinationTarget =
  | {
      href: string
      onNavigate?: (event: MouseEvent<HTMLAnchorElement>) => void
      unavailable?: boolean
    }
  | {
      href?: undefined
      onNavigate: () => void
      unavailable?: boolean
    }
  | {
      unavailable: true
      href?: never
      onNavigate?: never
    }

export type DestinationHeadingLevel = 2 | 3 | 4

export type DestinationLinkProps = DestinationTarget & {
  heading: LocalizedText
  headingLevel?: DestinationHeadingLevel
  icon?: LucideIcon
  directionalIcon?: boolean
  iconSize?: number
  meta?: ReactNode
  children?: ReactNode
  actions?: ReactNode
  as?: 'div' | 'article' | 'li'
  className?: string
  surfaceClassName?: string
  actionsClassName?: string
}

function DestinationHeading({
  id,
  level,
  heading,
}: {
  id: string
  level?: DestinationHeadingLevel | undefined
  heading: LocalizedText
}) {
  switch (level) {
    case 2:
      return <h2 id={id}>{heading}</h2>
    case 3:
      return <h3 id={id}>{heading}</h3>
    case 4:
      return <h4 id={id}>{heading}</h4>
    default:
      return <span id={id}>{heading}</span>
  }
}

export function DestinationLink({
  heading,
  headingLevel,
  icon: Icon,
  directionalIcon = false,
  iconSize = 20,
  meta,
  children,
  actions,
  as: Container = 'div',
  className,
  surfaceClassName,
  actionsClassName,
  unavailable,
  href,
  onNavigate,
}: DestinationLinkProps) {
  const headingId = useId()
  const content = (
    <>
      {Icon && (
        <Icon
          className={directionalIcon ? 'icon-directional shrink-0' : 'shrink-0'}
          size={iconSize}
          aria-hidden="true"
          focusable="false"
        />
      )}
      <span className="min-w-0 flex-1">
        <DestinationHeading id={headingId} level={headingLevel} heading={heading} />
        {meta}
        {children}
      </span>
    </>
  )

  const interactiveClass = surfaceClassName
    ? `flex min-h-11 w-full items-center gap-3 text-start ${surfaceClassName}`
    : 'flex min-h-11 w-full items-center gap-3 text-start'

  const surface = unavailable ? (
    <div className={interactiveClass} data-unavailable="true">
      {content}
    </div>
  ) : href !== undefined ? (
    <a
      href={href}
      aria-labelledby={headingId}
      className={`${interactiveClass} no-underline`}
      onClick={onNavigate}
    >
      {content}
    </a>
  ) : (
    <button
      type="button"
      aria-labelledby={headingId}
      className={`${interactiveClass} border-0 bg-transparent p-0`}
      onClick={onNavigate}
    >
      {content}
    </button>
  )

  return (
    <Container
      className={
        className
          ? `flex items-center justify-between gap-2 ${className}`
          : 'flex items-center justify-between gap-2'
      }
    >
      {surface}
      {actions ? (
        <div
          className={
            actionsClassName
              ? `flex shrink-0 items-center gap-1 ${actionsClassName}`
              : 'flex shrink-0 items-center gap-1'
          }
        >
          {actions}
        </div>
      ) : null}
    </Container>
  )
}
