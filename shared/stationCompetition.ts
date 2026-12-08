import { z } from 'zod'

const count = z.number().int().nonnegative()
const rank = z.number().int().positive().nullable()
export const stationCompetitionEntrySchema = z.object({
  sessionId: z.string(),
  name: z.string(),
  active: z.boolean(),
  today: count,
  yesterday: count,
  total: count,
  todayRank: rank,
  yesterdayRank: rank,
  totalRank: rank,
})
export const stationCompetitionSchema = z.object({
  today: z.iso.date(),
  yesterday: z.iso.date(),
  stations: z.array(stationCompetitionEntrySchema),
})
export type StationCompetition = z.infer<typeof stationCompetitionSchema>
export type StationCompetitionEntry = z.infer<typeof stationCompetitionEntrySchema>
export type CompetitionPeriod = 'today' | 'yesterday' | 'total'

export function defaultCompetitionPeriod(
  data: StationCompetition,
  mode: 'auto' | 'today',
): CompetitionPeriod {
  if (mode === 'today' || data.stations.some((station) => station.active && station.today > 0))
    return 'today'
  return data.stations.some((station) => station.total > 0) ? 'total' : 'today'
}

export function stationCompetitionRows(
  data: StationCompetition,
  period: CompetitionPeriod,
  locale: string,
) {
  const hasYesterday = data.stations.some((station) => station.yesterday > 0)
  const stations = data.stations.filter((station) =>
    period === 'today'
      ? station.active
      : period === 'yesterday'
        ? hasYesterday
          ? station.yesterday > 0
          : station.active
        : station.active || station.total > 0,
  )
  stations.sort(
    (a, b) =>
      b[period] - a[period] ||
      (period === 'today' ? 0 : Number(b.active) - Number(a.active)) ||
      a.name.localeCompare(b.name, locale) ||
      a.sessionId.localeCompare(b.sessionId),
  )
  const rows = stations.map((station) => {
    const count = station[period]
    const rank = station[`${period}Rank`]
    return {
      sessionId: station.sessionId,
      name: station.name,
      active: station.active,
      count,
      rank,
      yesterday: station.yesterday,
      isLeader: rank === 1 && count > 0,
    }
  })
  return {
    rows,
    maxCount: Math.max(0, ...rows.map((row) => row.count)),
    totalApproved: rows.reduce((sum, row) => sum + row.count, 0),
    rankedCount: rows.filter((row) => row.rank !== null).length,
  }
}
