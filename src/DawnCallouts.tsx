import { Button } from '@base-ui/react/button'
import { Play, Square } from 'lucide-react'
import { useState } from 'react'
import type { Language } from './useLanguage'

const callouts = [
  {
    artwork: 'kite',
    en: {
      title: 'We continue from here',
      message:
        'Welcome to everyone who joined us recently. Every new beginning brings its own joy.',
      description: 'A runner flies a kite as the sun rises.',
    },
    ar: {
      title: 'من هنا نكمل',
      message: 'أهلًا بكل من بدأ معنا مؤخرًا. لكل بداية فرحتها.',
      description: 'شخص يركض بطائرة ورقية مع شروق الشمس.',
    },
  },
  {
    artwork: 'tower',
    en: {
      title: 'The tower of steady practice',
      message:
        'Two steps begin a habit. With each gathering the tower grows. We continue together at the next dawn gathering.',
      description: 'A tower rises at dawn, its windows glowing.',
    },
    ar: {
      title: 'برج المواظبة',
      message: 'خطوتان تبنيان عادة. مع كل لقاء يعلو البناء. نكمل معًا في الفجر القادم.',
      description: 'برج يعلو عند الفجر وتضيء نوافذه.',
    },
  },
  {
    artwork: 'tea',
    en: {
      title: 'There’s a place for you',
      message: 'There’s a place for you at the next gathering. We’d love to see you again.',
      description: 'Steam rises from two cups of tea beside an empty chair.',
    },
    ar: {
      title: 'مكانك بيننا',
      message: 'في اللقاء القادم مكانٌ لك. يسعدنا أن نراك من جديد.',
      description: 'بخار يتصاعد من كوبَي شاي بجوار كرسي فارغ.',
    },
  },
]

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

function DawnCallout({
  callout,
  language,
}: {
  callout: (typeof callouts)[number]
  language: Language
}) {
  const [playing, setPlaying] = useState(false)
  const { title, message, description } = callout[language]
  const { play, stop } = labels[language]
  const motionLabel = `${playing ? stop : play} «${title}»`
  const MotionIcon = playing ? Square : Play
  const image = `/brand/ashbal/dawn-callouts/${callout.artwork}${playing ? '-motion' : ''}.webp`

  return (
    <article>
      <img
        src={image}
        alt={description}
        width={680}
        height={470}
        loading="lazy"
        decoding="async"
        onError={playing ? () => setPlaying(false) : undefined}
      />
      <div className="home-callout-header">
        <h3>{title}</h3>
        <Button
          className="home-callout-motion"
          aria-label={motionLabel}
          title={motionLabel}
          onClick={() => setPlaying((current) => !current)}
        >
          <MotionIcon size={20} aria-hidden="true" />
        </Button>
      </div>
      <p>{message}</p>
    </article>
  )
}

export function DawnCallouts({ language }: { language: Language }) {
  return (
    <section
      id="dawn-callouts"
      className="home-callouts home-wrap"
      aria-labelledby="dawn-callouts-title"
    >
      <h2 id="dawn-callouts-title">{labels[language].heading}</h2>
      <div className="home-callout-grid">
        {callouts.map((callout) => (
          <DawnCallout key={callout.artwork} callout={callout} language={language} />
        ))}
      </div>
    </section>
  )
}
