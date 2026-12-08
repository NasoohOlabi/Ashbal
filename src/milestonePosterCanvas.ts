import type { Language } from './useLanguage'

const font = '"Ashbal Plex Arabic", "Ashbal Plex", sans-serif'
const palettes = {
  10: ['#ffdb8d', '#ffc083', '#f4a47d', '#ffe8ac'],
  9: ['#c5d3fa', '#a8bfee', '#d2dafa', '#91ace0'],
  8: ['#b5dfd1', '#91cbbd', '#d2e8d5', '#a4d5c9'],
}
export type Milestone = 8 | 9 | 10

export function drawMilestone(
  canvas: HTMLCanvasElement,
  names: string[],
  days: Milestone,
  dates: string[],
  language: Language,
) {
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('Canvas unavailable')
  const ar = language === 'ar'
  const counts = bands(names.length, days === 10)
  const rows = counts.length
  canvas.width = 1200
  canvas.height = Math.max(1300, 440 + rows * 115)
  const w = canvas.width
  const h = canvas.height
  ctx.fillStyle = '#111c37'
  ctx.fillRect(0, 0, w, h)
  ctx.strokeStyle = '#657291'
  ctx.lineWidth = 2
  ctx.strokeRect(22, 22, w - 44, h - 44)
  ctx.textAlign = ar ? 'right' : 'left'
  ctx.direction = ar ? 'rtl' : 'ltr'
  const x = ar ? w - 65 : 65
  ctx.fillStyle = '#fff2d6'
  ctx.font = `700 68px ${font}`
  ctx.fillText(ar ? 'رجال الفجر' : 'Men of Dawn', x, 105)
  ctx.fillStyle = palettes[days][0]
  ctx.font = `700 39px ${font}`
  ctx.fillText(
    days === 10
      ? ar
        ? 'أتمّوا الانطلاقة'
        : 'The first milestone'
      : ar
        ? `بقي ${days === 9 ? 'يوم' : 'يومان'} للانطلاقة`
        : `${10 - days} ${days === 9 ? 'day' : 'days'} to the milestone`,
    x,
    164,
  )
  const number = new Intl.NumberFormat(ar ? 'ar-SY-u-nu-arab' : 'en')
  const localizeDate = (date: string) =>
    date.replace(/[0-9]/g, (digit) => number.format(Number(digit)))
  ctx.fillStyle = '#d2dcf7'
  ctx.font = `400 25px ${font}`
  ctx.fillText(
    dates.length ? `${localizeDate(dates[0])} – ${localizeDate(dates[dates.length - 1])}` : '',
    x,
    205,
  )
  ctx.textAlign = ar ? 'left' : 'right'
  ctx.fillStyle = palettes[days][0]
  ctx.font = `700 40px ${font}`
  ctx.fillText(
    ar ? `${number.format(days)} أيام حضور` : `${number.format(days)} attendance days`,
    ar ? 65 : w - 65,
    110,
  )
  ctx.font = `600 26px ${font}`
  ctx.fillText(
    ar ? `عدد الطلاب ${number.format(names.length)}` : `${number.format(names.length)} students`,
    ar ? 65 : w - 65,
    158,
  )
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  const top = 300
  const bottom = h - 100
  const areaHeight = bottom - top
  if (days === 10) {
    const radiusX = 510
    const radiusY = areaHeight / 2
    ctx.save()
    ctx.beginPath()
    ctx.ellipse(w / 2, top + radiusY, radiusX, radiusY, 0, 0, Math.PI * 2)
    ctx.fillStyle = '#a6543d'
    ctx.fill()
    ctx.clip()
    // Each horizontal band widens toward the centre of the sunrise.
    let index = 0
    for (let row = 0; row < rows; row++) {
      const columns = counts[row]
      const bandHeight = (areaHeight * 0.88) / rows
      const y = top + areaHeight * 0.06 + row * bandHeight
      const center = ((y + bandHeight / 2 - top) / areaHeight) * 2 - 1
      const edge = Math.min(
        0.99,
        Math.abs(center) + (Math.min(38, bandHeight * 0.3) * 1.3) / areaHeight,
      )
      const bandWidth = 1020 * Math.sqrt(1 - edge * edge) * 0.9
      const width = bandWidth / columns
      for (let col = 0; col < columns; col++) {
        const paneX = (w - bandWidth) / 2 + col * width
        const left = col === 0 ? 90 : paneX
        const right = col === columns - 1 ? 1110 : paneX + width
        ctx.fillStyle = palettes[days][(row + col) % 4]
        const fillTop = row === 0 ? top : y
        const fillBottom = row === rows - 1 ? bottom : y + bandHeight
        ctx.fillRect(left + 3, fillTop + 3, right - left - 6, fillBottom - fillTop - 6)
        nameText(ctx, names[index++], paneX, y, width, bandHeight)
      }
    }
    ctx.restore()
    ctx.strokeStyle = '#e6b579'
    ctx.lineWidth = 8
    ctx.beginPath()
    ctx.ellipse(w / 2, top + radiusY, radiusX, radiusY, 0, 0, Math.PI * 2)
    ctx.stroke()
  } else {
    ctx.fillStyle = '#ffdb8d'
    ctx.beginPath()
    ctx.arc(170, 315, 70, 0, Math.PI * 2)
    ctx.fill()
    ctx.fillStyle = '#111c37'
    ctx.font = `700 50px ${font}`
    ctx.fillText(number.format(10), 170, 315)
    const stepTop = 410
    const stepHeight = (bottom - stepTop) / rows
    let index = 0
    for (let row = 0; row < rows; row++) {
      const columns = counts[row]
      const width = (480 + (570 * (row + 1)) / rows) / columns
      for (let col = 0; col < columns; col++) {
        pane(
          ctx,
          names[index++],
          75 + col * width,
          stepTop + row * stepHeight,
          width,
          stepHeight,
          palettes[days][(row + col) % 4],
        )
      }
    }
  }
  if (!names.length) {
    ctx.fillStyle = '#f6e8cc'
    ctx.font = `400 30px ${font}`
    ctx.fillText(ar ? 'لا يوجد طلاب في هذه المجموعة' : 'No students in this group', w / 2, h / 2)
  }
}

