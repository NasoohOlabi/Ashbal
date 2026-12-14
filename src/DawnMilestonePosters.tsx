import { Button } from '@base-ui/react/button'
import { DirectionProvider } from '@base-ui/react/direction-provider'
import { Tabs } from '@base-ui/react/tabs'
import { Download, Pause, Play } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { z } from 'zod'
import { dawnCalloutArt, type DawnArtwork } from './dawnCalloutArt'
import { LanternArc } from './LanternArc'
import { useDawnPeriod } from './queryState'
import type { Language } from './useLanguage'
import './dawn-milestone-posters.css'

const studentSchema = z.strictObject({ name: z.string(), days: z.int().positive() })
const periodSchema = z.strictObject({
  dates: z.array(z.iso.date()),
  students: z.array(studentSchema),
})
const legacyResponseSchema = periodSchema.extend({
  students: z.array(studentSchema.extend({ days: z.literal([8, 9, 10]) })),
})
const periodResponseSchema = z.strictObject({
  all: periodSchema,
  periods: z.array(periodSchema),
})
const responseSchema = z.union([periodResponseSchema, legacyResponseSchema])
type Data = z.infer<typeof responseSchema>
const tiers = ['tower', 'arch', 'gate'] satisfies DawnArtwork[]
const morningsPerPeriod = 10
const numberFormats = {
  en: new Intl.NumberFormat('en'),
  ar: new Intl.NumberFormat('ar-SY-u-nu-arab'),
}
const copy = {
  en: {
    title: 'Dawn milestone posters',
    description: 'Attendance and commitment levels',
    period: 'Milestone poster period',
    all: (days: string, count: number) => `All (${days} ${count === 1 ? 'day' : 'days'})`,
    range: (start: string, end: string) => `Days ${start}–${end}`,
    live: 'Period in progress',
    pause: 'Pause lantern animation',
    resume: 'Resume lantern animation',
  },
  ar: {
    title: 'لوحات إنجاز رجال الفجر',
    description: 'مستويات الحضور والالتزام',
    period: 'فترة لوحات الإنجاز',
    all: (days: string) => `الكل (${days} يومًا)`,
    range: (start: string, end: string) => `الأيام ${start}–${end}`,
    live: 'فترة جارية',
    pause: 'إيقاف حركة الفوانيس',
    resume: 'استئناف حركة الفوانيس',
  },
}

async function loadTowerRoof() {
  const roof = new Image()
  roof.src = '/brand/ashbal/dawn-callouts/tower.webp'
  try {
    await roof.decode()
    return roof
  } catch {
    return undefined
  }
}

function PosterDownload({
  artwork,
  days,
  names,
  dates,
  language,
  title,
  heading,
  count,
}: {
  days: number
  artwork: DawnArtwork
  names: string[]
  dates: string
  language: Language
  title: string
  heading: string
  count: string
}) {
  const [status, setStatus] = useState<'idle' | 'preparing' | 'failed'>('idle')
  const button = useRef<HTMLButtonElement>(null)
  const label = language === 'ar' ? `تنزيل ${heading}` : `Download ${heading}`

  async function download() {
    if (!navigator.onLine) return
    setStatus('preparing')
    try {
      const [{ drawMilestone, layoutMilestone }, roof] = await Promise.all([
        import('./milestonePosterCanvas'),
        artwork === 'tower' ? loadTowerRoof() : undefined,
        Promise.allSettled([
          document.fonts.load('600 16px "Ashbal Plex Arabic"', 'برج المواظبة'),
          document.fonts.load('600 16px "Ashbal Plex"', 'Dawn'),
        ]),
      ])
      if (!button.current) return
      if (!navigator.onLine) {
        setStatus('idle')
        return
      }
      const scene = layoutMilestone(artwork, names, language, true)
      const link = document.createElement('a')
      link.href = drawMilestone({ scene, roof, title, heading, count, dates }).toDataURL(
        'image/png',
      )
      if (link.href === 'data:,') throw new Error('PNG unavailable')
      link.download = `dawn-milestone-${days}.png`
      link.click()
      setStatus('idle')
    } catch {
      if (button.current) setStatus('failed')
    }
  }

  return (
    <>
      <Button
        ref={button}
        type="button"
        className="home-callout-motion dawn-poster-download"
        title={label}
        aria-label={label}
        disabled={status === 'preparing'}
        onClick={() => void download()}
      >
        <Download size={20} aria-hidden="true" />
      </Button>
      {status === 'failed' && (
        <p role="alert" className="dawn-poster-error" dir="auto">
          {language === 'ar' ? 'تعذّر تنزيل الصورة' : 'Could not download the image'}
        </p>
      )}
    </>
  )
}

