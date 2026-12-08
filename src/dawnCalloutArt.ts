export const dawnCalloutArt = {
  kite: {
    en: {
      title: 'We continue from here',
      message:
        'Welcome to everyone who joined us recently. Every new beginning brings its own joy.',
      description: 'A runner flies a kite as the sun rises.',
      namedDescription: 'A runner flies a kite whose panels carry the students’ names.',
    },
    ar: {
      title: 'من هنا نكمل',
      message: 'أهلًا بكل من بدأ معنا مؤخرًا. لكل بداية فرحتها.',
      description: 'شخص يركض بطائرة ورقية مع شروق الشمس.',
      namedDescription: 'شخص يركض بطائرة ورقية تحمل أسماء الطلاب على أجزائها.',
    },
  },
  tower: {
    en: {
      title: 'The tower of steady practice',
      message:
        'Two steps begin a habit. With each gathering the tower grows. We continue together at the next dawn gathering.',
      description: 'A tower rises at dawn, its windows glowing.',
      namedDescription: 'The students’ names are the bricks of a tower under the dawn moon.',
    },
    ar: {
      title: 'برج المواظبة',
      message: 'خطوتان تبنيان عادة. مع كل لقاء يعلو البناء. نكمل معًا في الفجر القادم.',
      description: 'برج يعلو عند الفجر وتضيء نوافذه.',
      namedDescription: 'برجٌ لبناته أسماء الطلاب تحت قمر الفجر.',
    },
  },
  tea: {
    en: {
      title: 'There’s a place for you',
      message: 'There’s a place for you at the next gathering. We’d love to see you again.',
      description: 'Steam rises from two cups of tea beside an empty chair.',
      namedDescription: 'The students’ names decorate a cup of tea beside an empty chair.',
    },
    ar: {
      title: 'مكانك بيننا',
      message: 'في اللقاء القادم مكانٌ لك. يسعدنا أن نراك من جديد.',
      description: 'بخار يتصاعد من كوبَي شاي بجوار كرسي فارغ.',
      namedDescription: 'أسماء الطلاب تزيّن كوب شاي بجوار كرسي فارغ.',
    },
  },
}

export type DawnArtwork = keyof typeof dawnCalloutArt

export function dawnArtworkSource(artwork: DawnArtwork) {
  return `/brand/ashbal/dawn-callouts/${artwork}.webp`
}
