import { Button } from '@base-ui/react/button'
import { Download } from 'lucide-react'
import { useEffect, useRef, useState, type CSSProperties } from 'react'
import { z } from 'zod'
import { dawnArtworkSource, dawnCalloutArt, type DawnArtwork } from './dawnCalloutArt'
import { DawnCalloutArtwork, DawnCallouts } from './DawnCallouts'
import { drawMilestone, towerNamePositions } from './milestonePosterCanvas'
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
const illustrations: { days: Data['students'][number]['days']; artwork: DawnArtwork }[] = [
  { days: 10, artwork: 'tower' },
  { days: 9, artwork: 'kite' },
  { days: 8, artwork: 'tea' },
]

function PosterDownload({
  filename,
  label,
  language,
  artwork,
  paint,
}: {
  filename: string
  label: string
  language: Language
  artwork: DawnArtwork
  paint: (image: HTMLImageElement) => HTMLCanvasElement
}) {
  const [image, setImage] = useState<HTMLImageElement>()
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    let active = true
    const still = new Image()
    still.src = dawnArtworkSource(artwork)
    void Promise.all([still.decode(), document.fonts.ready])
      .then(() => {
        if (active) setImage(still)
      })
      .catch(() => {
        if (active) setFailed(true)
      })
    return () => {
      active = false
    }
  }, [artwork])

  const download = () => {
    if (!image || !navigator.onLine) return
    try {
      const link = document.createElement('a')
      link.href = paint(image).toDataURL('image/png')
      if (link.href === 'data:,') throw new Error('PNG unavailable')
      link.download = filename
      link.click()
      setFailed(false)
    } catch {
      setFailed(true)
    }
  }

  return (
    <>
      <Button
        type="button"
        className="home-callout-motion dawn-poster-download"
        title={label}
        aria-label={label}
        disabled={!image}
        onClick={download}
      >
        <Download size={20} aria-hidden="true" />
      </Button>
      {failed && (
        <p role="alert" className="dawn-poster-error">
          {language === 'ar' ? 'تعذّر تنزيل الصورة' : 'Could not download the image'}
        </p>
      )}
    </>
  )
}

function Poster({
  days,
  artwork,
  names,
  dates,
  language,
  adminUserId,
}: (typeof illustrations)[number] & {
  names: string[]
  dates: string
  language: Language
  adminUserId: string | null
}) {
  const plate = useRef<HTMLDivElement>(null)
  const ar = language === 'ar'
  const number = new Intl.NumberFormat(ar ? 'ar-SY-u-nu-arab' : 'en')
  const heading = ar ? `${number.format(days)} أيام حضور` : `${days} attendance days`
  const count = ar
    ? `عدد الطلاب ${number.format(names.length)}`
    : `${names.length} ${names.length === 1 ? 'student' : 'students'}`
  const { title, message } = dawnCalloutArt[artwork][language]
  const tower = artwork === 'tower'
  const positions = tower ? towerNamePositions(names.length) : []
  const details = (
    <div className="dawn-poster-summary">
      <h4>{heading}</h4>
      <p>{count}</p>
    </div>
  )
  const download = adminUserId && (
    <PosterDownload
      key={adminUserId}
      filename={`dawn-milestone-${days}.png`}
      label={ar ? `تنزيل ${heading}` : `Download ${heading}`}
      language={language}
      artwork={artwork}
      paint={(image) => {
        if (!plate.current) throw new Error('Poster unavailable')
        return drawMilestone({
          image,
          tower,
          theme: getComputedStyle(plate.current),
          names,
          title,
          heading,
          count,
          dates,
          language,
        })
      }}
    />
  )

  return (
    <article className="dawn-poster" data-dawn-milestone={days}>
      <div className="dawn-poster-plate" ref={plate}>
        <div className="dawn-poster-scene">
          <DawnCalloutArtwork
            artwork={artwork}
            language={language}
            details={tower ? details : undefined}
            actions={tower ? download : undefined}
          />
        </div>
        <div className="dawn-poster-roster">
          {!tower && (
            <div className="dawn-poster-heading">
              {details}
              {download}
            </div>
          )}
          <ul className="dawn-poster-names" role="list" aria-label={heading}>
            {names.map((name, index) => {
              const style: (CSSProperties & { '--tower-column': number }) | undefined = tower
                ? { '--tower-column': positions[index].column + 1 }
                : undefined
              return (
                <li key={`${name}-${index}`} style={style}>
                  <bdi>{name}</bdi>
                </li>
              )
            })}
          </ul>
        </div>
      </div>
      <p className="dawn-poster-message">{message}</p>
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

  const groups = illustrations.map((illustration) => ({
    ...illustration,
    names: (data?.students ?? [])
      .filter(({ days }) => days === illustration.days)
      .map(({ name }) => name),
  }))
  const named = groups.filter(({ names }) => names.length > 0)
  const otherArtwork = groups
    .filter(({ names }) => names.length === 0)
    .map(({ artwork }) => artwork)
  const ar = language === 'ar'
  const title = ar ? 'لوحات إنجاز رجال الفجر' : 'Dawn milestone posters'
  const dateFormat = new Intl.DateTimeFormat(ar ? 'ar-SY-u-nu-arab' : 'en-GB', {
    dateStyle: 'medium',
    timeZone: 'UTC',
  })
  const first = data?.dates[0]
  const last = data?.dates.at(-1)
  const dates = first && last ? dateFormat.formatRange(new Date(first), new Date(last)) : ''

  return (
    <>
      {named.length > 0 && (
        <section
          className="dawn-posters home-wrap"
          aria-labelledby="dawn-milestone-posters-title"
          data-dawn-milestone-posters
        >
          <header className="dawn-posters-header">
            <h2 id="dawn-milestone-posters-title">{title}</h2>
            {dates && <p>{dates}</p>}
          </header>
          <div className="dawn-poster-grid">
            {named.map((group) => (
              <Poster
                key={group.days}
                {...group}
                dates={dates}
                language={language}
                adminUserId={adminUserId}
              />
            ))}
          </div>
        </section>
      )}
      <DawnCallouts language={language} artwork={otherArtwork} />
    </>
  )
}
