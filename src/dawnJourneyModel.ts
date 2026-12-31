export type JourneyData = { dates: string[]; students: { id: string | null; pattern: string }[] }

export const journeyCountCopy = {
  en: {
    present: (count: string) => `${count} present`,
    lost: (count: string) => `Lost ${count}`,
    joined: (count: string) => `+${count} joined`,
  },
  ar: {
    present: (count: string) => `${count} حاضرًا`,
    lost: (count: string) => `فقدنا ${count}`,
    joined: (count: string) => `+${count} انضموا`,
  },
}

type Point = {
  x: number
  y: number
  stop: number
  run: number
  status: 'unseen' | 'first' | 'repeat' | 'streak' | 'returned' | 'held'
  dotRadius: number
  haloRadius: number
  hitWidth: number
  hitHeight: number
}

const desktop = {
  step: 240,
  platformWidth: 202,
  platformY: 72,
  platformHeight: 124,
  dateY: 42,
  countY: 217,
  gainY: 234,
  gridWidth: 157,
  gridY: 89,
  gridHeight: 90,
  entryY: 251,
  markerY: 57,
}

const phone = {
  step: 226,
  platformWidth: 258,
  platformY: 34,
  platformHeight: 124,
  dateY: 20,
  countY: 179,
  gainY: 195,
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

  function grid(station: (typeof stations)[number], count: number, held: boolean) {
    const columns = Math.max(8, Math.ceil(count / 7))
    const rows = Math.ceil(count / columns)
    const columnGap = layout.gridWidth / (columns - 1)
    const rowGap = layout.gridHeight / Math.max(1, rows - 1)
    const stepX = held ? Math.min(columnGap, 20) : columnGap
    const stepY = held ? Math.min(rowGap, 20) : rowGap
    // Reserve room for the halo's 1.4-unit stroke as well as the circle itself.
    const dotRadius = Math.min(6.4, Math.max(0.5, (Math.min(stepX, stepY) - 1.4) / 3.06))
    const haloRadius = dotRadius * 1.53
    const startY = held ? layout.gridY + layout.gridHeight - (rows - 1) * stepY : layout.gridY
    return (slot: number) => ({
      x: station.x + (ar ? 1 : -1) * (layout.gridWidth / 2 - (slot % columns) * stepX),
      y: station.y + startY + Math.floor(slot / columns) * stepY,
      dotRadius,
      haloRadius,
      hitWidth: Math.min(14, (count > 1 ? stepX : columnGap) / 2),
      hitHeight: Math.min(14, rows > 1 ? stepY / 2 : rowGap / 2),
    })
  }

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
    dotRadius: 0,
    haloRadius: 0,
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
    const joinedAtStop =
      day === 0 ? 0 : ranked.filter((index) => points[index].pattern[day - 1] !== '1').length
    const present = ranked.length
    const presentPosition = grid(station, present, false)
    const heldGroups = stations.map((): number[] => [])
    const dots = previous.map((prior, index) => {
      if (prior.stop >= 0 && points[index].pattern[day] !== '1') heldGroups[prior.stop].push(index)
      return prior
    })
    ranked.forEach((index, slot) => {
      const prior = previous[index]
      const run = prior.run + 1
      const status =
        day === points[index].firstDay
          ? 'first'
          : run >= 3
            ? 'streak'
            : run === 2
              ? 'repeat'
              : 'returned'
      dots[index] = {
        ...presentPosition(slot),
        stop: day,
        run,
        status,
      }
    })
    heldGroups.forEach((held, stop) => {
      if (held.length === 0) return
      held.sort(
        (a, b) => previous[a].y - previous[b].y || (ar ? -1 : 1) * (previous[a].x - previous[b].x),
      )
      const heldPosition = grid(stations[stop], held.length, true)
      held.forEach((index, slot) => {
        dots[index] = { ...heldPosition(slot), stop, run: 0, status: 'held' }
      })
    })
    previous = dots
    return {
      ...station,
      present,
      joinedAtStop,
      heldAtStop: heldGroups.map(({ length }) => length),
      dots,
    }
  })
  const latest = days.at(-1)
  const preceding = days.at(-2)
  const summary = {
    participants: points.length,
    peakDay: days.reduce((peak, { present }) => Math.max(peak, present), 0),
    continuity:
      latest && preceding?.present
        ? (latest.present - latest.joinedAtStop) / preceding.present
        : null,
  }
  return { initial, days, layout, points, summary }
}
