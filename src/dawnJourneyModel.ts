export type JourneyData = { dates: string[]; students: { id: string | null; pattern: string }[] }

export const journeyCountCopy = {
  en: {
    present: (count: string) => `${count} present`,
    lost: (count: string) => `Lost ${count}`,
  },
  ar: {
    present: (count: string) => `${count} حاضرًا`,
    lost: (count: string) => `فقدنا ${count}`,
  },
}

type Point = {
  x: number
  y: number
  stop: number
  run: number
  status: 'unseen' | 'first' | 'repeat' | 'streak' | 'returned' | 'held'
  hitWidth: number
  hitHeight: number
}

const desktop = {
  step: 240,
  platformWidth: 202,
  platformY: 106,
  platformHeight: 144,
  dateY: 79,
  countY: 274,
  gridWidth: 157,
  gridY: 124,
  gridHeight: 108,
  entryY: 306,
  markerY: 93,
}

const phone = {
  step: 226,
  platformWidth: 258,
  platformY: 34,
  platformHeight: 124,
  dateY: 20,
  countY: 179,
  gridWidth: 220,
  gridY: 52,
  gridHeight: 88,
  entryY: 167,
  markerY: 48,
}

export function planJourney({
  data,
  ar,
  vertical,
}: {
  data: JourneyData
  ar: boolean
  vertical: boolean
}) {
  const layout = vertical ? phone : desktop
  const stations = data.dates.map((date, index) => ({
    date,
    x: vertical ? 160 : ar ? 600 - index * layout.step : 120 + index * layout.step,
    y: vertical ? 8 + index * layout.step : 0,
  }))

  // Keep each dot's identity and use the spread within its arrival cohort to break ties.
  const students = [...data.students].sort(
    (a, b) => a.pattern.localeCompare(b.pattern) || (a.id ?? '').localeCompare(b.id ?? ''),
  )
  const points = stations.flatMap((_, firstDay) =>
    students
      .filter(({ pattern }) => pattern.indexOf('1') === firstDay)
      .map((student) => ({ ...student, firstDay }))
      .map((point, index) => ({ ...point, spread: ((index + 1) * 0.6180339887) % 1 }))
      .sort((a, b) => a.spread - b.spread),
  )

  const initial = points.map<Point>(({ firstDay }, index) => ({
    x: stations[firstDay].x + ((index % 8) - 3.5) * 20 * (ar ? 1 : -1),
    y: stations[firstDay].y + layout.entryY + ((index + 1) % 6) * 4,
    stop: -1,
    run: 0,
    status: 'unseen',
    hitWidth: 0,
    hitHeight: 0,
  }))
  const attendanceDays = points.map(() => 0)
  let previous = initial
  const days = stations.map((station, day) => {
    const ranked = points
      .flatMap(({ pattern }, index) => {
        if (pattern[day] !== '1') return []
        attendanceDays[index]++
        return [index]
      })
      .sort((a, b) => attendanceDays[b] - attendanceDays[a])
    const slots = new Map(ranked.map((index, slot) => [index, slot]))
    const present = ranked.length
    const columns = Math.max(8, Math.ceil(present / 7))
    const rows = Math.ceil(present / columns)
    const columnGap = layout.gridWidth / (columns - 1)
    const rowGap = layout.gridHeight / Math.max(1, rows - 1)
    const heldAtStop = stations.map(() => 0)
    const dots = points.map<Point>(({ firstDay }, index) => {
      const prior = previous[index]
      if (day < firstDay) return prior
      const slot = slots.get(index)
      if (slot === undefined) {
        heldAtStop[prior.stop]++
        return { ...prior, run: 0, status: 'held' }
      }
      const run = prior.run + 1
      const status =
        day === firstDay ? 'first' : run >= 3 ? 'streak' : run === 2 ? 'repeat' : 'returned'
      const column = slot % columns
      const row = Math.floor(slot / columns)
      return {
        x: station.x + (ar ? 1 : -1) * (0.5 - column / (columns - 1)) * layout.gridWidth,
        y: station.y + layout.gridY + row * rowGap,
        stop: day,
        run,
        status,
        hitWidth: Math.min(14, columnGap / 2),
        hitHeight: Math.min(14, rowGap / 2),
      }
    })
    previous = dots
    return { ...station, present, heldAtStop, dots }
  })
  return { initial, days, layout, points }
}
