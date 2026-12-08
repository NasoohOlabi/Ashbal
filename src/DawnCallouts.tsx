import { Button } from '@base-ui/react/button'
import { Play, Square } from 'lucide-react'
import { useState, type ReactNode } from 'react'
import { dawnArtworkSource, dawnCalloutArt, type DawnArtwork } from './dawnCalloutArt'
import type { Language } from './useLanguage'

const artworkOrder: DawnArtwork[] = ['kite', 'tower', 'tea']

const labels = {
  en: {
    heading: 'Between dawn gatherings',
    play: 'Play animation for',
    stop: 'Stop animation for',
  },
  ar: {
    heading: 'بين لقاءات الفجر',
    play: 'تشغيل الحركة في',
    stop: 'إيقاف الحركة في',
  },
}

export function DawnCalloutArtwork({
  artwork,
  language,
  details,
  actions,
}: {
  artwork: DawnArtwork
  language: Language
  details?: ReactNode
  actions?: ReactNode
}) {
  const [playing, setPlaying] = useState(false)
  const { title, description } = dawnCalloutArt[artwork][language]
  const { play, stop } = labels[language]
  const motionLabel = `${playing ? stop : play} «${title}»`
  const MotionIcon = playing ? Square : Play

  return (
    <>
      <div className="home-callout-picture">
        <img
          src={dawnArtworkSource(artwork, playing)}
          alt={description}
          width={680}
          height={470}
          loading="lazy"
          decoding="async"
          onError={playing ? () => setPlaying(false) : undefined}
        />
      </div>
      <div className="home-callout-header">
        <div>
          <h3>{title}</h3>
          {details}
        </div>
        <div className="home-callout-actions">
          <Button
            className="home-callout-motion"
            aria-label={motionLabel}
            title={motionLabel}
            onClick={() => setPlaying((current) => !current)}
          >
            <MotionIcon
              size={20}
              aria-hidden="true"
              className={playing ? undefined : 'home-callout-play-icon'}
            />
          </Button>
          {actions}
        </div>
      </div>
    </>
  )
}

export function DawnCallouts({
  language,
  artwork = artworkOrder,
}: {
  language: Language
  artwork?: DawnArtwork[]
}) {
  if (!artwork.length) return null
  return (
    <section
      id="dawn-callouts"
      className="home-callouts home-wrap"
      aria-labelledby="dawn-callouts-title"
    >
      <h2 id="dawn-callouts-title">{labels[language].heading}</h2>
      <div className="home-callout-grid">
        {artworkOrder
          .filter((item) => artwork.includes(item))
          .map((item) => (
            <article key={item}>
              <DawnCalloutArtwork artwork={item} language={language} />
              <p>{dawnCalloutArt[item][language].message}</p>
            </article>
          ))}
      </div>
    </section>
  )
}
