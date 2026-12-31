import { Button } from '@base-ui/react/button'
import { Trophy } from 'lucide-react'
import { useEffect, useId, useState } from 'react'
import {
  defaultCompetitionPeriod,
  stationCompetitionRows,
  stationCompetitionSchema,
} from '../shared/stationCompetition'
import type { CompetitionPeriod, StationCompetition } from '../shared/stationCompetition'
import { accountFetch } from './accountRequest'
import './StationCompetitionChart.css'

type Props = {
  courseId: string
  userId: string
  ar: boolean
  defaultMode?: 'auto' | 'today'
  refreshKey?: number
  framed?: boolean
}

export function StationCompetitionChart(props: Props) {
  return <CompetitionChart key={props.courseId} {...props} />
}

function CompetitionChart({
  courseId,
  userId,
  ar,
  defaultMode = 'auto',
  refreshKey = 0,
  framed = false,
}: Props) {
  const [result, setResult] = useState<{ courseId: string; data: StationCompetition } | null>(null)
  useEffect(() => {
    const controller = new AbortController()
    async function load() {
      try {
        if (!navigator.onLine) {
          setResult(null)
          return
        }
        const response = await accountFetch(
          `/api/attendance/qr/competition?${new URLSearchParams({ courseId })}`,
          userId,
          undefined,
          undefined,
          undefined,
          controller.signal,
        )
        if (!response.ok) throw new Error('Competition unavailable')
        const parsed = stationCompetitionSchema.safeParse(await response.json())
        if (!controller.signal.aborted && navigator.onLine)
          setResult(
            parsed.success && parsed.data.stations.length ? { courseId, data: parsed.data } : null,
          )
      } catch {
        if (!controller.signal.aborted) setResult(null)
      }
    }
    const offline = () => setResult(null)
    const online = () => void load()
    window.addEventListener('offline', offline)
    window.addEventListener('online', online)
    void load()
    return () => {
      controller.abort()
      window.removeEventListener('offline', offline)
      window.removeEventListener('online', online)
    }
  }, [courseId, userId, refreshKey])
  return (
    <StationCompetitionBoard
      data={result?.courseId === courseId ? result.data : null}
      ar={ar}
      defaultMode={defaultMode}
      framed={framed}
    />
  )
}

type BoardProps = {
  data: StationCompetition | null
  ar: boolean
  defaultMode?: Props['defaultMode']
  framed?: boolean
}

export function StationCompetitionBoard({
  resetKey,
  ...props
}: BoardProps & { resetKey?: string | number }) {
  return <CompetitionBoard key={resetKey} {...props} />
}

function CompetitionBoard({ data, ar, defaultMode = 'auto', framed = false }: BoardProps) {
  const titleId = useId()
  const [override, setOverride] = useState<CompetitionPeriod | null>(null)
  if (!data) return null
  const period = override ?? defaultCompetitionPeriod(data, defaultMode)
  const { rows, maxCount, totalApproved } = stationCompetitionRows(data, period, ar ? 'ar' : 'en')
  const format = new Intl.NumberFormat(ar ? 'ar-SY' : 'en')
  const currentLabel = ar ? 'هذه المحطة' : 'This station'
  const periods: { value: CompetitionPeriod; label: string }[] = [
    { value: 'today', label: ar ? 'اليوم' : 'Today' },
    { value: 'yesterday', label: ar ? 'أمس' : 'Yesterday' },
    { value: 'total', label: ar ? 'الكل' : 'All' },
  ]
  const empty =
    period === 'today'
      ? ar
        ? 'لا يوجد حضور معتمد من المحطات اليوم بعد.'
        : 'No approved station check-ins today yet.'
      : period === 'yesterday'
        ? ar
          ? 'لا يوجد حضور معتمد من المحطات أمس.'
          : 'No approved station check-ins yesterday.'
        : ar
          ? 'لا يوجد حضور معتمد من المحطات بعد.'
          : 'No approved station check-ins yet.'
  return (
    <section
      aria-labelledby={titleId}
      dir={ar ? 'rtl' : 'ltr'}
      className={`station-competition ${framed ? 'station-competition-framed' : ''}`}
    >
      <div className="station-competition-header">
        <h3 id={titleId} className="font-semibold">
          {ar ? 'منافسة المحطات' : 'Station competition'}
        </h3>
        <div
          className="station-competition-periods"
          role="group"
          aria-label={ar ? 'الفترة' : 'Period'}
        >
          {periods.map((item) => (
            <Button
              key={item.value}
              className="min-h-11"
              aria-pressed={period === item.value}
              onClick={() => setOverride(item.value)}
            >
              {item.label}
            </Button>
          ))}
        </div>
      </div>
      <p className="station-competition-context">
        <span>
          {period === 'total' ? (
            ar ? (
              'كل الجلسات'
            ) : (
              'All sessions'
            )
          ) : (
            <time dir="ltr" dateTime={data[period]}>
              {data[period]}
            </time>
          )}
        </span>
        <span className="tabular-nums">
          {ar ? 'إجمالي المعتمد' : 'Total approved'}: {format.format(totalApproved)}
        </span>
      </p>
      {(!rows.length || totalApproved === 0) && (
        <p className="station-competition-empty">{empty}</p>
      )}
      <ol role="list" className="station-competition-list">
        {rows.map((row) => {
          const rank =
            row.rank === null
              ? ar
                ? 'غير مصنفة'
                : 'Unranked'
              : ar
                ? `المرتبة ${format.format(row.rank)}`
                : `Rank ${format.format(row.rank)}`
          return (
            <li
              key={row.key}
              data-leader={row.isLeader}
              data-current={row.current || undefined}
              aria-label={`${rank}, ${row.name}${row.current ? `, ${currentLabel}` : ''}, ${ar ? 'الحضور المعتمد' : 'approved check-ins'}: ${format.format(row.count)}`}
            >
              <div className="station-competition-row">
                <span className="station-competition-rank">
                  {row.isLeader && <Trophy size={16} aria-hidden="true" />}
                  {row.rank === null
                    ? '—'
                    : ar
                      ? format.format(row.rank)
                      : `#${format.format(row.rank)}`}
                </span>
                <span className="station-competition-name">
                  <bdi>{row.name}</bdi>
                  {row.current && (
                    <small className="station-competition-current">{currentLabel}</small>
                  )}
                  {!row.active && <small>{ar ? 'محذوفة' : 'Archived'}</small>}
                </span>
                <strong className="tabular-nums">{format.format(row.count)}</strong>
              </div>
              <div className="station-competition-track" aria-hidden="true">
                <div style={{ width: `${maxCount ? (row.count / maxCount) * 100 : 0}%` }} />
              </div>
              {period === 'today' && row.yesterday > 0 && (
                <p className="station-competition-comparison">
                  {ar ? 'أمس' : 'Yesterday'}: {format.format(row.yesterday)}
                </p>
              )}
            </li>
          )
        })}
      </ol>
    </section>
  )
}
