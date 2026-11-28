import './course-sections.css'
import { DirectionProvider } from '@base-ui/react/direction-provider'
import { NavigationMenu } from '@base-ui/react/navigation-menu'
import { Tabs } from '@base-ui/react/tabs'
import type { MouseEvent, ReactNode } from 'react'

export const workspaceSectionsClassName = 'workspace-sections'

export function WorkspaceSectionTabList({
  children,
  label,
}: {
  children: ReactNode
  label: string
}) {
  return (
    <Tabs.List
      className={`${workspaceSectionsClassName} w-full`}
      data-variant="line"
      aria-label={label}
    >
      {children}
    </Tabs.List>
  )
}

export function WorkspaceSections({
  children,
  label,
  className = '',
}: {
  children: ReactNode
  label: string
  className?: string
}) {
  return (
    <nav aria-label={label} className={`${workspaceSectionsClassName} ${className}`}>
      {children}
    </nav>
  )
}

type SectionLink = {
  id: string
  label: ReactNode
  accessible?: string
  href: string
  navigate: () => void
}

export function WorkspaceSectionLinks({
  sections,
  current,
  label,
  ar,
  menu = false,
  className = '',
}: {
  sections: SectionLink[]
  current: string
  label: string
  ar: boolean
  menu?: boolean
  className?: string
}) {
  function click(event: MouseEvent<HTMLAnchorElement>, section: SectionLink) {
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey)
      return
    event.preventDefault()
    section.navigate()
  }
  if (menu)
    return (
      <DirectionProvider direction={ar ? 'rtl' : 'ltr'}>
        <NavigationMenu.Root aria-label={label}>
          <NavigationMenu.List className={`${workspaceSectionsClassName} ${className}`}>
            {sections.map((section) => (
              <NavigationMenu.Item key={section.id}>
                <NavigationMenu.Link
                  active={current === section.id}
                  aria-current={current === section.id ? 'page' : undefined}
                  aria-label={section.accessible}
                  href={section.href}
                  onClick={(event) => click(event, section)}
                >
                  {section.label}
                </NavigationMenu.Link>
              </NavigationMenu.Item>
            ))}
          </NavigationMenu.List>
        </NavigationMenu.Root>
      </DirectionProvider>
    )
  return (
    <WorkspaceSections label={label} className={className}>
      {sections.map((section) => (
        <a
          key={section.id}
          aria-label={section.accessible}
          aria-current={current === section.id ? 'page' : undefined}
          href={section.href}
          onClick={(event) => click(event, section)}
        >
          {section.label}
        </a>
      ))}
    </WorkspaceSections>
  )
}
