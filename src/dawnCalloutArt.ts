export const dawnCalloutArt = {
  tower: {
    en: {
      title: 'The tower of steady practice',
      message:
        'Two steps begin a habit. With each gathering the tower grows. We continue together at the next dawn gathering.',
      description: 'A terracotta tower rises under the dawn moon.',
      namedDescription:
        'The students’ names are the terracotta bricks of a tower under the dawn moon.',
    },
    ar: {
      title: 'برج المواظبة',
      message: 'خطوتان تبنيان عادة. مع كل لقاء يعلو البناء. نكمل معًا في الفجر القادم.',
      description: 'برج من الفخار يعلو تحت قمر الفجر.',
      namedDescription: 'برجٌ من الفخار لبناته أسماء الطلاب تحت قمر الفجر.',
    },
  },
  arch: {
    en: {
      title: 'The lantern arch',
      message:
        'Every morning together lights the way. We look forward to seeing you at the next dawn gathering.',
      description:
        'Nine lanterns light an open arch in the dawn courtyard, one for each morning attended.',
      namedDescription:
        'Nine lanterns light an open arch in the dawn courtyard, one for each morning attended. The students’ names are carved into its wooden doors.',
    },
    ar: {
      title: 'قوس الفوانيس',
      message: 'كل صباح نجتمع فيه ينير الطريق. نترقّب لقاءكم في الفجر القادم.',
      description: 'تسعة فوانيس تضيء قوسًا مفتوحًا في ساحة الفجر، فانوس لكل صباح حضروه.',
      namedDescription:
        'تسعة فوانيس تضيء قوسًا مفتوحًا في ساحة الفجر، فانوس لكل صباح حضروه. أسماء الطلاب محفورة على بابَيه الخشبيَّين.',
    },
  },
  gate: {
    en: {
      title: 'The open gate',
      message: 'There’s a place for you at the next gathering. We’d love to see you again.',
      description:
        'Eight lanterns light an open wooden gate at dawn, one for each morning attended.',
      namedDescription:
        'Eight lanterns light an open wooden gate at dawn, one for each morning attended. The students’ names are carved into its wooden doors.',
    },
    ar: {
      title: 'البوابة المفتوحة',
      message: 'في اللقاء القادم مكانٌ لك. يسعدنا أن نراك من جديد.',
      description: 'ثمانية فوانيس تضيء بوابة خشبية مفتوحة عند الفجر، فانوس لكل صباح حضروه.',
      namedDescription:
        'ثمانية فوانيس تضيء بوابة خشبية مفتوحة عند الفجر، فانوس لكل صباح حضروه. أسماء الطلاب محفورة على بابَيها الخشبيَّين.',
    },
  },
}

export type DawnArtwork = keyof typeof dawnCalloutArt
