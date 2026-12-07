import { Button } from '@base-ui/react/button'
import { useId, useLayoutEffect, useRef, useState } from 'react'
import type { DailyRetentionPoint } from '../shared/summaryAnalytics'
import { useLanguage } from './useLanguage'
import './AttendanceTrend.css'

const fullDateWidth = 76
const shortDateWidth = 36

const retentionLabels = {
  streak: { en: '3+ in a row', ar: '٣ جلسات متتالية فأكثر' },
  repeat: { en: '2 in a row', ar: 'جلستان متتاليتان' },
  returned: { en: 'Returned', ar: 'عاد بعد انقطاع' },
  first: { en: 'First session', ar: 'أول حضور' },
}
const retentionKinds: (keyof typeof retentionLabels)[] = ['streak', 'repeat', 'returned', 'first']

type TrendSelection = {
  selectedDate?: string
  onSelectDate?: (date: string) => void
}

export function AttendanceTrend({
  days,
  headingLevel = 3,
  breakdown,
  selectedDate,
  onSelectDate,
}: {
  days: { date: string; present: number }[]
  headingLevel?: 2 | 3
  breakdown?: DailyRetentionPoint[]
} & TrendSelection) {
  const { language } = useLanguage()
  const titleId = useId()
  const [showBreakdown, setShowBreakdown] = useState(false)
  const ar = language === 'ar'
  const presentLabel = ar ? 'عدد الحاضرين' : 'Present count'
  const Heading = headingLevel === 2 ? 'h2' : 'h3'
  const presentDays = days
    .filter((day) => day.present > 0)
    .sort((a, b) => a.date.localeCompare(b.date))
  if (!presentDays.length) return null

  const maxPresent = presentDays.reduce((highest, day) => Math.max(highest, day.present), 1)
  const average = presentDays.reduce((sum, day) => sum + day.present, 0) / presentDays.length
  const averageLabel = new Intl.NumberFormat(ar ? 'ar' : 'en', {
    maximumFractionDigits: 1,
  }).format(average)
  const hasBreakdown = breakdown !== undefined && breakdown.length >= 2
  const showSegments = hasBreakdown && showBreakdown

  return (
    <section aria-labelledby={titleId} className="summary-trend min-w-0" dir={ar ? 'rtl' : 'ltr'}>
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
        <Heading id={titleId} className="font-semibold">
          {ar ? 'الحضور حسب التاريخ' : 'Attendance by date'}
        </Heading>
        {hasBreakdown && (
          <div
            className="summary-trend-modes"
            role="group"
            aria-label={ar ? 'عرض الحضور' : 'Attendance display'}
          >
            <Button
              type="button"
              aria-pressed={!showBreakdown}
              onClick={() => setShowBreakdown(false)}
            >
              {ar ? 'الكل' : 'Total'}
            </Button>
            <Button
              type="button"
              aria-pressed={showBreakdown}
              onClick={() => setShowBreakdown(true)}
            >
              {ar ? 'التفصيل' : 'Breakdown'}
            </Button>
          </div>
        )}
      </div>
      <div className="summary-trend-label mt-1 flex flex-wrap gap-x-3 text-xs">
        <span>{presentLabel}</span>
        {presentDays.length > 1 && (
          <span className="summary-trend-average-label">
            {ar ? `المتوسط: ${averageLabel}` : `Avg: ${averageLabel}`}
          </span>
        )}
      </div>
      <div className="pt-7 pb-2">
        <TrendRow
          days={presentDays}
          maxPresent={maxPresent}
          average={average}
          presentLabel={presentLabel}
          ar={ar}
          breakdown={showSegments ? breakdown : undefined}
          selectedDate={selectedDate}
          onSelectDate={onSelectDate}
        />
      </div>
      <div className="summary-trend-direction summary-trend-label flex items-center gap-2 text-xs">
        <span>{ar ? 'الأقدم' : 'Earlier'}</span>
        <span aria-hidden="true" className="summary-trend-axis relative flex-1" />
        <span>{ar ? 'الأحدث' : 'Later'}</span>
      </div>
      {showSegments && (
        <div className="summary-trend-legend summary-trend-label mt-2 text-xs">
          {retentionKinds.map((kind) => (
            <span key={kind}>
              <span className="summary-trend-swatch" data-retention={kind} aria-hidden="true" />
              {retentionLabels[kind][ar ? 'ar' : 'en']}
            </span>
          ))}
        </div>
      )}
    </section>
  )
}

