export const qrCardSizes = {
  economy: { width: 60, height: 40 },
  wallet: { width: 85.6, height: 53.98 },
  business: { width: 85, height: 55 },
  us: { width: 88.9, height: 50.8 },
  compact: { width: 76, height: 48 },
  large: { width: 100, height: 65 },
}

export type QrCardSize = keyof typeof qrCardSizes
export type QrCardPaper = 'a4' | 'a3' | 'letter' | 'card'
export type QrCardStyle = 'white' | 'mono' | 'cream' | 'sage' | 'dark' | 'custom'
export type QrCardBleed = 0 | 2 | 3 | 4
export type QrCardPrintSettings = {
  size: QrCardSize
  paper: QrCardPaper
  style: QrCardStyle
  color: string
  bleed: QrCardBleed
  trimMarks: boolean
}

export const defaultQrCardPrintSettings: QrCardPrintSettings = {
  size: 'economy',
  paper: 'a4',
  style: 'white',
  color: '#dce8f4',
  bleed: 0,
  trimMarks: true,
}

const sheetSizes = {
  a4: { width: 210, height: 297 },
  a3: { width: 297, height: 420 },
  letter: { width: 215.9, height: 279.4 },
}

export function qrCardLayout(
  { size, paper, bleed, trimMarks }: QrCardPrintSettings,
  count: number,
) {
  const { width, height } = qrCardSizes[size]
  const single = paper === 'card'
  const margin = bleed + (trimMarks ? 2 : 0)
  const pageWidth = single ? width + 2 * margin : sheetSizes[paper].width
  const pageHeight = single ? height + 2 * margin : sheetSizes[paper].height
  const gap = 2 * bleed + 4
  const columns = single ? 1 : Math.floor((pageWidth - 20 - 2 * bleed + gap) / (width + gap))
  const rows = single ? 1 : Math.floor((pageHeight - 20 - 2 * bleed + gap) / (height + gap))
  const left = (pageWidth - columns * width - (columns - 1) * gap) / 2
  const top = (pageHeight - rows * height - (rows - 1) * gap) / 2
  return {
    width,
    height,
    pageWidth,
    pageHeight,
    columns,
    rows,
    left,
    top,
    gap,
    pages: Math.ceil(count / (columns * rows)),
  }
}

const colors = {
  white: { background: '#ffffff', ink: '#24281b' },
  mono: { background: '#ffffff', ink: '#000000' },
  cream: { background: '#fbf7e7', ink: '#24281b' },
  sage: { background: '#e1e9d9', ink: '#24281b' },
  dark: { background: '#414a2e', ink: '#ffffff' },
}

export function qrCardColors({ style, color }: Pick<QrCardPrintSettings, 'style' | 'color'>) {
  if (style !== 'custom') return colors[style]
  if (!/^#[0-9a-f]{6}$/i.test(color)) return colors.white
  const [red, green, blue] = [1, 3, 5].map((start) => {
    const channel = Number.parseInt(color.slice(start, start + 2), 16) / 255
    return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4
  })
  const luminance = 0.2126 * red + 0.7152 * green + 0.0722 * blue
  return { background: color, ink: luminance > 0.179 ? '#000000' : '#ffffff' }
}
