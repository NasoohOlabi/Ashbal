import { Button } from '@base-ui/react/button'
import { useId } from 'react'
import {
  attendanceHistogramTicks,
  type AttendanceHistogramBucket,
} from '../shared/attendanceHistogram'
import { SummaryChartDownload } from './SummaryChartPng'
import { useLanguage } from './useLanguage'
import './AttendanceHistogram.css'

const tierColors = { low: '#8ca997', mid: '#45876b', high: '#166534' }

function histogramTier(days: number, maxDays: number) {
  const ratio = days / maxDays
  return ratio <= 1 / 3 ? 'low' : ratio <= 2 / 3 ? 'mid' : 'high'
}

export function AttendanceHistogram({
  buckets,
  selectedDays,
  onSelectDays,
}: {
  buckets: AttendanceHistogramBucket[]
  selectedDays?: number | null
  onSelectDays?: (days: number | null) => void
}) {
  const { language } = useLanguage()
  const titleId = useId()
  const studentsLabelId = useId()
  const daysLabelId = useId()
  if (!buckets.length) return null

  const ar = language === 'ar'
  const title = ar ? 'الحضور حسب عدد الأيام' : 'Attendance by days present'
  const studentsLabel = ar ? 'الطلاب' : 'Students'
  const daysLabel = ar ? 'أيام الحضور' : 'Days present'
  const sorted = [...buckets].sort((a, b) => b.days - a.days)
  const maxDays = sorted[0].days
  const ticks = attendanceHistogramTicks(sorted)
  const max = ticks[ticks.length - 1]
  const percentage = (count: number) => `${(count / max) * 100}%`

  return (
    <section aria-labelledby={titleId} className="min-w-0" dir={ar ? 'rtl' : 'ltr'}>
      <div className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1">
        <h3 id={titleId} className="font-semibold">
          {title}
        </h3>
        <SummaryChartDownload
          ar={ar}
          label={
            ar
              ? 'تنزيل الحضور حسب عدد الأيام كصورة PNG'
              : 'Download attendance by days present as PNG'
          }
          filename="attendance-by-days-present.png"
          getChart={() => ({
            kind: 'histogram',
            title,
            valueLabel: studentsLabel,
            axisLabel: daysLabel,
            ticks,
            max,
            bars: sorted.map(({ days, students }) => ({
              label: String(days),
              count: students,
              segments: [{ count: students, color: tierColors[histogramTier(days, maxDays)] }],
            })),
          })}
        />
      </div>
      <div className="mt-1 grid grid-cols-[auto_minmax(0,1fr)] items-start">
        <p id={studentsLabelId} className="attendance-histogram-axis col-span-2 text-sm">
          {studentsLabel}
        </p>
        <div
          aria-hidden="true"
          className="attendance-histogram-axis mt-5 grid h-32 pe-2 text-start text-xs tabular-nums"
        >
          {ticks.map((tick) => (
            <span
              key={tick}
              className="relative col-start-1 row-start-1 self-end translate-y-1/2"
              style={{ bottom: percentage(tick) }}
            >
              {tick}
            </span>
          ))}
        </div>
        <div
          aria-labelledby={`${studentsLabelId} ${daysLabelId}`}
          className="overflow-x-auto"
          role="region"
          tabIndex={0}
        >
          <div className="relative w-max min-w-full pt-5">
            <div aria-hidden="true" className="pointer-events-none absolute inset-x-0 top-5 h-32">
              {ticks.map((tick) => (
                <div
                  key={tick}
                  className={`attendance-histogram-gridline absolute inset-x-0 ${tick ? 'opacity-40' : ''}`}
                  style={{ bottom: percentage(tick) }}
                />
              ))}
            </div>
            <ol className="relative flex text-center text-xs tabular-nums" role="list">
              {sorted.map(({ days, students }) => {
                const label = ar
                  ? `أيام الحضور: ${days}، عدد الطلاب: ${students}`
                  : `Days present: ${days}, students: ${students}`
                const tier = histogramTier(days, maxDays)
                const selected = days === selectedDays
                const select = students > 0 ? onSelectDays : undefined
                const Control = select ? Button : 'div'
                return (
                  <li
                    key={days}
                    className={select ? 'min-w-11 flex-1' : 'min-w-7 flex-1'}
                    aria-label={label}
                  >
                    <Control
                      {...(select && {
                        type: 'button',
                        'aria-label': label,
                        title: label,
                        'aria-pressed': selected,
                        onClick: () => select(selected ? null : days),
                      })}
                      className="attendance-histogram-target block w-full"
                    >
                      <span aria-hidden="true" className="flex h-32 items-end justify-center">
                        <span
                          className="attendance-histogram-bar relative w-7 max-w-[65%] rounded-t-sm"
                          data-tier={tier}
                          style={{ height: percentage(students) }}
                        >
                          <span className="absolute inset-x-0 bottom-full flex justify-center pb-0.5 font-semibold">
                            {students}
                          </span>
                        </span>
                      </span>
                      <span aria-hidden="true" className="attendance-histogram-axis block pt-2">
                        {days}
                      </span>
                    </Control>
                  </li>
                )
              })}
            </ol>
          </div>
        </div>
        <p
          id={daysLabelId}
          className="attendance-histogram-axis col-start-2 pt-2 text-center text-xs"
        >
          {daysLabel}
        </p>
      </div>
    </section>
  )
}
