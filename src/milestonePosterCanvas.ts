import type { Language } from './useLanguage'

const font = '"Ashbal Plex Arabic", "Ashbal Plex", sans-serif'
const towerColumns = 4

export function towerNamePositions(length: number) {
  const positions: { row: number; column: number }[] = []
  for (let row = 0; positions.length < length; row++) {
    const stones = Math.min(row + 2, towerColumns, length - positions.length)
    for (let index = 0; index < stones; index++) {
      positions.push({ row, column: towerColumns - stones + index * 2 })
    }
  }
  return positions
}

export function drawMilestone({
  image,
  tower,
  theme,
  names,
  title,
  heading,
  count,
  dates,
  language,
}: {
  image: HTMLImageElement
  tower: boolean
  theme: CSSStyleDeclaration
  names: string[]
  title: string
  heading: string
  count: string
  dates: string
  language: Language
}) {
  const canvas = document.createElement('canvas')
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('Canvas unavailable')

  const width = 1200
  const margin = 52
  const imageTop = tower ? 218 : 136
  const imageHeight = Math.round((width * image.naturalHeight) / image.naturalWidth)
  const rosterTop = imageTop + imageHeight
  const namesTop = rosterTop + (tower ? -64 : 158)
  const positions = tower ? towerNamePositions(names.length) : []
  const columns = tower ? towerColumns : names.length > 1 ? 2 : 1
  const rowHeight = 120
  const gap = 14
  const tileWidth = (width - 2 * margin - (columns - 1) * gap) / columns
  const rows = tower ? (positions.at(-1)?.row ?? 0) + 1 : Math.ceil(names.length / columns)
  const namesBottom = namesTop + rows * (rowHeight + gap)
  const height = namesBottom + (dates ? 130 : 90)
  const base = theme.getPropertyValue('--poster-base')
  const ink = theme.getPropertyValue('--poster-ink')
  const highlight = theme.getPropertyValue('--poster-highlight')
  const tile = theme.getPropertyValue('--poster-name')
  const alternateTile = theme.getPropertyValue('--poster-name-alt')
  const tileInk = theme.getPropertyValue('--poster-name-ink')
  const rtl = language === 'ar'
  const start = rtl ? width - margin : margin

  canvas.width = width
  canvas.height = height
  ctx.fillStyle = base
  ctx.fillRect(0, 0, width, height)
  ctx.drawImage(image, 0, imageTop, width, imageHeight)
  // Carry the foot of the illustration into the same coloured ground as the names.
  const blendStart = rosterTop - 170
  const blend = ctx.createLinearGradient(0, blendStart, 0, rosterTop)
  blend.addColorStop(0, 'transparent')
  blend.addColorStop(1, base)
  ctx.fillStyle = blend
  ctx.fillRect(0, blendStart, width, 170)

  ctx.direction = rtl ? 'rtl' : 'ltr'
  ctx.textAlign = 'start'
  ctx.textBaseline = 'middle'
  ctx.fillStyle = ink
  ctx.font = `700 61px ${font}`
  ctx.fillText(title, start, tower ? 63 : 70, width - 2 * margin)
  ctx.fillStyle = highlight
  ctx.font = `700 53px ${font}`
  ctx.fillText(heading, start, tower ? 130 : rosterTop + 48, width - 2 * margin)
  ctx.fillStyle = ink
  ctx.font = `400 32px ${font}`
  ctx.fillText(count, start, tower ? 182 : rosterTop + 106)

  if (tower) {
    ctx.fillStyle = highlight
    ctx.fillRect(margin, namesBottom, width - 2 * margin, 3)
  }
  ctx.textAlign = 'center'
  names.forEach((name, index) => {
    const column = tower ? positions[index].column / 2 : index % columns
    const row = tower ? positions[index].row : Math.floor(index / columns)
    const x = margin + (rtl ? columns - column - 1 : column) * (tileWidth + gap)
    const y = namesTop + row * (rowHeight + gap)
    ctx.fillStyle = tower && index % 2 === 0 ? alternateTile : tile
    ctx.beginPath()
    ctx.roundRect(x, y, tileWidth, rowHeight, [36, 36, 9, 9])
    ctx.fill()
    ctx.fillStyle = tileInk
    ctx.font = `600 ${tower ? 39 : 43}px ${font}`
    const lines = wrapName(ctx, name, tileWidth - 36)
    for (const [lineIndex, line] of lines.entries()) {
      ctx.fillText(
        line,
        x + tileWidth / 2,
        y + rowHeight / 2 + (lineIndex - (lines.length - 1) / 2) * 47,
        tileWidth - 36,
      )
    }
  })

  ctx.fillStyle = ink
  ctx.font = `600 38px ${font}`
  ctx.fillText(rtl ? 'رجال الفجر' : 'Men of Dawn', width / 2, namesBottom + 43)
  if (dates) {
    ctx.font = `400 29px ${font}`
    ctx.fillText(dates, width / 2, namesBottom + 87)
  }
  return canvas
}

function wrapName(ctx: CanvasRenderingContext2D, name: string, width: number) {
  const words = name.trim().split(/\s+/)
  let lines = [name]
  if (ctx.measureText(name).width <= width) return lines
  let shortest = Infinity
  for (let split = 1; split < words.length; split++) {
    const pair = [words.slice(0, split).join(' '), words.slice(split).join(' ')]
    const longest = Math.max(...pair.map((line) => ctx.measureText(line).width))
    if (longest < shortest) {
      lines = pair
      shortest = longest
    }
  }
  return lines
}
