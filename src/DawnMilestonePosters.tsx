import { Button } from '@base-ui/react/button'
import { Download } from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { z } from 'zod'
import { dawnCalloutArt, type DawnArtwork } from './dawnCalloutArt'
import { DawnPosterMotion } from './DawnCallouts'
import { drawMilestone, layoutMilestone, paintMilestoneScene } from './milestonePosterCanvas'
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
  { days: 9, artwork: 'arch' },
  { days: 8, artwork: 'gate' },
]

function PosterDownload({
  filename,
  label,
  language,
  paint,
}: {
  filename: string
  label: string
  language: Language
  paint: () => HTMLCanvasElement
}) {
  const [failed, setFailed] = useState(false)
  const download = () => {
    if (!navigator.onLine) return
    try {
      const link = document.createElement('a')
      link.href = paint().toDataURL('image/png')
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
        className="home-callout-motion"
        title={label}
        aria-label={label}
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
  fontReady,
}: (typeof illustrations)[number] & {
  names: string[]
  dates: string
  language: Language
  adminUserId: string | null
  fontReady: boolean
}) {
  const canvas = useRef<HTMLCanvasElement>(null)
  const [roof, setRoof] = useState<HTMLImageElement>()
  const [playing, setPlaying] = useState(false)
  const ar = language === 'ar'
  const number = new Intl.NumberFormat(ar ? 'ar-SY-u-nu-arab' : 'en')
  const heading = ar
    ? `حضور ${number.format(days)} من ${number.format(10)}`
    : `${days} of 10 mornings`
  const count = ar
    ? `عدد الطلاب ${number.format(names.length)}`
    : `${names.length} ${names.length === 1 ? 'student' : 'students'}`
  const { title, message, description, namedDescription } = dawnCalloutArt[artwork][language]
  // Re-measure once the poster fonts finish loading.
  const scene = useMemo(
    () => layoutMilestone(artwork, names, language, fontReady),
    [artwork, names, language, fontReady],
  )

  useEffect(() => {
    if (artwork !== 'tower') return
    let active = true
    const still = new Image()
    still.src = '/brand/ashbal/dawn-callouts/tower.webp'
    void still
      .decode()
      .then(() => {
        if (active) setRoof(still)
      })
      .catch(() => undefined)
    return () => {
      active = false
    }
  }, [artwork])

  useEffect(() => {
    if (canvas.current) paintMilestoneScene(canvas.current, scene, roof)
  }, [roof, scene])

  return (
    <article className="dawn-poster" data-dawn-milestone={days}>
      <div className="dawn-poster-plate">
        <header className="dawn-poster-heading">
          <div>
            <h3>{title}</h3>
            <p className="dawn-poster-days">{heading}</p>
            {names.length > 0 && <p className="dawn-poster-count">{count}</p>}
          </div>
          <div className="dawn-poster-actions">
            <DawnPosterMotion
              language={language}
              title={title}
              playing={playing}
              onToggle={() => setPlaying((current) => !current)}
            />
            {adminUserId && names.length > 0 && (
              <PosterDownload
                key={adminUserId}
                filename={`dawn-milestone-${days}.png`}
                label={ar ? `تنزيل ${heading}` : `Download ${heading}`}
                language={language}
                paint={() => drawMilestone({ scene, roof, title, heading, count, dates })}
              />
            )}
          </div>
        </header>
        <div
          className="dawn-poster-scene"
          data-dawn-poster-scene={artwork}
          data-dawn-poster-playing={playing}
          style={{ aspectRatio: `${scene.width} / ${scene.height}` }}
        >
          <canvas
            ref={canvas}
            role="img"
            aria-label={names.length ? namedDescription : description}
          />
          {scene.lamps.map(([x, y], index) => (
            <span
              key={x}
              className="dawn-poster-lamp"
              data-dawn-lamp
              aria-hidden="true"
              style={{
                left: `${(x / scene.width) * 100}%`,
                top: `${(y / scene.height) * 100}%`,
                animationDelay: `${-index * 0.19}s`,
              }}
            />
          ))}
          {names.length > 0 && (
            <ul className="dawn-poster-names" role="list" aria-label={heading}>
              {scene.rows.flatMap(({ tiles }, row) =>
                tiles.map(({ name, x, y, width, height, scale }, column) => (
                  <li
                    key={`${row}-${column}`}
                    data-dawn-name-row={row}
                    style={{
                      left: `${(x / scene.width) * 100}%`,
                      top: `${(y / scene.height) * 100}%`,
                      width: `${(width / scene.width) * 100}%`,
                      height: `${(height / scene.height) * 100}%`,
                      fontSize: `${(scene.size / scene.width) * 100}cqi`,
                    }}
                  >
                    <bdi style={{ transform: `translate(-50%, -50%) scaleX(${scale})` }}>
                      {name}
                    </bdi>
                  </li>
                )),
              )}
            </ul>
          )}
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
  const [fontReady, setFontReady] = useState(false)
  useEffect(() => {
    let active = true
    void Promise.allSettled([
      document.fonts.load('600 16px "Ashbal Plex Arabic"', 'برج المواظبة'),
      document.fonts.load('600 16px "Ashbal Plex"', 'Dawn'),
    ]).then(() => {
      if (active) setFontReady(true)
    })
    return () => {
      active = false
    }
  }, [])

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
      illustrations.map((illustration) => ({
        ...illustration,
        names: (data?.students ?? [])
          .filter(({ days }) => days === illustration.days)
          .map(({ name }) => name),
      })),
    [data],
  )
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
        {groups.map((group) => (
          <Poster
            key={group.days}
            {...group}
            dates={dates}
            language={language}
            adminUserId={adminUserId}
            fontReady={fontReady}
          />
        ))}
      </div>
    </section>
  )
}
