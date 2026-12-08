export const dawnCalloutArt = {
  kite: {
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
  tower: {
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
  tea: {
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
}

export type DawnArtwork = keyof typeof dawnCalloutArt

export function dawnArtworkSource(artwork: DawnArtwork, playing = false) {
  return `/brand/ashbal/dawn-callouts/${artwork}${playing ? '-motion' : ''}.webp`
}
