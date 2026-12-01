import { Button } from '@base-ui/react/button'
import { ChevronDown, ChevronRight, Play, RotateCcw, Square } from 'lucide-react'
import { useEffect, useId, useMemo, useRef, useState } from 'react'
import { z } from 'zod'
import type { Language } from './useLanguage'
import './dawn-attendance-journey.css'

const journeySchema = z
  .strictObject({
    dates: z.array(z.iso.date()).max(3),
    patterns: z.record(z.string().regex(/^[01]{1,3}$/), z.int().positive()),
  })
  .refine(({ dates, patterns }) => {
    const keys = Object.keys(patterns)
    return (
      dates.every(
        (date, index) =>
          (index === 0 || dates[index - 1] < date) &&
          keys.some((pattern) => pattern[index] === '1'),
      ) && keys.every((pattern) => pattern.length === dates.length && pattern.includes('1'))
    )
  })

type Journey = z.infer<typeof journeySchema>
type RequestState = { kind: 'loading' | 'unavailable' } | { kind: 'ready'; data: Journey }
type Playback =
  { phase: 'idle' | 'reveal' | 'march' | 'complete'; day: number } | { phase: 'reset' }
type Point = {
  x: number
  y: number
  stop: number
  run: number
  status: 'unseen' | 'first' | 'repeat' | 'streak' | 'returned' | 'held'
}

const copy = {
  en: {
    course: 'Men of Dawn',
    title: 'Attendance journey',
    loading: 'Loading attendance…',
    unavailable: 'Attendance is temporarily unavailable.',
    empty: 'No attendance has been recorded yet.',
    play: 'Play attendance journey',
    stop: 'Stop attendance journey',
    replay: 'Replay attendance journey',
    next: 'Next attendance date',
    description: 'Each dot represents one student and stays at their last attended date.',
    present: (count: string) => `${count} present`,
    held: (count: string) => `${count} at last attendance`,
  },
  ar: {
    course: 'رجال الفجر',
    title: 'مسار الحضور',
    loading: 'جارٍ تحميل الحضور…',
    unavailable: 'بيانات الحضور غير متاحة الآن.',
    empty: 'لم يُسجَّل حضور بعد.',
    play: 'تشغيل مسار الحضور',
    stop: 'إيقاف مسار الحضور',
    replay: 'إعادة تشغيل مسار الحضور',
    next: 'تاريخ الحضور التالي',
    description: 'تمثّل كل نقطة طالبًا وتبقى عند تاريخ آخر حضور له.',
    present: (count: string) => `${count} حاضرًا`,
    held: (count: string) => `${count} عند آخر حضور`,
  },
}

