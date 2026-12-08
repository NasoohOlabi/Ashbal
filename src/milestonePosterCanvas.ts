import type { DawnArtwork } from './dawnCalloutArt'
import type { Language } from './useLanguage'

const width = 360
const font = '"Ashbal Plex Arabic", "Ashbal Plex", sans-serif'
const nameFont = `600 16px ${font}`
const lineHeight = 19

type Box = { x: number; y: number; width: number; height: number }
type Tile = Box & { name: string; lines: string[] }
type Row = Box & { tiles: Tile[] }
type Scene = ReturnType<typeof layoutMilestone>
type Point = [number, number]

const palettes = {
  tower: {
    glow: '#82705a',
    dusk: '#182f39',
    ground: '#285048',
    light: '#ffe2a3',
    tiles: ['#f4dea0', '#e7bf7f', '#dfb780', '#f9dda4'],
  },
  kite: {
    glow: '#855f5c',
    dusk: '#1e3540',
    ground: '#30554d',
    light: '#ffd094',
    tiles: ['#ffcc83', '#f7a984', '#f7bb76', '#ffd39a'],
  },
  tea: {
    glow: '#896960',
    dusk: '#403645',
    ground: '#505652',
    light: '#ffdaa7',
    tiles: ['#f9dfbb', '#efc99f', '#eac29e', '#f7d8b0'],
  },
}

export function layoutMilestone(
  artwork: DawnArtwork,
  names: string[],
  language: Language,
  fontReady: boolean,
) {
  const measure = document.createElement('canvas').getContext('2d')
  const rtl = language === 'ar'
  if (!measure || names.length === 0) return { artwork, width, height: 249, rows: [], rtl }
  measure.font = fontReady ? nameFont : '600 16px sans-serif'
  const rows: Row[] = []
  let y = { tower: 122, kite: 100, tea: 146 }[artwork]
  const rowCount = Math.ceil(names.length / 2)
  const firstKiteTile = artwork === 'kite' && names.length % 2 === 1

  for (let index = 0; index < names.length;) {
    const rowIndex = rows.length
    const position = rowCount === 1 ? 0.5 : rowIndex / (rowCount - 1)
    const margin = Math.round(
      {
        tower: 32 - position * 13,
        kite: 12 + Math.abs(position - 0.5) * 70,
        tea: 24 + position ** 3 * 28,
      }[artwork],
    )
    const rowWidth = width - 2 * margin
    const splitOffset = artwork === 'tower' ? (rowIndex % 2 === 0 ? 13 : -13) : 0
    const split = Math.round(rowWidth / 2 + splitOffset)
    const count = index === 0 && firstKiteTile ? 1 : Math.min(2, names.length - index)
    const tiles = names.slice(index, index + count).map((name, column) => {
      const left = (rtl ? count - column - 1 : column) === 0
      const offset = left ? 0 : split
      const tileWidth = count === 1 ? rowWidth : left ? split : rowWidth - split
      const inset = artwork === 'tower' ? 3 : 1
      const lines = wrapName(measure, name, tileWidth - 2 * inset - 12)
      return { x: margin + offset + inset, y, width: tileWidth - 2 * inset, name, lines }
    })
    const height = Math.max(
      34,
      12 + lineHeight * Math.max(...tiles.map(({ lines }) => lines.length)),
    )
    rows.push({
      x: margin,
      y,
      width: rowWidth,
      height,
      tiles: tiles.map((tile) => ({ ...tile, height })),
    })
    index += count
    y += height + (artwork === 'tower' ? 3 : 0)
  }
  return { artwork, width, height: y + { tower: 52, kite: 146, tea: 63 }[artwork], rows, rtl }
}

export function paintMilestoneScene(
  canvas: HTMLCanvasElement,
  scene: Scene,
  image: HTMLImageElement | undefined,
) {
  canvas.width = scene.width * 3
  canvas.height = scene.height * 3
  const ctx = canvas.getContext('2d')
  if (!ctx) return
  ctx.scale(3, 3)
  paintScene(ctx, scene, image)
}

