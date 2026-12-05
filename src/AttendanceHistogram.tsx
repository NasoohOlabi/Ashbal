import { useId } from 'react'
import {
  attendanceHistogramTicks,
  type AttendanceHistogramBucket,
} from '../shared/attendanceHistogram'
import { useLanguage } from './useLanguage'
import './AttendanceHistogram.css'

export function AttendanceHistogram({ buckets }: { buckets: AttendanceHistogramBucket[] }) {
  const { language } = useLanguage()
  const titleId = useId()
  const studentsLabelId = useId()
  const daysLabelId = useId()
  if (!buckets.length) return null

  const ar = language === 'ar'
  const ticks = attendanceHistogramTicks(buckets)
  const max = ticks[ticks.length - 1]
  const percentage = (count: number) => `${(count / max) * 100}%`

  return (
    <section aria-labelledby={titleId} className="min-w-0" dir={ar ? 'rtl' : 'ltr'}>
      <div className="flex flex-wrap items-baseline justify-between gap-x-3">
        <h3 id={titleId} className="font-semibold">
          {ar ? 'الحضور حسب عدد الأيام' : 'Attendance by days present'}
        </h3>
        <p id={studentsLabelId} className="attendance-histogram-axis text-sm">
          {ar ? 'الطلاب' : 'Students'}
        </p>
      </div>
      <div className="grid grid-cols-[auto_minmax(0,1fr)] items-start">
        <div
          aria-hidden="true"
          className="attendance-histogram-axis mt-5 grid h-32 pe-2 text-end text-xs tabular-nums"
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
              {buckets.map(({ days, students }) => (
                <li
                  key={days}
                  className="min-w-7 flex-1"
                  aria-label={
                    ar
                      ? `أيام الحضور: ${days}، عدد الطلاب: ${students}`
                      : `Days present: ${days}, students: ${students}`
                  }
                >
                  <div aria-hidden="true" className="flex h-32 items-end justify-center">
                    <div
                      className="attendance-histogram-bar relative w-7 max-w-[65%] rounded-t-sm"
                      style={{ height: percentage(students) }}
                    >
                      <span className="absolute inset-x-0 bottom-full flex justify-center pb-0.5 font-semibold">
                        {students}
                      </span>
                    </div>
                  </div>
                  <div aria-hidden="true" className="attendance-histogram-axis pt-2">
                    {days}
                  </div>
                </li>
              ))}
            </ol>
          </div>
        </div>
        <p
          id={daysLabelId}
          className="attendance-histogram-axis col-start-2 pt-2 text-center text-xs"
        >
          {ar ? 'أيام الحضور' : 'Days present'}
        </p>
      </div>
    </section>
  )
}