const desktop = {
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

function useMedia(query: string) {
  const [matches, setMatches] = useState(() => window.matchMedia(query).matches)
  useEffect(() => {
    const media = window.matchMedia(query)
    const update = () => setMatches(media.matches)
    media.addEventListener('change', update)
    update()
    return () => media.removeEventListener('change', update)
  }, [query])
  return matches
}

function planJourney({ data, ar, vertical }: { data: Journey; ar: boolean; vertical: boolean }) {
  const layout = vertical ? phone : desktop
  const stations = data.dates.map((date, index) => ({
    date,
    x: vertical ? 160 : ar ? 600 - index * 240 : 120 + index * 240,
    y: vertical ? 8 + index * 190 : 0,
  }))

  // Spread each arriving cohort across its slots and keep its order for the whole replay.
  const entries = Object.entries(data.patterns).sort(([a], [b]) => a.localeCompare(b))
  const points = stations.flatMap((_, firstDay) =>
    entries
      .filter(([pattern]) => pattern.indexOf('1') === firstDay)
      .flatMap(([pattern, count]) => Array.from({ length: count }, () => ({ pattern, firstDay })))
      .map((point, index) => ({ ...point, spread: ((index + 1) * 0.6180339887) % 1 }))
      .sort((a, b) => a.spread - b.spread),
  )

  const initial = points.map<Point>(({ firstDay }, index) => ({
    x: stations[firstDay].x + ((index % 8) - 3.5) * 20 * (ar ? 1 : -1),
    y: stations[firstDay].y + layout.entryY + ((index + 1) % 6) * 4,
    stop: -1,
    run: 0,
    status: 'unseen',
  }))
  let previous = initial
  const days = stations.map((station, day) => {
    const present = points.filter(({ pattern }) => pattern[day] === '1').length
    const columns = Math.max(8, Math.ceil(present / 7))
    const rows = Math.ceil(present / columns)
    let slot = 0
    const dots = points.map<Point>(({ pattern, firstDay }, index) => {
      const prior = previous[index]
      if (day < firstDay) return prior
      if (pattern[day] !== '1') return { ...prior, run: 0, status: 'held' }
      const run = prior.run + 1
      const status =
        day === firstDay ? 'first' : run >= 3 ? 'streak' : run === 2 ? 'repeat' : 'returned'
      const column = slot % columns
      const row = Math.floor(slot / columns)
      slot++
      return {
        x: station.x + (ar ? 1 : -1) * (0.5 - column / (columns - 1)) * layout.gridWidth,
        y: station.y + layout.gridY + row * (layout.gridHeight / Math.max(1, rows - 1)),
        stop: day,
        run,
        status,
      }
    })
    previous = dots
    return { ...station, present, dots }
  })
  return { initial, days, layout }
}

function JourneyChart({ data, language }: { data: Journey; language: Language }) {
  const c = copy[language]
  const ar = language === 'ar'
  const vertical = useMedia('(max-width: 559px)')
  const reducedMotion = useMedia('(prefers-reduced-motion: reduce)')
  const { initial, days, layout } = useMemo(
    () => planJourney({ data, ar, vertical }),
    [data, ar, vertical],
  )
  const chartId = useId()
  const chart = useRef<SVGSVGElement>(null)
  const firstStation = useRef<SVGRectElement>(null)
  const autoPlayed = useRef(false)
  const [playback, setPlayback] = useState<Playback>({ phase: 'idle', day: 0 })
  const { phase } = playback
  const day = phase === 'reset' ? -1 : phase === 'reveal' ? playback.day - 1 : playback.day
  const open = phase === 'reveal' ? playback.day : Math.max(0, day)
  const playing = phase === 'reset' || phase === 'reveal' || phase === 'march'

  useEffect(() => {
    const station = firstStation.current
    if (!station || reducedMotion || autoPlayed.current) return
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry.intersectionRatio < 0.5 || autoPlayed.current) return
        observer.disconnect()
        autoPlayed.current = true
        setPlayback({ phase: 'reset' })
      },
      { threshold: 0.5 },
    )
    observer.observe(station)
    return () => observer.disconnect()
  }, [reducedMotion])

  useEffect(() => {
    if (phase === 'idle' || phase === 'complete') return
    let next: Playback
    let delay: number
    if (reducedMotion) {
      next = { phase: 'complete', day: Math.max(day, 0) }
      delay = 0
    } else if (phase === 'reset') {
      next = { phase: 'march', day: 0 }
      delay = 180
    } else if (phase === 'reveal') {
      next = { phase: 'march', day: playback.day }
      delay = 745
    } else {
      next = day + 1 < days.length ? { phase: 'reveal', day: day + 1 } : { phase: 'complete', day }
      delay = 1700
    }

    let timer: number | undefined
    let observer: IntersectionObserver | undefined
    const start = () => {
      timer = window.setTimeout(() => setPlayback(next), delay)
    }
    const target =
      vertical && phase === 'reveal' && !reducedMotion
        ? chart.current?.querySelector(`[data-journey-station="${open}"] rect`)
        : undefined
    // On a phone, let visitors scroll to the revealed station before the dots move.
    const targetBox = target?.getBoundingClientRect()
    if (target && targetBox && targetBox.top + targetBox.height / 2 > window.innerHeight) {
      observer = new IntersectionObserver(
        ([entry]) => {
          if (entry.intersectionRatio < 0.5) return
          observer?.disconnect()
          start()
        },
        { threshold: 0.5 },
      )
      observer.observe(target)
    } else {
      start()
    }
    return () => {
      window.clearTimeout(timer)
      observer?.disconnect()
    }
  }, [day, days.length, open, phase, playback, reducedMotion, vertical])

  function toggle() {
    autoPlayed.current = true
    if (reducedMotion) {
      setPlayback({ phase: 'idle', day: (day + 1) % days.length })
    } else if (playing) {
      setPlayback({ phase: 'complete', day: Math.max(day, 0) })
    } else {
      setPlayback({ phase: 'reset' })
    }
  }

  const locale = ar ? 'ar-SY-u-nu-arab' : 'en-GB'
  const number = new Intl.NumberFormat(locale)
  const dateLong = new Intl.DateTimeFormat(locale, {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  })
  const button = reducedMotion
    ? { Icon: vertical ? ChevronDown : ChevronRight, label: c.next, mirror: !vertical }
    : playing
      ? { Icon: Square, label: c.stop, mirror: false }
      : phase === 'complete'
        ? { Icon: RotateCcw, label: c.replay, mirror: true }
        : { Icon: Play, label: c.play, mirror: true }
  const markerX = vertical ? (ar ? 146 : -146) : 0
  const cameraZoom = [1.57, 1.21, 1][open]
  const cameraCenter = (days[0].x + days[open].x) / 2
  const camera = vertical
    ? undefined
    : `translate(${360 - cameraCenter * cameraZoom} ${175 - 175 * cameraZoom}) scale(${cameraZoom})`
  const dots = days[day]?.dots ?? initial
  const heldAtStop = days.map((_, stop) => dots.filter((point) => point.stop === stop).length)

  return (
    <>
      {(!reducedMotion || days.length > 1) && (
        <Button
          type="button"
          className="dawn-journey-play"
          aria-label={button.label}
          title={button.label}
          onClick={toggle}
        >
          <button.Icon
            size={19}
            aria-hidden="true"
            className={ar && button.mirror ? 'dawn-journey-mirror' : undefined}
          />
        </Button>
      )}
      <svg
        ref={chart}
        role="img"
        aria-labelledby={`${chartId}-title`}
        aria-describedby={`${chartId}-details`}
        className="dawn-journey-chart"
        data-journey-orientation={vertical ? 'vertical' : 'horizontal'}
        data-playback={phase}
        viewBox={vertical ? `0 0 320 ${days.length * 190 + 8}` : '0 0 720 352'}
      >
        <title id={`${chartId}-title`}>{c.title}</title>
        <desc id={`${chartId}-details`}>
          {c.description}{' '}
          {days
            .map(
              ({ date, present }) =>
                `${dateLong.format(new Date(date))}: ${c.present(number.format(present))}.`,
            )
            .join(' ')}
        </desc>
        <g className="dawn-journey-camera" transform={camera}>
          <line
            className="dawn-journey-axis"
            x1={days[0].x + markerX}
            y1={days[0].y + layout.markerY}
            x2={days[open].x + markerX}
            y2={days[open].y + layout.markerY}
          />
          {days.map(({ date, x, y, present }, index) => (
            <g
              key={date}
              transform={`translate(${x} ${y})`}
              className="dawn-journey-station"
              data-journey-station={index}
              data-open={index <= open}
              data-current={index === open}
              aria-hidden={index > open}
            >
              <rect
                ref={index === 0 ? firstStation : undefined}
                className="dawn-journey-platform"
                x={-layout.platformWidth / 2}
                y={layout.platformY}
                width={layout.platformWidth}
                height={layout.platformHeight}
                rx="13"
              />
              <text
                className="dawn-journey-date"
                y={layout.dateY}
                textAnchor="middle"
                direction="ltr"
              >
                {`${number.format(Number(date.slice(8)))}/${number.format(Number(date.slice(5, 7)))}`}
              </text>
              <circle className="dawn-journey-marker" cx={markerX} cy={layout.markerY} r="7" />
              <text
                className="dawn-journey-count"
                y={layout.countY}
                textAnchor="middle"
                direction={ar ? 'rtl' : 'ltr'}
              >
                {index === day
                  ? c.present(number.format(present))
                  : index < day && heldAtStop[index] > 0
                    ? c.held(number.format(heldAtStop[index]))
                    : null}
              </text>
            </g>
          ))}
          {dots.map((point, index) => (
            <g
              key={index}
              className="dawn-journey-dot"
              data-journey-dot={index + 1}
              data-status={point.status}
              data-stop={point.stop}
              transform={`translate(${point.x} ${point.y})`}
            >
              <circle className="dawn-journey-halo" r="9.8" />
              <circle className="dawn-journey-core" r="6.4" />
            </g>
          ))}
        </g>
      </svg>
    </>
  )
}