export function drawMilestone({
  scene,
  image,
  title,
  heading,
  count,
  dates,
}: {
  scene: Scene
  image: HTMLImageElement | undefined
  title: string
  heading: string
  count: string
  dates: string
}) {
  const canvas = document.createElement('canvas')
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('Canvas unavailable')
  const header = 79
  canvas.width = scene.width * 4
  canvas.height = (header + scene.height + (dates ? 46 : 32)) * 4
  ctx.scale(4, 4)
  const { dusk, light } = palettes[scene.artwork]
  ctx.fillStyle = dusk
  ctx.fillRect(0, 0, scene.width, canvas.height / 4)
  ctx.save()
  ctx.translate(0, header)
  paintScene(ctx, scene, image)
  ctx.fillStyle = '#292a25'
  ctx.font = nameFont
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  for (const row of scene.rows) {
    for (const { name, lines, x, y, width, height } of row.tiles) {
      const firstLetter = name.match(/\p{Letter}/u)?.[0]
      ctx.direction =
        firstLetter && /[\p{Script=Arabic}\p{Script=Hebrew}]/u.test(firstLetter) ? 'rtl' : 'ltr'
      lines.forEach((line, index) => {
        ctx.fillText(
          line,
          x + width / 2,
          y + height / 2 + (index - (lines.length - 1) / 2) * lineHeight,
        )
      })
    }
  }
  ctx.restore()
  ctx.direction = scene.rtl ? 'rtl' : 'ltr'
  ctx.textAlign = 'start'
  ctx.textBaseline = 'middle'
  const start = scene.rtl ? scene.width - 16 : 16
  ctx.fillStyle = '#fff3da'
  ctx.font = `700 22px ${font}`
  ctx.fillText(title, start, 24, scene.width - 32)
  ctx.font = `700 16px ${font}`
  ctx.fillStyle = light
  ctx.fillText(heading, start, 48, scene.width - 32)
  ctx.font = `400 13px ${font}`
  ctx.fillStyle = '#fff3da'
  ctx.fillText(count, start, 67, scene.width - 32)
  ctx.textAlign = 'center'
  ctx.font = `600 13px ${font}`
  ctx.fillText(
    scene.rtl ? 'رجال الفجر' : 'Men of Dawn',
    scene.width / 2,
    header + scene.height + 16,
  )
  if (dates) {
    ctx.font = `400 12px ${font}`
    ctx.fillText(dates, scene.width / 2, header + scene.height + 32)
  }
  return canvas
}

function paintScene(
  ctx: CanvasRenderingContext2D,
  scene: Scene,
  image: HTMLImageElement | undefined,
) {
  const { artwork, width, height, rows } = scene
  const { glow, dusk, ground, light, tiles } = palettes[artwork]
  const sky = ctx.createLinearGradient(0, 0, width, height * 0.4)
  sky.addColorStop(0, glow)
  sky.addColorStop(0.73, dusk)
  sky.addColorStop(1, dusk)
  ctx.fillStyle = sky
  ctx.fillRect(0, 0, width, height)
  if (rows.length === 0 && image) {
    ctx.drawImage(image, 0, 0, width, height)
    return
  }

  const horizon = height - 33
  polygon(ctx, ground, [
    [0, horizon + 6],
    [56, horizon - 14],
    [146, horizon + 4],
    [239, horizon - 19],
    [298, horizon + 1],
    [360, horizon - 9],
    [360, height],
    [0, height],
  ])
  if (image) {
    ctx.drawImage(image, 0, 432, 680, 38, 0, height - 20, width, 20)
    ctx.globalAlpha = 0.5
    ctx.drawImage(image, 0, 0, 680, 57, 0, 0, width, 30)
    ctx.globalAlpha = 1
  }
  for (const [x, y, radius] of [
    [22, 24, 0.9],
    [53, 56, 1.15],
    [84, 19, 0.85],
    [111, 32, 0.65],
    [245, 24, 0.7],
    [316, 26, 1],
    [331, 82, 0.75],
    [285, 53, 0.7],
    [28, 93, 0.85],
    [304, 102, 0.9],
  ]) {
    ctx.fillStyle = '#fce2a26e'
    ctx.beginPath()
    ctx.arc(x, y, radius, 0, Math.PI * 2)
    ctx.fill()
  }
  const moon: Point = artwork === 'kite' ? [260, 70] : [182, 69]
  const radius = artwork === 'tower' ? 48 : 43
  ctx.fillStyle = light
  ctx.beginPath()
  ctx.arc(...moon, radius, 0, Math.PI * 2)
  ctx.fill()
  ctx.strokeStyle = `${light}7a`
  ctx.lineWidth = 0.65
  ctx.beginPath()
  ctx.arc(...moon, radius + 5, 0, Math.PI * 2)
  ctx.stroke()

  const first = rows[0] ?? { x: 45, y: 120, width: 270, height: 0 }
  const last = rows.at(-1) ?? first
  const foot = last.y + last.height
  switch (artwork) {
    case 'tower':
      paintTower(ctx, image, first, last, foot)
      break
    case 'kite':
      paintKite(ctx, image, rows, first, last, foot)
      break
    case 'tea':
      paintTea(ctx, image, first, last, foot)
      break
  }

  let tileIndex = 0
  for (const row of rows) {
    for (const { x, y, width, height } of row.tiles) {
      const tower = artwork === 'tower'
      ctx.fillStyle = tiles[tileIndex++ % tiles.length]
      ctx.beginPath()
      ctx.roundRect(
        x,
        y,
        width,
        height - (tower ? 0 : 1),
        artwork === 'tea'
          ? [
              row === first ? 12 : 4,
              row === first ? 12 : 4,
              row === last ? 9 : 4,
              row === last ? 9 : 4,
            ]
          : 2,
      )
      ctx.fill()
      ctx.fillStyle = '#fff7da80'
      ctx.fillRect(x + 2, y + 2, width - 4, 1)
      if (tower) {
        ctx.fillStyle = '#63462e48'
        ctx.fillRect(x + 2, y + height - 3, width - 4, 2)
      }
    }
  }
}