function TrendRow({
  days,
  maxPresent,
  average,
  presentLabel,
  ar,
  breakdown,
  selectedDate,
  onSelectDate,
}: {
  days: { date: string; present: number }[]
  maxPresent: number
  average: number
  presentLabel: string
  ar: boolean
  breakdown?: DailyRetentionPoint[]
} & TrendSelection) {
  const arrowId = useId()
  const plot = useRef<HTMLDivElement>(null)
  const [width, setWidth] = useState(0)
  useLayoutEffect(() => {
    const element = plot.current
    if (!element) return
    const measure = () => setWidth(element.clientWidth)
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    return () => observer.disconnect()
  }, [])

  const slotWidth = width / days.length
  const compact = slotWidth < fullDateWidth
  const labelStep = Math.ceil(shortDateWidth / Math.max(1, slotWidth))
  const lastIndex = days.length - 1
  const retention = new Map(breakdown?.map((point) => [point.date, point]))
  const Control = onSelectDate ? Button : 'div'
  const points = days.map((day, index) => {
    const height = (day.present / maxPresent) * 100
    const x = ((index + 0.5) / days.length) * 100
    const showLabel =
      index === lastIndex || (index % labelStep === 0 && lastIndex - index >= labelStep)
    return { ...day, height, showLabel, x: ar ? 100 - x : x, y: 100 - height }
  })

  return (
    <div ref={plot} className="relative">
      {points.length > 1 && (
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-x-0 top-0 h-16 sm:h-24"
        >
          <span
            className="summary-trend-average absolute inset-x-0"
            style={{ top: `${100 - (average / maxPresent) * 100}%` }}
          />
        </div>
      )}
      <ol className="flex" role="list">
        {points.map((day) => {
          const point = retention.get(day.date)
          const detail = point
            ? retentionKinds.map(
                (kind) => `${retentionLabels[kind][ar ? 'ar' : 'en']} ${point[kind]}`,
              )
            : []
          const label = [day.date, `${presentLabel} ${day.present}`, ...detail].join(' · ')
          return (
            <li key={day.date} className="relative min-w-0 flex-1 text-center" title={label}>
              <Control
                {...(onSelectDate && {
                  type: 'button',
                  'aria-label': label,
                  'aria-pressed': selectedDate === day.date,
                  onClick: () => onSelectDate(day.date),
                })}
                className="summary-trend-target block w-full"
              >
                <span className="summary-trend-plot box-content flex h-16 items-end justify-center sm:h-24">
                  <span
                    className="summary-trend-bar relative flex min-h-px w-5 max-w-[60%] flex-col-reverse rounded-t-sm sm:w-8"
                    style={{ height: `${day.height}%` }}
                  >
                    {point &&
                      retentionKinds.map((kind) => (
                        <span
                          key={kind}
                          aria-hidden="true"
                          data-retention={kind}
                          style={{ height: `${(point[kind] / point.total) * 100}%` }}
                        />
                      ))}
                    <span
                      className={
                        day.showLabel
                          ? 'summary-trend-count absolute inset-x-0 bottom-full z-10 flex justify-center pb-1 text-sm leading-5 font-semibold tabular-nums'
                          : 'sr-only'
                      }
                    >
                      <span className="sr-only">{presentLabel} </span>
                      <span>{day.present}</span>
                    </span>
                  </span>
                </span>
                <time
                  dateTime={day.date}
                  dir="ltr"
                  className={
                    day.showLabel
                      ? 'summary-trend-label mt-2 flex justify-center text-xs whitespace-nowrap tabular-nums'
                      : 'sr-only'
                  }
                >
                  {day.showLabel && compact ? (
                    <>
                      <span aria-hidden="true">{day.date.slice(5)}</span>
                      <span className="sr-only">{day.date}</span>
                    </>
                  ) : (
                    day.date
                  )}
                </time>
              </Control>
            </li>
          )
        })}
      </ol>
      {points.length > 1 && (
        <svg
          aria-hidden="true"
          className="summary-trend-line pointer-events-none absolute top-0 left-0 h-16 sm:h-24"
          width="100%"
        >
          <defs>
            <marker
              id={arrowId}
              markerUnits="userSpaceOnUse"
              markerWidth="9"
              markerHeight="9"
              refX="7"
              refY="4.5"
              orient="auto"
            >
              <path d="M1.5 1.5 7 4.5 1.5 7.5" />
            </marker>
          </defs>
          {points.slice(1).map((next, index) => {
            const current = points[index]
            const hasArrow = index === 0 || index === points.length - 2
            // Place arrows between bars to keep them visible beside the count labels.
            const arrowX = (current.x + next.x) / 2
            const arrowY = (current.y + next.y) / 2
            return (
              <g key={next.date}>
                <line
                  x1={`${current.x}%`}
                  y1={`${current.y}%`}
                  x2={`${hasArrow ? arrowX : next.x}%`}
                  y2={`${hasArrow ? arrowY : next.y}%`}
                  markerEnd={hasArrow ? `url(#${arrowId})` : undefined}
                />
                {hasArrow && (
                  <line x1={`${arrowX}%`} y1={`${arrowY}%`} x2={`${next.x}%`} y2={`${next.y}%`} />
                )}
              </g>
            )
          })}
        </svg>
      )}
    </div>
  )
}