export function DawnAttendanceJourney({ language }: { language: Language }) {
  const [state, setState] = useState<RequestState>({ kind: 'loading' })
  const titleId = useId()
  useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller
    const timeout = window.setTimeout(() => {
      controller.abort()
      setState({ kind: 'unavailable' })
    }, 15_000)
    fetch('/api/public/dawn-attendance-journey', { credentials: 'omit', signal })
      .then(async (response) => {
        if (!response.ok) throw new Error('Dawn attendance journey request failed')
        const data = journeySchema.parse(await response.json())
        if (!signal.aborted) setState({ kind: 'ready', data })
      })
      .catch(() => {
        if (!signal.aborted) setState({ kind: 'unavailable' })
      })
      .finally(() => window.clearTimeout(timeout))
    return () => {
      window.clearTimeout(timeout)
      controller.abort()
    }
  }, [])

  const c = copy[language]
  const ready = state.kind === 'ready' && state.data.dates.length > 0
  return (
    <section
      className="dawn-journey"
      data-dawn-attendance-journey
      aria-labelledby={titleId}
      dir={language === 'ar' ? 'rtl' : 'ltr'}
    >
      <div className="dawn-journey-heading">
        <p>{c.course}</p>
        <h2 id={titleId}>{c.title}</h2>
      </div>
      {ready ? (
        <JourneyChart data={state.data} language={language} />
      ) : (
        <p className="dawn-journey-status" role="status">
          {state.kind === 'ready' ? c.empty : c[state.kind]}
        </p>
      )}
    </section>
  )
}