function paintTower(
  ctx: CanvasRenderingContext2D,
  image: HTMLImageElement | undefined,
  first: Box,
  last: Box,
  foot: number,
) {
  const roof: Point[] = [
    [first.x - 12, first.y - 5],
    [180, 51],
    [first.x + first.width + 12, first.y - 5],
  ]
  polygon(ctx, '#23383a', roof)
  if (image) {
    ctx.save()
    ctx.clip()
    ctx.drawImage(image, 247, 110, 125, 64, first.x - 12, 51, first.width + 24, first.y - 56)
    ctx.restore()
  }
  ctx.fillStyle = '#a08e61'
  ctx.fillRect(first.x - 11, first.y - 6, first.width + 22, 5)
  polygon(ctx, '#334943', [
    [first.x - 2, first.y - 2],
    [first.x + first.width + 2, first.y - 2],
    [last.x + last.width + 4, foot + 24],
    [last.x - 4, foot + 24],
  ])
  ctx.fillStyle = '#ffe0a2'
  ctx.beginPath()
  ctx.roundRect(168, foot + 2, 24, 23, [12, 12, 0, 0])
  ctx.fill()
  ctx.fillStyle = '#213a36'
  ctx.fillRect(last.x - 10, foot + 24, last.width + 20, 7)
  ctx.fillStyle = '#cbb779'
  ctx.fillRect(last.x - 16, foot + 31, last.width + 32, 2)
}

function paintKite(
  ctx: CanvasRenderingContext2D,
  image: HTMLImageElement | undefined,
  rows: Row[],
  first: Box,
  last: Box,
  foot: number,
) {
  const tip = 178
  polygon(ctx, '#eeb66d', [
    [tip, 26],
    ...rows.map(({ x, y }): Point => [x - 3, y]),
    [last.x - 3, foot],
    [tip, foot + 47],
    [last.x + last.width + 3, foot],
    ...rows.map(({ x, y, width }): Point => [x + width + 3, y]).reverse(),
  ])
  polygon(ctx, '#f4a476', [
    [tip, 26],
    [tip, first.y],
    [first.x + first.width, first.y],
  ])
  polygon(ctx, '#ef9e75', [
    [tip, foot],
    [last.x + last.width, foot],
    [tip, foot + 47],
  ])
  ctx.beginPath()
  ctx.moveTo(tip, 30)
  ctx.lineTo(tip, first.y)
  ctx.moveTo(tip, foot)
  ctx.lineTo(tip, foot + 47)
  ctx.bezierCurveTo(199, foot + 81, 160, foot + 98, 116, foot + 108)
  ctx.moveTo(tip, foot + 47)
  ctx.quadraticCurveTo(211, foot + 81, 260, foot + 92)
  ctx.strokeStyle = '#fff1b9'
  ctx.lineWidth = 1.5
  ctx.stroke()
  polygon(ctx, '#f6b681', [
    [175, foot + 70],
    [206, foot + 85],
    [179, foot + 83],
  ])
  polygon(ctx, '#f6cc92', [
    [147, foot + 89],
    [161, foot + 114],
    [160, foot + 97],
  ])
  if (image) {
    // The string ends at the runner cut from the original kite illustration.
    piece(
      ctx,
      image,
      [
        [359, 244],
        [374, 234],
        [404, 234],
        [420, 252],
        [414, 282],
        [432, 301],
        [449, 342],
        [428, 356],
        [422, 414],
        [402, 416],
        [400, 388],
        [393, 416],
        [364, 421],
        [367, 399],
        [368, 354],
        [344, 326],
        [346, 307],
        [361, 315],
        [367, 290],
        [365, 270],
      ],
      251,
      foot + 57,
      47,
      83,
    )
  }
}

