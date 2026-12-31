import { studentDisplayName } from '../shared/studentNames'
import { Button } from '@base-ui/react/button'
import { Dialog } from '@base-ui/react/dialog'
import { ChevronDown, ChevronRight, Play, RotateCcw, Square, X } from 'lucide-react'
import { lazy, Suspense, useEffect, useId, useMemo, useRef, useState } from 'react'
import { z } from 'zod'
import { accountFetch } from './accountRequest'
import { DawnMissedReport } from './DawnMissedReport'
import { journeyCountCopy, planJourney, type JourneyData } from './dawnJourneyModel'
import type { Language } from './useLanguage'
import './dawn-attendance-journey.css'

const adminJourneyPath = '/api/admin/dawn-attendance-journey'
const portraitRevealCue = 320
const legendStatuses = ['streak', 'repeat', 'returned', 'first', 'held'] as const
const DawnJourneyExport = lazy(async () => ({
  default: (await import('./DawnJourneyExport')).DawnJourneyExport,
}))
const journeyDates = z.array(z.iso.date()).max(5)
const journeyPattern = z.string().regex(/^[01]{1,5}$/)

function hasJourneyDates(dates: string[], patterns: string[]) {
  return (
    dates.every(
      (date, index) =>
        (index === 0 || dates[index - 1] < date) &&
        patterns.some((pattern) => pattern[index] === '1'),
    ) && patterns.every((pattern) => pattern.length === dates.length && pattern.includes('1'))
  )
}

const journeySchema = z
  .strictObject({
    dates: journeyDates,
    patterns: z.record(journeyPattern, z.int().positive()),
  })
  .refine(({ dates, patterns }) => hasJourneyDates(dates, Object.keys(patterns)))
  .transform(({ dates, patterns }) => ({
    dates,
    students: Object.entries(patterns).flatMap(([pattern, count]) =>
      Array.from({ length: count }, () => ({ id: null, pattern })),
    ),
  }))

const adminJourneySchema = z
  .strictObject({
    dates: journeyDates,
    students: z.array(z.strictObject({ id: z.uuid(), pattern: journeyPattern })),
  })
  .refine(
    ({ dates, students }) =>
      hasJourneyDates(
        dates,
        students.map(({ pattern }) => pattern),
      ) && new Set(students.map(({ id }) => id)).size === students.length,
  )
const studentDetailsSchema = z.strictObject({
  student: z.strictObject({ name: z.string(), group: z.string().nullable() }).nullable(),
})

type RequestState = { kind: 'loading' | 'unavailable' } | { kind: 'ready'; data: JourneyData }
type StudentDetails =
  | { kind: 'loading' | 'unavailable' }
  | { kind: 'ready'; student: NonNullable<z.infer<typeof studentDetailsSchema>['student']> }
type Selection = { pattern: string; details: StudentDetails }
type Playback =
  | { phase: 'idle' | 'march' | 'complete'; day: number }
  | { phase: 'reveal'; day: number; previousDay: number }
  | { phase: 'reset' }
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
    goToDate: (date: string) => `Show attendance on ${date}`,
    description: 'Each dot represents one student and stays at their last attended date.',
    ...journeyCountCopy.en,
    legendLabel: 'Attendance dot legend',
    legend: {
      streak: '3+ streak',
      repeat: '2 days',
      returned: 'Returned',
      first: 'First day',
      held: 'Paused here',
    },
    participants: 'Participants',
    peakDay: 'Peak day',
    continuity: 'Continuity',
    selectDot: (count: string) => `View attendance for student dot ${count}`,
    studentAttendance: 'Student attendance',
    studentLoading: 'Loading student details…',
    studentUnavailable: 'Student details are unavailable.',
    group: 'Roster group',
    studentPresent: 'Present',
    studentUnrecorded: 'No presence recorded',
    close: 'Close',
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
    goToDate: (date: string) => `عرض الحضور في ${date}`,
    description: 'تمثّل كل نقطة طالبًا وتبقى عند تاريخ آخر حضور له.',
    ...journeyCountCopy.ar,
    legendLabel: 'دلالات نقاط الحضور',
    legend: {
      streak: 'مستمر ٣+',
      repeat: 'يومان',
      returned: 'عائد',
      first: 'أول حضور',
      held: 'توقف هنا',
    },
    participants: 'المشاركون',
    peakDay: 'أعلى حضور',
    continuity: 'الاستمرارية',
    selectDot: (count: string) => `عرض حضور الطالب عند النقطة ${count}`,
    studentAttendance: 'حضور الطالب',
    studentLoading: 'جارٍ تحميل بيانات الطالب…',
    studentUnavailable: 'بيانات الطالب غير متاحة.',
    group: 'المجموعة',
    studentPresent: 'حاضر',
    studentUnrecorded: 'لم يُسجَّل حضور',
    close: 'إغلاق',
  },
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