function pane(
  ctx: CanvasRenderingContext2D,
  name: string,
  x: number,
  y: number,
  width: number,
  height: number,
  color: string,
) {
  ctx.fillStyle = color
  ctx.fillRect(x + 4, y + 4, width - 8, height - 8)
  nameText(ctx, name, x, y, width, height)
}

function nameText(
  ctx: CanvasRenderingContext2D,
  name: string,
  x: number,
  y: number,
  width: number,
  height: number,
) {
  ctx.fillStyle = '#17203a'
  const size = Math.min(38, height * 0.3)
  ctx.font = `600 ${size}px ${font}`
  const words = name.trim().split(/\s+/)
  let lines = [name]
  if (ctx.measureText(name).width > width - 24 && words.length > 1) {
    let best = Infinity
    for (let i = 1; i < words.length; i++) {
      const pair = [words.slice(0, i).join(' '), words.slice(i).join(' ')]
      const measured = Math.max(...pair.map((line) => ctx.measureText(line).width))
      if (measured < best) {
        best = measured
        lines = pair
      }
    }
  }
  for (const [index, line] of lines.entries()) {
    ctx.fillText(
      line,
      x + width / 2,
      y + height / 2 + (index - (lines.length - 1) / 2) * size * 1.15,
      width - 24,
    )
  }
}

function bands(length: number, sunrise: boolean) {
  if (!length) return [0]
  const rows = Math.min(length, Math.ceil((length + (sunrise ? 4 : 2)) / 3))
  const result = Array.from({ length: rows }, () => 3)
  let extra = rows * 3 - length
  const order = sunrise ? [0, 0, 1, rows - 1] : [0, 1, 0, 1]
  for (const index of [...order, ...result.map((_, i) => i), ...result.map((_, i) => i)]) {
    if (extra && result[index] > 1) {
      result[index]--
      extra--
    }
  }
  return result
}