function HonorRollCard({
  days,
  totalMornings,
  artwork,
  names,
  dates,
  language,
  adminUserId,
  paused,
}: {
  days: number
  totalMornings: number
  artwork: DawnArtwork
  names: string[]
  dates: string
  language: Language
  adminUserId: string | null
  paused: boolean
}) {
  const ar = language === 'ar'
  const number = numberFormats[language]
  const heading = ar
    ? `حضور ${number.format(days)} من ${number.format(totalMornings)}`
    : `${days} of ${totalMornings} ${totalMornings === 1 ? 'morning' : 'mornings'}`
  const count = ar
    ? `عدد الطلاب ${number.format(names.length)}`
    : `${names.length} ${names.length === 1 ? 'student' : 'students'}`
  const { title, message } = dawnCalloutArt[artwork][language]

  return (
    <article className="dawn-poster" data-dawn-milestone={days} data-dawn-artwork={artwork}>
      <header className="dawn-poster-heading">
        <div className="dawn-poster-actions">
          <span dir="ltr" className="dawn-poster-score">{`${days}/${totalMornings}`}</span>
          {adminUserId && names.length > 0 && (
            <PosterDownload
              key={adminUserId}
              {...{ artwork, days, names, dates, language, title, heading, count }}
            />
          )}
        </div>
        <h3>
          <bdi>{title}</bdi>
        </h3>
        <p className="dawn-poster-meta">
          <bdi>{heading}</bdi>
          <bdi>{count}</bdi>
        </p>
        <LanternArc litCount={days} total={totalMornings} tier={artwork} paused={paused} />
      </header>
      <div className="dawn-poster-body">
        {names.length > 0 && (
          <ul className="dawn-poster-names" role="list" aria-label={heading}>
            {names.map((name, index) => (
              <li key={`${name}-${index}`}>
                <bdi>{name}</bdi>
              </li>
            ))}
          </ul>
        )}
        <footer className="dawn-poster-message">
          <bdi>{message}</bdi>
        </footer>
      </div>
    </article>
  )
}