function reachedStation(platforms: NodeListOf<SVGRectElement>) {
  const limit = window.innerHeight
  let visible = -1
  for (let index = 0; index < platforms.length; index += 1) {
    const box = platforms[index].getBoundingClientRect()
    if (box.top + box.height / 2 > limit) break
    visible = index
  }
  return visible
}

function nextJourneyFrame({
  playback,
  day,
  reached,
  total,
  vertical,
  reducedMotion,
}: {
  playback: Playback
  day: number
  reached: number
  total: number
  vertical: boolean
  reducedMotion: boolean
}): { playback: Playback; delay: number } | null {
  if (reducedMotion) return { playback: { phase: 'complete', day: Math.max(day, 0) }, delay: 0 }
  switch (playback.phase) {
    case 'idle':
    case 'complete':
      return null
    case 'reset':
      return { playback: { phase: 'march', day: 0 }, delay: 180 }
    case 'reveal':
      if (vertical && reached > playback.day) {
        return { playback: { ...playback, day: reached }, delay: 0 }
      }
      return {
        playback: { phase: 'march', day: playback.day },
        delay: vertical ? portraitRevealCue : 745,
      }
    case 'march':
      if (day + 1 >= total) return { playback: { phase: 'complete', day }, delay: 1700 }
      if (vertical && reached <= day) return null
      return {
        playback: {
          phase: 'reveal',
          day: vertical ? Math.min(reached, total - 1) : day + 1,
          previousDay: day,
        },
        delay: vertical ? 0 : 1700,
      }
    default: {
      const exhaustive: never = playback
      return exhaustive
    }
  }
}

