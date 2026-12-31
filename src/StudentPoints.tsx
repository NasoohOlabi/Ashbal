import { DirectionProvider } from '@base-ui/react/direction-provider'
import { Tabs } from '@base-ui/react/tabs'
import { useState } from 'react'
import { PointsRecords } from './PointsRecords'
import type { PointsSummary } from './pointsRecordSchemas'
import type { useStudentOverview } from './useStudentOverview'
import { PointsTabList } from './PointsTabList'
import { pointsTabs } from './pointsTabs'
import { setQuery, useQueryState } from './queryState'
import { useLanguage } from './useLanguage'
import { WorkspacePageHeader } from './WorkspacePageHeader'

export function StudentPoints({
  overview,
  visible,
  userId,
  course,
  offline,
  disabled,
}: {
  overview: ReturnType<typeof useStudentOverview>
  visible: boolean
  userId: string
  course: string
  offline: boolean
  disabled: boolean
}) {
  const [visited, setVisited] = useState(visible)
  if (visible && !visited) setVisited(true)
  const [lastSummary, setLastSummary] = useState(overview.data?.summary)
  const summary = overview.data?.summary ?? lastSummary
  if (summary !== lastSummary) setLastSummary(summary)
  const { language } = useLanguage()
  const ar = language === 'ar'
  const { pointsView } = useQueryState()
  const title = ar ? 'نقاطي' : 'My points'
  if (!visible && (!visited || disabled)) return null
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
        hidden={!visible}
        className="points"
        value={pointsView}
        onValueChange={(value) => {
          const tab = pointsTabs.find((item) => item.value === value)
          if (tab) setQuery({ pointsView: tab.value, pointsAction: '' })
        }}
      >
        <WorkspacePageHeader title={title}>
          {summary && <StudentTotal summary={summary} ar={ar} />}
          <PointsTabList ar={ar} label={title} />
        </WorkspacePageHeader>
        {pointsTabs.map(({ value }) => (
          <Tabs.Panel key={value} value={value} keepMounted>
            <PointsRecords
              kind={value}
              course={course}
              userId={userId}
              ar={ar}
              scope="self"
              offline={offline}
              active={visible && pointsView === value}
              overview={value === 'pages' ? overview : undefined}
            />
          </Tabs.Panel>
        ))}
      </Tabs.Root>
    </DirectionProvider>
  )
}

function StudentTotal({ summary, ar }: { summary: PointsSummary; ar: boolean }) {
  const tr = (en: string, arabic: string) => (ar ? arabic : en)
  return (
    <div className="panel student-total">
      <div>
        {tr('Total points', 'مجموع النقاط')}{' '}
        <strong>
          <bdi>
            {summary.pages * 10 +
              summary.assessments * 300 +
              summary.manual +
              (summary.homework ?? 0)}
          </bdi>
        </strong>
      </div>
      <div>
        {tr('Pages', 'الصفحات')} <bdi dir="ltr">{summary.pages} × 10</bdi>
      </div>
      <div>
        {tr('Assessments', 'السبر')} <bdi dir="ltr">{summary.assessments} × 300</bdi>
      </div>
      <div>
        {tr('Manual points', 'نقاط يدوية')} <bdi dir="ltr">{summary.manual}</bdi>
      </div>
      {summary.homework !== undefined && (
        <div>
          {tr('Homework points', 'نقاط الواجبات')} <bdi>{summary.homework}</bdi>
        </div>
      )}
    </div>
  )
}