function paintTea(
  ctx: CanvasRenderingContext2D,
  image: HTMLImageElement | undefined,
  first: Box,
  last: Box,
  foot: number,
) {
  if (image) {
    piece(
      ctx,
      image,
      [
        [348, 280],
        [355, 274],
        [411, 275],
        [417, 288],
        [418, 374],
        [429, 419],
        [422, 422],
        [405, 375],
        [368, 374],
        [368, 420],
        [360, 419],
        [357, 376],
        [345, 369],
      ],
      283,
      foot - 58,
      60,
      94,
    )
  }
  ctx.lineWidth = 8
  ctx.strokeStyle = '#bd8b69'
  ctx.beginPath()
  ctx.moveTo(first.x + first.width - 8, first.y + 13)
  ctx.bezierCurveTo(369, first.y + 4, 353, first.y + 76, first.x + first.width - 20, first.y + 83)
  ctx.stroke()
  ctx.fillStyle = '#bf906d'
  ctx.beginPath()
  ctx.moveTo(first.x, first.y - 8)
  ctx.lineTo(first.x + first.width, first.y - 8)
  ctx.bezierCurveTo(first.x + first.width, foot - 6, last.x + last.width, foot + 17, 180, foot + 18)
  ctx.bezierCurveTo(last.x, foot + 17, first.x, foot - 6, first.x, first.y - 8)
  ctx.fill()
  ellipse(ctx, '#eab98b', 180, first.y - 7, first.width / 2, 20)
  ellipse(ctx, '#805145', 180, first.y - 10, first.width / 2 - 5, 13)
  ellipse(ctx, '#c99972', 180, foot + 24, 126, 8)
  ellipse(ctx, '#e3b891', 180, foot + 20, 133, 5)
  ctx.lineWidth = 1.8
  ctx.lineCap = 'round'
  ctx.strokeStyle = '#fbe3c6b0'
  for (const x of [165, 187, 208]) {
    ctx.beginPath()
    ctx.moveTo(x, 123)
    ctx.bezierCurveTo(x + 19, 106, x - 14, 102, x + 1, 86)
    ctx.stroke()
  }
}

function ellipse(
  ctx: CanvasRenderingContext2D,
  color: string,
  x: number,
  y: number,
  radiusX: number,
  radiusY: number,
) {
  ctx.fillStyle = color
  ctx.beginPath()
  ctx.ellipse(x, y, radiusX, radiusY, 0, 0, Math.PI * 2)
  ctx.fill()
}

function polygon(ctx: CanvasRenderingContext2D, color: string, points: Point[]) {
  ctx.fillStyle = color
  ctx.beginPath()
  for (const [x, y] of points) ctx.lineTo(x, y)
  ctx.closePath()
  ctx.fill()
}

function piece(
  ctx: CanvasRenderingContext2D,
  image: HTMLImageElement,
  outline: Point[],
  x: number,
  y: number,
  width: number,
  height: number,
) {
  const pointsX = outline.map(([x]) => x)
  const pointsY = outline.map(([, y]) => y)
  const left = Math.min(...pointsX)
  const top = Math.min(...pointsY)
  const sourceWidth = Math.max(...pointsX) - left
  const sourceHeight = Math.max(...pointsY) - top
  ctx.save()
  ctx.translate(x, y)
  ctx.scale(width / sourceWidth, height / sourceHeight)
  ctx.translate(-left, -top)
  ctx.beginPath()
  for (const [pointX, pointY] of outline) ctx.lineTo(pointX, pointY)
  ctx.closePath()
  ctx.clip()
  ctx.drawImage(image, 0, 0)
  ctx.restore()
}

function wrapName(ctx: CanvasRenderingContext2D, name: string, width: number) {
  const lines: string[] = []
  let line = ''
  for (const word of name.trim().split(/\s+/)) {
    const candidate = line ? `${line} ${word}` : word
    if (ctx.measureText(candidate).width <= width) {
      line = candidate
      continue
    }
    if (line) lines.push(line)
    line = ''
    for (const glyph of Array.from(word)) {
      if (ctx.measureText(line + glyph).width > width) {
        lines.push(line)
        line = ''
      }
      line += glyph
    }
  }
  if (line) lines.push(line)
  return lines
}