function JourneyChart({
  data,
  language,
  adminUserId,
}: {
  data: JourneyData
  language: Language
  adminUserId: string | null
}) {
  const c = copy[language]
  const ar = language === 'ar'
  const vertical = useMedia('(max-width: 559px)')
  const reducedMotion = useMedia('(prefers-reduced-motion: reduce)')
  const { initial, days, layout, points, summary } = useMemo(
    () => planJourney({ data, ar, vertical }),
    [data, ar, vertical],
  )
  const chartId = useId()
  const chart = useRef<SVGSVGElement>(null)
  const firstStation = useRef<SVGRectElement>(null)
  const autoPlayed = useRef(false)
  const reachedStop = useRef(-1)
  const holdForScroll = useRef(false)
  const [playback, setPlayback] = useState<Playback>({ phase: 'idle', day: 0 })
  const [reached, setReached] = useState(-1)
  const [selection, setSelection] = useState<Selection | null>(null)
  const selectedDot = useRef<SVGGElement | null>(null)
  const detailsRequest = useRef<AbortController | null>(null)
  useEffect(() => () => detailsRequest.current?.abort(), [])
  const { phase } = playback
  const day = phase === 'reset' ? -1 : phase === 'reveal' ? playback.previousDay : playback.day
  const open = phase === 'reveal' ? playback.day : Math.max(0, day)
  const playing = phase === 'reset' || phase === 'reveal' || phase === 'march'
  const complete = phase === 'complete'

  useEffect(() => {
    const station = firstStation.current
    if (!station || reducedMotion || vertical || autoPlayed.current) return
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
  }, [reducedMotion, vertical])

  useEffect(() => {
    const chartNode = chart.current
    if (!chartNode || !vertical || reducedMotion || complete) return
    const platforms = chartNode.querySelectorAll<SVGRectElement>('[data-journey-station] rect')
    const note = () => {
      if (holdForScroll.current) return
      const visible = reachedStation(platforms)
      if (visible <= reachedStop.current) return
      reachedStop.current = visible
      setReached(visible)
    }
    const onScroll = () => {
      holdForScroll.current = false
      note()
    }
    note()
    const observer = new IntersectionObserver(note, { threshold: [0, 0.5] })
    platforms.forEach((platform) => observer.observe(platform))
    window.addEventListener('scroll', onScroll, { capture: true, passive: true })
    window.addEventListener('resize', note)
    return () => {
      observer.disconnect()
      window.removeEventListener('scroll', onScroll, true)
      window.removeEventListener('resize', note)
    }
  }, [complete, days.length, reducedMotion, vertical])

  useEffect(() => {
    if (!vertical || reducedMotion || autoPlayed.current || reached < 0) return
    autoPlayed.current = true
    setPlayback({ phase: 'reset' })
  }, [reached, reducedMotion, vertical])

  useEffect(() => {
    if (phase === 'idle' || phase === 'complete') return
    const frame = nextJourneyFrame({
      playback,
      day,
      reached,
      total: days.length,
      vertical,
      reducedMotion,
    })
    if (!frame) return
    const timer = window.setTimeout(() => setPlayback(frame.playback), frame.delay)
    return () => window.clearTimeout(timer)
  }, [day, days.length, phase, playback, reached, reducedMotion, vertical])

  function toggle() {
    autoPlayed.current = true
    if (reducedMotion) {
      setPlayback({ phase: 'idle', day: (day + 1) % days.length })
    } else if (playing) {
      setPlayback({ phase: 'complete', day: Math.max(day, 0) })
    } else if (vertical) {
      holdForScroll.current = true
      reachedStop.current = -1
      setReached(-1)
      setPlayback({ phase: 'reset' })
    } else {
      setPlayback({ phase: 'reset' })
    }
  }

  function showStation(index: number) {
    autoPlayed.current = true
    setPlayback({ phase: phase === 'idle' ? 'idle' : 'complete', day: index })
  }

  function viewStudent(id: string, pattern: string, dot: SVGGElement) {
    if (!adminUserId) return
    detailsRequest.current?.abort()
    const controller = new AbortController()
    detailsRequest.current = controller
    selectedDot.current = dot
    autoPlayed.current = true
    if (playing) setPlayback({ phase: 'complete', day: Math.max(day, 0) })
    setSelection({ pattern, details: { kind: 'loading' } })

    const query = new URLSearchParams({ studentId: id })
    void accountFetch(
      `${adminJourneyPath}?${query}`,
      adminUserId,
      undefined,
      undefined,
      undefined,
      controller.signal,
    )
      .then(async (response) => {
        if (!response.ok) throw new Error('Dawn student unavailable')
        const { student } = studentDetailsSchema.parse(await response.json())
        if (!controller.signal.aborted) {
          setSelection({
            pattern,
            details: student ? { kind: 'ready', student } : { kind: 'unavailable' },
          })
        }
      })
      .catch(() => {
        if (!controller.signal.aborted) {
          setSelection({ pattern, details: { kind: 'unavailable' } })
        }
      })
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
  const upcomingWidth = 68
  const openWidth = 720 - (days.length - open - 1) * upcomingWidth
  const openSpan = open * layout.step + layout.platformWidth
  const cameraZoom = Math.min([1.36, 1.21, 1][open] ?? 3 / (open + 1), (openWidth - 14) / openSpan)
  const cameraCenter = (days[0].x + days[open].x) / 2
  const cameraX = (ar ? 720 - openWidth / 2 : openWidth / 2) - cameraCenter * cameraZoom
  // Zoom inside a fixed frame so the legend and the rest of the homepage stay put.
  const frameHeight = 316
  const cameraY = frameHeight / 2 - (layout.platformY + layout.platformHeight / 2) * cameraZoom
  const camera = vertical ? undefined : `translate(${cameraX} ${cameraY}) scale(${cameraZoom})`
  const headerScale = vertical ? 1 : cameraZoom
  const headerWidth = (vertical ? 124 : 64) / headerScale
  const headerHeight = (vertical ? 56 : 60) / headerScale
  const headerLeft = -headerWidth / 2
  const headerTop = vertical ? -8 : (layout.dateY + layout.markerY) / 2 - 5 - headerHeight / 2
  const markerTarget = vertical ? ` M${ar ? 102 : -158} 20h56v56h-56z` : ''
  const headerTarget = `M${headerLeft} ${headerTop}h${headerWidth}v${headerHeight}h${-headerWidth}z${markerTarget}`
  const dots = days[day]?.dots ?? initial
  const heldAtStop = days[day]?.heldAtStop ?? []
  const compactCountY = layout.dateY + (vertical ? 28 : 49)
  const compactStops = heldAtStop.slice(0, day).map((count) => count === 0)
  const compactSpace = layout.countY - compactCountY
  // Portrait needs room for held groups, the current grid and the next reveal.
  // Reserve the busiest frame, using spare upcoming dates as compact scroll targets.
  const reservedGrids = Math.max(
    ...days.map(
      ({ heldAtStop }, index) =>
        heldAtStop.filter(Boolean).length + (index === days.length - 1 ? 1 : 2),
    ),
  )
  const compactSlots = days.length - reservedGrids
  const portraitHeight = days[days.length - 1].y + layout.gainY + 10 - compactSlots * compactSpace
  if (vertical) {
    let remaining = compactSlots - compactStops.filter(Boolean).length
    for (let index = days.length - 1; index > day && remaining > 0; index--) {
      if (index === open) continue
      compactStops[index] = true
      remaining--
    }
  }
  const stations = days.map((station, index) => {
    const offsetY = vertical
      ? compactStops.slice(0, index).filter(Boolean).length * compactSpace
      : 0
    // Keep unrevealed dates within the viewport while the camera follows the open platforms.
    const upcomingX = openWidth + (index - open - 0.5) * upcomingWidth
    const x =
      vertical || index <= open
        ? station.x
        : ((ar ? 720 - upcomingX : upcomingX) - cameraX) / cameraZoom
    return { ...station, x, compact: compactStops[index] ?? false, offsetY, y: station.y - offsetY }
  })
  const showPlayback = !reducedMotion || days.length > 1

  return (
    <>
      {(showPlayback || adminUserId) && (
        <div className="dawn-journey-controls">
          {showPlayback && (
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
          {adminUserId && (
            <Suspense fallback={null}>
              <DawnJourneyExport userId={adminUserId} language={language} />
            </Suspense>
          )}
          {adminUserId && (
            <DawnMissedReport dates={data.dates} userId={adminUserId} language={language} />
          )}
        </div>
      )}
      <svg
        ref={chart}
        role="group"
        aria-labelledby={`${chartId}-title`}
        aria-describedby={`${chartId}-details`}
        className="dawn-journey-chart"
        data-journey-orientation={vertical ? 'vertical' : 'horizontal'}
        data-playback={phase}
        viewBox={vertical ? `0 0 320 ${portraitHeight}` : `0 0 720 ${frameHeight}`}
      >
        <title id={`${chartId}-title`}>{c.title}</title>
        <desc id={`${chartId}-details`}>
          {c.description}{' '}
          {days
            .map(({ date, present }, index) => {
              const lost = heldAtStop[index]
              return `${dateLong.format(new Date(date))}: ${c.present(number.format(present))}.${lost ? ` ${c.lost(number.format(lost))}.` : ''}`
            })
            .join(' ')}
        </desc>
        <g className="dawn-journey-camera" transform={camera}>
          <line
            className="dawn-journey-axis"
            x1={stations[0].x + markerX}
            y1={stations[0].y + layout.markerY}
            x2={stations[open].x + markerX}
            y2={stations[open].y + layout.markerY}
          />
          {stations.map(({ date, x, y, present, joinedAtStop, compact }, index) => (
            <g
              key={date}
              transform={`translate(${x} ${y})`}
              className="dawn-journey-station"
              data-journey-station={index}
              data-open={index <= open}
              data-current={index === open}
            >
              {/* Compact stops keep a scroll target for replay and portrait playback. */}
              <rect
                ref={index === 0 ? firstStation : undefined}
                className={compact ? undefined : 'dawn-journey-platform'}
                fill={compact ? 'none' : undefined}
                x={-layout.platformWidth / 2}
                y={compact ? layout.dateY : layout.platformY}
                width={layout.platformWidth}
                height={compact ? compactCountY - layout.dateY : layout.platformHeight}
                rx="13"
              />
              <g
                className="dawn-journey-station-trigger"
                role="button"
                tabIndex={0}
                aria-label={c.goToDate(dateLong.format(new Date(date)))}
                aria-current={index === open ? 'step' : undefined}
                onClick={() => showStation(index)}
                onKeyDown={(event) => {
                  if (event.key !== 'Enter' && event.key !== ' ') return
                  event.preventDefault()
                  if (!event.repeat) showStation(index)
                }}
              >
                <path className="dawn-journey-target" d={headerTarget} />
                <text
                  className="dawn-journey-date"
                  y={layout.dateY}
                  textAnchor="middle"
                  direction="ltr"
                >
                  {`${number.format(Number(date.slice(8)))}/${number.format(Number(date.slice(5, 7)))}`}
                </text>
                <circle className="dawn-journey-marker" cx={markerX} cy={layout.markerY} r="7" />
              </g>
              <text
                className="dawn-journey-count"
                y={compact ? compactCountY : layout.countY}
                textAnchor="middle"
                direction={ar ? 'rtl' : 'ltr'}
                aria-hidden={index > open}
              >
                {c.present(number.format(present))}
              </text>
              {index <= open && joinedAtStop > 0 && (
                <text
                  className="dawn-journey-gain"
                  y={compact ? compactCountY + layout.gainY - layout.countY : layout.gainY}
                  textAnchor="middle"
                  direction={ar ? 'rtl' : 'ltr'}
                >
                  {c.joined(number.format(joinedAtStop))}
                </text>
              )}
            </g>
          ))}
          {stations.slice(1, day + 1).map(({ date, x, y }, index) => {
            const lost = heldAtStop[index]
            if (!lost) return null
            const previous = stations[index]
            return (
              <text
                key={date}
                className="dawn-journey-loss"
                x={(previous.x + x) / 2}
                y={vertical ? (previous.y + layout.countY + y + layout.dateY) / 2 : layout.countY}
                dominantBaseline={vertical ? 'central' : undefined}
                textAnchor="middle"
                direction={ar ? 'rtl' : 'ltr'}
              >
                {c.lost(number.format(lost))}
              </text>
            )
          })}
          {dots.map((point, index) => {
            const { id, pattern, firstDay } = points[index]
            const station = stations[point.stop === -1 ? firstDay : point.stop]
            const interactive = adminUserId !== null && id !== null && point.status !== 'unseen'
            return (
              <g
                key={id ?? index}
                className="dawn-journey-dot"
                data-journey-dot={index + 1}
                data-status={point.status}
                data-stop={point.stop}
                transform={`translate(${point.x} ${point.y - station.offsetY})`}
                role={interactive ? 'button' : undefined}
                tabIndex={interactive ? 0 : undefined}
                aria-label={interactive ? c.selectDot(number.format(index + 1)) : undefined}
                aria-haspopup={interactive ? 'dialog' : undefined}
                aria-hidden={interactive ? undefined : true}
                onClick={
                  interactive ? (event) => viewStudent(id, pattern, event.currentTarget) : undefined
                }
                onKeyDown={
                  interactive
                    ? (event) => {
                        if (event.key !== 'Enter' && event.key !== ' ') return
                        event.preventDefault()
                        if (!event.repeat) viewStudent(id, pattern, event.currentTarget)
                      }
                    : undefined
                }
              >
                {interactive && (
                  <ellipse
                    className="dawn-journey-target"
                    rx={point.hitWidth}
                    ry={point.hitHeight}
                    aria-hidden="true"
                  />
                )}
                <circle className="dawn-journey-halo" r={point.haloRadius} />
                <circle className="dawn-journey-core" r={point.dotRadius} />
              </g>
            )
          })}
        </g>
      </svg>
      <footer className="dawn-journey-footer">
        <ul className="dawn-journey-legend" aria-label={c.legendLabel}>
          {legendStatuses.map((status) => (
            <li key={status}>
              <svg
                className="dawn-journey-swatch"
                data-status={status}
                viewBox="-11 -11 22 22"
                aria-hidden="true"
              >
                <circle className="dawn-journey-halo" r="9.8" />
                <circle className="dawn-journey-core" r="6.4" />
              </svg>
              {c.legend[status]}
            </li>
          ))}
        </ul>
        <dl className="dawn-journey-stats">
          <div>
            <dt>{c.participants}</dt>
            <dd>{number.format(summary.participants)}</dd>
          </div>
          <div>
            <dt>{c.peakDay}</dt>
            <dd>{number.format(summary.peakDay)}</dd>
          </div>
          {summary.continuity !== null && (
            <div>
              <dt>{c.continuity}</dt>
              <dd>
                {new Intl.NumberFormat(locale, { style: 'percent' }).format(summary.continuity)}
              </dd>
            </div>
          )}
        </dl>
      </footer>
      {adminUserId && (
        <Dialog.Root
          open={selection !== null}
          onOpenChange={(open) => {
            if (open) return
            detailsRequest.current?.abort()
            setSelection(null)
          }}
          onOpenChangeComplete={(open) => {
            if (!open) {
              selectedDot.current?.focus({ preventScroll: true })
              selectedDot.current = null
            }
          }}
        >
          <Dialog.Portal>
            <Dialog.Backdrop className="fixed inset-0 z-40 bg-black/50" />
            <Dialog.Popup
              className="dawn-journey-details"
              finalFocus={false}
              dir={ar ? 'rtl' : 'ltr'}
            >
              <div className="dawn-journey-details-header">
                <Dialog.Title>{c.studentAttendance}</Dialog.Title>
                <Dialog.Close className="dawn-journey-close" aria-label={c.close} title={c.close}>
                  <X size={20} aria-hidden="true" />
                </Dialog.Close>
              </div>
              {selection?.details.kind === 'loading' && <p role="status">{c.studentLoading}</p>}
              {selection?.details.kind === 'unavailable' && (
                <p role="status">{c.studentUnavailable}</p>
              )}
              {selection?.details.kind === 'ready' && (
                <>
                  <p className="dawn-journey-student-name">
                    <bdi>{studentDisplayName(selection.details.student)}</bdi>
                  </p>
                  {selection.details.student.group && (
                    <dl className="dawn-journey-group">
                      <dt>{c.group}</dt>
                      <dd>
                        <bdi>{selection.details.student.group}</bdi>
                      </dd>
                    </dl>
                  )}
                  <ul className="dawn-journey-student-days">
                    {data.dates.map((date, index) => (
                      <li key={date}>
                        <time dateTime={date}>{dateLong.format(new Date(date))}</time>
                        <span>
                          {selection.pattern[index] === '1'
                            ? c.studentPresent
                            : c.studentUnrecorded}
                        </span>
                      </li>
                    ))}
                  </ul>
                </>
              )}
            </Dialog.Popup>
          </Dialog.Portal>
        </Dialog.Root>
      )}
    </>
  )
}

function JourneyContent({
  publicState,
  adminUserId,
  language,
}: {
  publicState: RequestState
  adminUserId: string | null
  language: Language
}) {
  const [adminData, setAdminData] = useState<z.infer<typeof adminJourneySchema> | null>(null)
  useEffect(() => {
    if (!adminUserId) return
    const controller = new AbortController()
    const { signal } = controller
    void accountFetch(adminJourneyPath, adminUserId, undefined, undefined, undefined, signal)
      .then(async (response) => {
        if (!response.ok) return
        const data = adminJourneySchema.parse(await response.json())
        if (!signal.aborted) setAdminData(data)
      })
      .catch(() => {
        // Keep showing the anonymous chart if the private list is unavailable.
      })
    return () => controller.abort()
  }, [adminUserId])

  const c = copy[language]
  if (adminData) {
    if (adminData.dates.length > 0) {
      return (
        <JourneyChart key="admin" data={adminData} language={language} adminUserId={adminUserId} />
      )
    }
    return (
      <p className="dawn-journey-status" role="status">
        {c.empty}
      </p>
    )
  }
  if (publicState.kind === 'ready' && publicState.data.dates.length > 0) {
    return (
      <JourneyChart key="public" data={publicState.data} language={language} adminUserId={null} />
    )
  }
  return (
    <p className="dawn-journey-status" role="status">
      {publicState.kind === 'ready' ? c.empty : c[publicState.kind]}
    </p>
  )
}

export function DawnAttendanceJourney({
  language,
  adminUserId,
}: {
  language: Language
  adminUserId: string | null
}) {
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
      <JourneyContent
        key={adminUserId ?? 'public'}
        publicState={state}
        adminUserId={adminUserId}
        language={language}
      />
    </section>
  )
}
