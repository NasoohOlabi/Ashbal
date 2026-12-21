import { DirectionProvider } from '@base-ui/react/direction-provider'
import { Tabs } from '@base-ui/react/tabs'
import { PointsRecords } from './PointsRecords'
import { pointsTabs } from './pointsTabs'
import { setQuery, useQueryState } from './queryState'
import { useLanguage } from './useLanguage'
import { WorkspacePageHeader } from './WorkspacePageHeader'
import { WorkspaceSectionTabList } from './WorkspaceSections'

export function StudentPoints({
  userId,
  course,
  offline,
  disabled,
}: {
  userId: string
  course: string
  offline: boolean
  disabled: boolean
}) {
  const { language } = useLanguage()
  const ar = language === 'ar'
  const { pointsView } = useQueryState()
  const title = ar ? 'نقاطي' : 'My points'
  if (disabled)
    return (
      <>
        <WorkspacePageHeader title={title} />
        <p role="status">
          {ar ? 'النقاط غير مفعّلة لهذه الدورة' : 'Points are off for this course'}
        </p>
      </>
    )
  return (
    <DirectionProvider direction={ar ? 'rtl' : 'ltr'}>
      <Tabs.Root
        className="points"
        value={pointsView}
        onValueChange={(value) => {
          const tab = pointsTabs.find((item) => item.value === value)
          if (tab) setQuery({ pointsView: tab.value, pointsAction: '' })
        }}
      >
        <WorkspacePageHeader title={title}>
          <WorkspaceSectionTabList label={title}>
            {pointsTabs.map((tab) => (
              <Tabs.Tab key={tab.value} value={tab.value}>
                {ar ? tab.ar : tab.en}
              </Tabs.Tab>
            ))}
          </WorkspaceSectionTabList>
        </WorkspacePageHeader>
        <Tabs.Panel value={pointsView}>
          <PointsRecords
            key={pointsView + course}
            kind={pointsView}
            course={course}
            userId={userId}
            ar={ar}
            scope="self"
            offline={offline}
          />
        </Tabs.Panel>
      </Tabs.Root>
    </DirectionProvider>
  )
}
