import { useId } from 'react'
import { qrCardColors, qrCardSizes, type QrCardPrintSettings } from './qrCardPrint'

type Choice<Value> = { value: Value; en: string; ar: string }

const sizes = [
  { value: 'economy', en: 'Economy', ar: 'اقتصادية' },
  { value: 'wallet', en: 'Wallet', ar: 'محفظة' },
  { value: 'business', en: 'Business card', ar: 'بطاقة عمل' },
  { value: 'us', en: 'US business card', ar: 'بطاقة عمل أمريكية' },
  { value: 'compact', en: 'Compact', ar: 'مدمجة' },
  { value: 'large', en: 'Large', ar: 'كبيرة' },
] satisfies Choice<QrCardPrintSettings['size']>[]

const cardSizes = sizes.map(({ value, en, ar }) => {
  const { width, height } = qrCardSizes[value]
  return {
    value,
    en: `${en} · ${width} × ${height} mm`,
    ar: `${ar} · \u2066${width} × ${height}\u2069 مم`,
  }
})

const backgrounds = [
  { value: 'white', en: 'White', ar: 'أبيض' },
  { value: 'mono', en: 'Black and white', ar: 'أبيض وأسود' },
  { value: 'cream', en: 'Cream', ar: 'كريمي' },
  { value: 'sage', en: 'Sage green', ar: 'أخضر هادئ' },
  { value: 'dark', en: 'Dark olive', ar: 'زيتوني داكن' },
  { value: 'custom', en: 'Custom color', ar: 'لون مخصص' },
] satisfies Choice<QrCardPrintSettings['style']>[]

const papers = [
  { value: 'a4', en: 'A4 sheet', ar: 'ورقة A4' },
  { value: 'a3', en: 'A3 sheet', ar: 'ورقة A3' },
  { value: 'letter', en: 'Letter sheet', ar: 'ورقة Letter' },
  { value: 'card', en: 'One card per page', ar: 'بطاقة واحدة لكل صفحة' },
] satisfies Choice<QrCardPrintSettings['paper']>[]

const bleeds = [
  { value: 0, en: 'No bleed', ar: 'بلا امتداد' },
  { value: 2, en: '2 mm', ar: '2 مم' },
  { value: 3, en: '3 mm', ar: '3 مم' },
  { value: 4, en: '4 mm', ar: '4 مم' },
] satisfies Choice<QrCardPrintSettings['bleed']>[]

function PrintSelect<Value extends string | number>({
  label,
  value,
  options,
  onChange,
  describedBy,
  ar,
}: {
  label: string
  value: Value
  options: Choice<Value>[]
  onChange: (value: Value) => void
  describedBy?: string
  ar: boolean
}) {
  return (
    <label className="flex-1">
      {label}
      <select
        className="w-full"
        value={value}
        aria-describedby={describedBy}
        onChange={(event) => {
          const next = options.find((option) => String(option.value) === event.currentTarget.value)
          if (next) onChange(next.value)
        }}
      >
        {options.map((option) => (
          <option key={option.value} value={option.value}>
            {ar ? option.ar : option.en}
          </option>
        ))}
      </select>
    </label>
  )
}

export function QrCardPrintOptions({
  value,
  onChange,
  ar,
}: {
  value: QrCardPrintSettings
  onChange: (value: QrCardPrintSettings) => void
  ar: boolean
}) {
  const layoutHintId = useId()
  const bleedHintId = useId()
  const customColorLabel = ar ? 'لون الخلفية المخصص' : 'Custom background color'
  const update = (changes: Partial<QrCardPrintSettings>) => onChange({ ...value, ...changes })
  const { background, ink } = qrCardColors(value)
  const sheetHint = value.bleed
    ? ar
      ? 'يفصل امتداد الخلفية بين حواف قص البطاقات.'
      : 'Bleed adds space between neighboring cut edges.'
    : ar
      ? 'تتلاصق البطاقات وتشترك في حواف القص.'
      : 'Cards touch edge to edge and share cut lines.'
  const singleCardHint = ar
    ? 'تتولى المطبعة ترتيب البطاقات على الورق.'
    : 'The print shop can arrange these cards on its own sheets.'

  return (
    <div className="grid min-w-0 gap-2">
      <div className="role-fields">
        <PrintSelect
          label={ar ? 'مقاس البطاقة' : 'Card size'}
          value={value.size}
          options={cardSizes}
          onChange={(size) => update({ size })}
          ar={ar}
        />
        <div className="flex min-w-0 flex-[1_1_12rem] items-end gap-2">
          <PrintSelect
            label={ar ? 'الخلفية' : 'Background'}
            value={value.style}
            options={backgrounds}
            onChange={(style) => update({ style })}
            ar={ar}
          />
          {value.style === 'custom' ? (
            <input
              type="color"
              className="size-11 shrink-0 cursor-pointer p-1"
              aria-label={customColorLabel}
              title={customColorLabel}
              value={value.color}
              onChange={(event) => update({ color: event.currentTarget.value })}
            />
          ) : (
            <svg
              className="size-11 shrink-0 overflow-hidden rounded-lg border border-current/25"
              viewBox="0 0 42 42"
              aria-hidden="true"
            >
              <rect width="42" height="42" fill={background} />
              <text x="21" y="27" textAnchor="middle" fill={ink} fontSize="18" fontWeight="600">
                {ar ? 'أب' : 'Aa'}
              </text>
            </svg>
          )}
        </div>
        <PrintSelect
          label={ar ? 'تخطيط PDF' : 'PDF layout'}
          value={value.paper}
          options={papers}
          onChange={(paper) => {
            const switchingLayout = (paper === 'card') !== (value.paper === 'card')
            update({ paper, trimMarks: switchingLayout ? paper !== 'card' : value.trimMarks })
          }}
          describedBy={layoutHintId}
          ar={ar}
        />
      </div>
      <p className="muted text-sm" id={layoutHintId}>
        {value.paper === 'card' ? singleCardHint : sheetHint}
      </p>
      <details>
        <summary className="min-h-11 py-3 text-sm font-medium">
          {ar ? 'خيارات المطبعة' : 'Print shop options'}
        </summary>
        <div className="grid gap-2 rounded-lg border border-current/20 p-3">
          <div className="flex flex-wrap items-end gap-x-4 gap-y-2">
            <div className="min-w-0 flex-[1_1_8rem] sm:max-w-44">
              <PrintSelect
                label={ar ? 'امتداد الخلفية للقص' : 'Bleed'}
                value={value.bleed}
                options={bleeds}
                onChange={(bleed) => update({ bleed })}
                describedBy={bleedHintId}
                ar={ar}
              />
            </div>
            <label className="min-h-11 flex-row items-center gap-2">
              <input
                type="checkbox"
                checked={value.trimMarks}
                onChange={(event) => update({ trimMarks: event.currentTarget.checked })}
              />
              {ar ? 'إظهار علامات وخطوط القص' : 'Show cut marks and lines'}
            </label>
          </div>
          <p className="muted text-sm" id={bleedHintId}>
            {ar
              ? 'يمتد لون الخلفية خارج حافة القص. اسأل المطبعة عن المقدار المطلوب.'
              : 'Bleed extends the background past the cut edge. Ask the shop how much it needs.'}
          </p>
          <p className="muted text-sm">
            {ar
              ? 'اطلب ورق بطاقات مطفياً وامسح رمز بطاقة تجريبية قبل طباعة الدفعة.'
              : 'Ask for matte cardstock and scan a proof card before printing the full batch.'}
          </p>
        </div>
      </details>
    </div>
  )
}