export function DawnMilestonePosters({
  adminUserId,
  language,
}: {
  adminUserId: string | null
  language: Language
}) {
  const [data, setData] = useState<Data>()
  const [paused, setPaused] = useState(false)
  const [requestedPeriod, setPeriod] = useDawnPeriod()

  useEffect(() => {
    let request: AbortController | undefined
    const refresh = () => {
      request?.abort()
      const controller = new AbortController()
      request = controller
      const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(15_000)])
      void fetch('/api/public/dawn-milestones?periods=1', { credentials: 'omit', signal })
        .then(async (response) => {
          if (!response.ok) throw new Error('Milestones unavailable')
          const result = responseSchema.parse(await response.json())
          if (!signal.aborted) setData(result)
        })
        .catch(() => {
          if (!controller.signal.aborted && navigator.onLine) setData(undefined)
        })
    }
    const pause = () => request?.abort()
    if (navigator.onLine) refresh()
    window.addEventListener('online', refresh)
    window.addEventListener('offline', pause)
    return () => {
      pause()
      window.removeEventListener('online', refresh)
      window.removeEventListener('offline', pause)
    }
  }, [])

  const periods =
    data && 'periods' in data && data.periods.length > 0 ? [data.all, ...data.periods] : []
  const selectedPeriod =
    requestedPeriod >= 0 && requestedPeriod < periods.length ? requestedPeriod : 1
  const period = periods.at(selectedPeriod)
  const active = period ?? (data && 'dates' in data ? data : undefined)
  const totalMornings = period?.dates.length || morningsPerPeriod
  const ar = language === 'ar'
  const labels = copy[language]
  const motionLabel = paused ? labels.resume : labels.pause
  const MotionIcon = paused ? Play : Pause
  const dateFormat = new Intl.DateTimeFormat(ar ? 'ar-SY-u-nu-arab' : 'en-GB', {
    dateStyle: 'medium',
    timeZone: 'UTC',
  })
  const first = active?.dates[0]
  const last = active?.dates.at(-1)
  const dates = first && last ? dateFormat.formatRange(new Date(first), new Date(last)) : ''
  const number = numberFormats[language]
  const cards = (
    <div className="dawn-poster-grid">
      {tiers.slice(0, totalMornings).map((artwork, index) => {
        const days = totalMornings - index
        const names = (active?.students ?? [])
          .filter((student) => student.days === days)
          .map(({ name }) => name)
        return (
          <HonorRollCard
            key={artwork}
            {...{ days, totalMornings, artwork, names, dates, language, adminUserId, paused }}
          />
        )
      })}
    </div>
  )

  return (
    <section
      className="dawn-posters home-wrap"
      dir="rtl"
      aria-labelledby="dawn-milestone-posters-title"
      data-dawn-milestone-posters
      data-dawn-motion={paused ? 'paused' : 'playing'}
    >
      <DirectionProvider direction={ar ? 'rtl' : 'ltr'}>
        <Tabs.Root
          value={selectedPeriod}
          onValueChange={(value) => {
            if (typeof value === 'number') setPeriod(value)
          }}
        >
          <header className="dawn-posters-header">
            <div className="dawn-posters-heading">
              <h2 id="dawn-milestone-posters-title">
                <bdi>{labels.title}</bdi>
              </h2>
              <p className="dawn-posters-meta">
                {dates && <bdi>{dates}</bdi>}
                <bdi>{labels.description}</bdi>
              </p>
            </div>
            {periods.length > 0 && (
              <Tabs.List
                className="dawn-posters-periods"
                aria-label={labels.period}
                dir={ar ? 'rtl' : 'ltr'}
                activateOnFocus
              >
                {periods.map(({ dates: periodDates }, index) => {
                  const live = index > 0 && periodDates.length < morningsPerPeriod
                  const end = index * morningsPerPeriod
                  return (
                    <Tabs.Tab
                      key={index}
                      value={index}
                      className="dawn-posters-period"
                      data-dawn-period={index}
                      aria-description={live ? labels.live : undefined}
                    >
                      {live && (
                        <span
                          className="dawn-period-live"
                          data-dawn-period-live
                          aria-hidden="true"
                        />
                      )}
                      <span>
                        {index === 0
                          ? labels.all(number.format(periodDates.length), periodDates.length)
                          : labels.range(
                              number.format(end - morningsPerPeriod + 1),
                              number.format(end),
                            )}
                      </span>
                    </Tabs.Tab>
                  )
                })}
              </Tabs.List>
            )}
            <Button
              type="button"
              className="home-callout-motion dawn-posters-motion"
              title={motionLabel}
              aria-label={motionLabel}
              onClick={() => setPaused((current) => !current)}
            >
              <MotionIcon
                size={20}
                aria-hidden="true"
                className={paused ? 'dawn-poster-play-icon' : undefined}
              />
            </Button>
          </header>
          {periods.length > 0
            ? periods.map((_, index) => (
                <Tabs.Panel key={index} value={index} keepMounted>
                  {index === selectedPeriod && cards}
                </Tabs.Panel>
              ))
            : cards}
        </Tabs.Root>
      </DirectionProvider>
    </section>
  )
}
