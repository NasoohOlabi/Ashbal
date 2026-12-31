import { Tabs } from '@base-ui/react/tabs'
import { WorkspaceSectionTabList } from './WorkspaceSections'
import { pointsTabs } from './pointsTabs'

export function PointsTabList({ ar, label }: { ar: boolean; label: string }) {
  return (
    <WorkspaceSectionTabList label={label}>
      {pointsTabs.map((tab) => {
        const name = ar ? tab.ar : tab.en
        const short = 'shortEn' in tab && (ar ? tab.shortAr : tab.shortEn)
        return (
          <Tabs.Tab key={tab.value} value={tab.value} aria-label={name}>
            {short ? (
              <>
                <span className="max-[481px]:hidden">{name}</span>
                <span className="min-[481px]:hidden">{short}</span>
              </>
            ) : (
              name
            )}
          </Tabs.Tab>
        )
      })}
    </WorkspaceSectionTabList>
  )
}
