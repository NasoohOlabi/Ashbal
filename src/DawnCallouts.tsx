import { Button } from '@base-ui/react/button'
import { Play, Square } from 'lucide-react'
import type { Language } from './useLanguage'

const labels = {
  en: { play: 'Play animation for', stop: 'Stop animation for' },
  ar: { play: 'تشغيل الحركة في', stop: 'إيقاف الحركة في' },
}

export function DawnPosterMotion({
  language,
  title,
  playing,
  onToggle,
}: {
  language: Language
  title: string
  playing: boolean
  onToggle: () => void
}) {
  const { play, stop } = labels[language]
  const label = `${playing ? stop : play} «${title}»`
  const Icon = playing ? Square : Play
  return (
    <Button
      className="home-callout-motion"
      aria-label={label}
      aria-pressed={playing}
      title={label}
      onClick={onToggle}
    >
      <Icon
        aria-hidden="true"
        size={20}
        className={playing ? undefined : 'dawn-poster-play-icon'}
      />
    </Button>
  )
}
