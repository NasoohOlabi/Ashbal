import { Button } from '@base-ui/react/button'
import { ChartNoAxesColumn, Trophy } from 'lucide-react'
import { useEffect, useState } from 'react'
import { z } from 'zod'
import { stationCompetitionSchema } from '../shared/stationCompetition'
import { StationDialog, stationIconButton } from './QrStationDialog'
import { StationCompetitionBoard } from './StationCompetitionChart'

const countSchema = z.number().int().nonnegative()
const progressSchema = z
  .object({
    today: countSchema,
    yesterday: countSchema,
    rank: z.number().int().positive().nullable(),
    rankedStations: countSchema,
    competition: stationCompetitionSchema.optional(),
  })
  .refine(({ today, rank, rankedStations }) =>
    rank === null ? today === 0 : today > 0 && rank <= rankedStations,
  )

type ProgressState =
  | { kind: 'loading' }
  | { kind: 'error' }
  | { kind: 'ready'; progress: z.infer<typeof progressSchema> }

export function QrStationProgress({ ar }: { ar: boolean }) {
  return (
    <StationDialog
      ar={ar}
      label={ar ? 'تقدّم المحطة' : 'Station progress'}
      name={ar ? 'الحضور المعتمد حسب تاريخ الجلسة في دمشق' : 'Approvals by Damascus date'}
      icon={ChartNoAxesColumn}
    >
      <ProgressContent ar={ar} />
    </StationDialog>
  )
}

function ProgressContent({ ar }: { ar: boolean }) {
  const [state, setState] = useState<ProgressState>({ kind: 'loading' })
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    const controller = new AbortController()
    let closed = false
    const timer = window.setTimeout(() => controller.abort(), 15000)
    async function load() {
      try {
        const response = await fetch('/attendance-station/progress', {
          credentials: 'same-origin',
          cache: 'no-store',
          signal: controller.signal,
        })
        if (!response.ok) throw new Error('Station progress unavailable')
        const progress = progressSchema.parse(await response.json())
        if (!closed) setState({ kind: 'ready', progress })
      } catch {
        if (!closed) setState({ kind: 'error' })
      } finally {
        window.clearTimeout(timer)
      }
    }
    void load()
    return () => {
      closed = true
      controller.abort()
    }
  }, [attempt])

  if (state.kind === 'loading') return <p role="status">{ar ? 'جارٍ التحميل…' : 'Loading…'}</p>
  if (state.kind === 'error') {
    return (
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p role="alert" className="min-w-0 flex-1">
          {ar
            ? 'تعذر تحميل تقدّم المحطة. تحقق من الاتصال.'
            : 'Could not load station progress. Check the connection.'}
        </p>
        <Button
          className={`${stationIconButton} w-auto px-3`}
          onClick={() => {
            setState({ kind: 'loading' })
            setAttempt((current) => current + 1)
          }}
        >
          {ar ? 'إعادة المحاولة' : 'Retry'}
        </Button>
      </div>
    )
  }

  const { today, yesterday, rank, rankedStations, competition } = state.progress
  const count = new Intl.NumberFormat(ar ? 'ar-SY' : 'en')
  const leading = rank === 1 && rankedStations > 1
  return (
    <div className="qr-station-progress grid min-w-0 gap-3">
      <dl className="grid grid-cols-2">
        <div className="min-w-0 pe-3">
          <dt className="text-sm font-semibold">{ar ? 'اليوم' : 'Today'}</dt>
          <dd className="text-[2.5rem] leading-tight font-bold [overflow-wrap:anywhere] tabular-nums">
            {count.format(today)}
          </dd>
        </div>
        <div className="min-w-0 border-s ps-3">
          <dt className="text-sm font-semibold">{ar ? 'أمس' : 'Yesterday'}</dt>
          <dd className="text-[2.5rem] leading-tight font-bold [overflow-wrap:anywhere] tabular-nums">
            {count.format(yesterday)}
          </dd>
        </div>
      </dl>
      <div className="qr-station-progress-rank flex items-center gap-3 rounded-lg px-3 py-2">
        {leading && <Trophy size={24} className="shrink-0" aria-hidden="true" />}
        <div className="min-w-0">
          {rank === null ? (
            <p>
              {ar
                ? 'يظهر الترتيب بعد اعتماد أول حضور اليوم.'
                : 'Your rank appears after your first approval today.'}
            </p>
          ) : (
            <>
              <p className="font-semibold">
                {ar
                  ? `الترتيب ${count.format(rank)} من ${count.format(rankedStations)}`
                  : `Rank ${count.format(rank)} of ${count.format(rankedStations)}`}
              </p>
              {leading && <p>{ar ? 'المركز الأول اليوم' : 'First place today'}</p>}
              {rankedStations === 1 && (
                <p>
                  {ar
                    ? 'هذه المحطة الوحيدة التي اعتُمد فيها حضور اليوم.'
                    : 'This is the only station with approvals today.'}
                </p>
              )}
            </>
          )}
        </div>
      </div>
      {competition && competition.stations.length > 0 && (
        <StationCompetitionBoard data={competition} ar={ar} defaultMode="today" />
      )}
    </div>
  )
}
