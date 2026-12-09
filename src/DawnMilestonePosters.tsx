import { Button } from '@base-ui/react/button'
import { Download, Pause, Play } from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { z } from 'zod'
import { dawnCalloutArt, type DawnArtwork } from './dawnCalloutArt'
import { LanternArc } from './LanternArc'
import type { Language } from './useLanguage'
import './dawn-milestone-posters.css'

const responseSchema = z.strictObject({
  dates: z.array(z.iso.date()),
  students: z.array(
    z.strictObject({
      name: z.string(),
      days: z.union([z.literal(8), z.literal(9), z.literal(10)]),
    }),
  ),
})
type Data = z.infer<typeof responseSchema>
const tiers = [
  { days: 10, artwork: 'tower' },
  { days: 9, artwork: 'arch' },
  { days: 8, artwork: 'gate' },
] satisfies { days: Data['students'][number]['days']; artwork: DawnArtwork }[]
const totalMornings = 10
const copy = {
  en: {
    title: 'Dawn milestone posters',
    description: 'Attendance and commitment levels',
    pause: 'Pause lantern animation',
    resume: 'Resume lantern animation',
  },
  ar: {
    title: 'لوحات إنجاز رجال الفجر',
    description: 'مستويات الحضور والالتزام',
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
  days: Data['students'][number]['days']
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
  artwork,
  names,
  dates,
  language,
  adminUserId,
  paused,
}: (typeof tiers)[number] & {
  names: string[]
  dates: string
  language: Language
  adminUserId: string | null
  paused: boolean
}) {
  const ar = language === 'ar'
  const number = new Intl.NumberFormat(ar ? 'ar-SY-u-nu-arab' : 'en')
  const heading = ar
    ? `حضور ${number.format(days)} من ${number.format(totalMornings)}`
    : `${days} of ${totalMornings} mornings`
  const count = ar
    ? `عدد الطلاب ${number.format(names.length)}`
    : `${names.length} ${names.length === 1 ? 'student' : 'students'}`
  const { title, message } = dawnCalloutArt[artwork][language]

  return (
    <article className="dawn-poster" data-dawn-milestone={days}>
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

  useEffect(() => {
    let request: AbortController | undefined
    const refresh = () => {
      request?.abort()
      const controller = new AbortController()
      request = controller
      const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(15_000)])
      void fetch('/api/public/dawn-milestones', { credentials: 'omit', signal })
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

  const groups = useMemo(
    () =>
      tiers.map((tier) => ({
        ...tier,
        names: (data?.students ?? [])
          .filter(({ days }) => days === tier.days)
          .map(({ name }) => name),
      })),
    [data],
  )
  const ar = language === 'ar'
  const labels = copy[language]
  const motionLabel = paused ? labels.resume : labels.pause
  const MotionIcon = paused ? Play : Pause
  const dateFormat = new Intl.DateTimeFormat(ar ? 'ar-SY-u-nu-arab' : 'en-GB', {
    dateStyle: 'medium',
    timeZone: 'UTC',
  })
  const first = data?.dates[0]
  const last = data?.dates.at(-1)
  const dates = first && last ? dateFormat.formatRange(new Date(first), new Date(last)) : ''

  return (
    <section
      className="dawn-posters home-wrap"
      dir="rtl"
      aria-labelledby="dawn-milestone-posters-title"
      data-dawn-milestone-posters
      data-dawn-motion={paused ? 'paused' : 'playing'}
    >
      <header className="dawn-posters-header">
        <div>
          <h2 id="dawn-milestone-posters-title">
            <bdi>{labels.title}</bdi>
          </h2>
          <p className="dawn-posters-meta">
            {dates && <bdi>{dates}</bdi>}
            <bdi>{labels.description}</bdi>
          </p>
        </div>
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
      <div className="dawn-poster-grid">
        {groups.map((group) => (
          <HonorRollCard
            key={group.days}
            {...group}
            {...{ dates, language, adminUserId, paused }}
          />
        ))}
      </div>
    </section>
  )
}
