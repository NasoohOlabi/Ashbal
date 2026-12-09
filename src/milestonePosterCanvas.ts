import type { DawnArtwork } from './dawnCalloutArt'
import type { Language } from './useLanguage'

const width = 390
const center = width / 2
const font = '"Ashbal Plex Arabic", "Ashbal Plex", sans-serif'
const preferredSize = 16
const brickColors = ['#d59877', '#d6a07d', '#dba480', '#c98e71', '#d29a78', '#dca985']
const ink = '#35241f'
const dawnLight = '#fde2b1'
const dawnSky = '#1b303a'

type Point = [x: number, y: number]
type Band = { x: number; width: number }
type MeasuredName = { name: string; width: number }
type Tile = Band & { name: string; y: number; height: number; scale: number }
type Row = Band & { y: number; height: number; tiles: Tile[] }
type Scene = ReturnType<typeof layoutMilestone>

const leftWing = { x: 8, width: 156 }
const rightWing = { x: width - leftWing.x - leftWing.width, width: leftWing.width }
const door = {
  arch: { top: 123, pitch: 32, rows: 5, lamps: 9 },
  gate: { top: 151, pitch: 36, rows: 3, lamps: 8 },
}

export function layoutMilestone(
  artwork: DawnArtwork,
  names: string[],
  language: Language,
  fontReady: boolean,
) {
  const measure = document.createElement('canvas').getContext('2d')
  if (measure) measure.font = `600 ${preferredSize}px ${fontReady ? font : 'sans-serif'}`
  const measured = names.map((name) => ({
    name,
    width: measure?.measureText(name).width ?? name.length * 9,
  }))
  const rtl = language === 'ar'
  const gate = artwork === 'tower' ? undefined : door[artwork]
  const top = gate?.top ?? 83
  const pitch = gate?.pitch ?? 34
  const rowCount = Math.ceil(names.length / 4)
  const bands = []
  let offset = 0

  for (let index = 0; index < rowCount; index++) {
    // Spread names over full rows in arrival order, with the shorter rows at the top.
    const count = Math.floor((names.length - offset) / (rowCount - index))
    const rowNames = measured.slice(offset, offset + count)
    offset += count
    const spread = rowCount > 1 ? index / (rowCount - 1) : 0.5
    const rowWidth = gate ? width : 263 + spread * 74
    const x = (width - rowWidth) / 2
    const y = top + index * pitch
    const wings = rtl ? [rightWing, leftWing] : [leftWing, rightWing]
    // On a row of three, give the longer outside name its own door leaf.
    const split = count === 3 && rowNames[0].width < rowNames[2].width ? 2 : Math.max(1, count - 2)
    bands.push({
      x,
      y,
      width: rowWidth,
      height: pitch,
      parts: gate
        ? [
            { ...wings[0], names: rowNames.slice(0, split) },
            { ...wings[1], names: rowNames.slice(split) },
          ]
        : [{ x, width: rowWidth, names: rowNames }],
    })
  }

  const padding = gate ? 7 : 12
  const fit = ({ width, names }: Band & { names: MeasuredName[] }) =>
    (width - padding * names.length) /
    Math.max(
      1,
      names.reduce((sum, name) => sum + name.width, 0),
    )
  const size = Math.max(
    13.5,
    preferredSize * Math.min(1, ...bands.flatMap(({ parts }) => parts.map(fit))),
  )
  const rows: Row[] = bands.map(({ parts, ...row }) => ({
    ...row,
    tiles: parts.flatMap((part) => {
      const scale = Math.min(1, (fit(part) * preferredSize) / size)
      const widths = part.names.map((name) => (name.width * size * scale) / preferredSize)
      const space =
        (part.width - widths.reduce((sum, value) => sum + value, 0)) /
        Math.max(1, part.names.length)
      let edge = rtl ? part.x + part.width : part.x
      return part.names.map(({ name }, index) => {
        const width = widths[index] + space
        const x = rtl ? edge - width : edge
        edge += rtl ? -width : width
        return { name, x, y: row.y, width, height: row.height, scale }
      })
    }),
  }))
  const bottom = gate ? Math.max(311, top + rowCount * pitch + 19) : top + (rowCount || 6) * pitch
  const height = Math.max(360, bottom + (gate ? 49 : 73))
  const lamps = Array.from({ length: gate?.lamps ?? 0 }, (_, index): Point => {
    const x = artwork === 'arch' ? center + (index - 4) * 35 : center + (index - 3.5) * 42
    const y = artwork === 'arch' ? 39 + 0.00385 * (x - center) ** 2 : 88
    return [x, y]
  })

  return { artwork, width, height, bottom, rows, rtl, size, lamps }
}

export function paintMilestoneScene(
  canvas: HTMLCanvasElement,
  scene: Scene,
  roof: HTMLImageElement | undefined,
) {
  canvas.width = scene.width * 3
  canvas.height = scene.height * 3
  const ctx = canvas.getContext('2d')
  if (!ctx) return
  ctx.scale(3, 3)
  paintScene(ctx, scene, roof)
}

export function drawMilestone({
  scene,
  roof,
  title,
  heading,
  count,
  dates,
}: {
  scene: Scene
  roof: HTMLImageElement | undefined
  title: string
  heading: string
  count: string
  dates: string
}) {
  const canvas = document.createElement('canvas')
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('Canvas unavailable')
  const header = 83
  canvas.width = scene.width * 4
  canvas.height = (header + scene.height + (dates ? 46 : 32)) * 4
  ctx.scale(4, 4)
  ctx.fillStyle = dawnSky
  ctx.fillRect(0, 0, scene.width, canvas.height / 4)

  ctx.save()
  ctx.translate(0, header)
  paintScene(ctx, scene, roof)
  ctx.fillStyle = ink
  ctx.font = `600 ${scene.size}px ${font}`
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  for (const { tiles } of scene.rows) {
    for (const { name, x, y, width, height, scale } of tiles) {
      const firstLetter = name.match(/\p{Letter}/u)?.[0]
      ctx.direction =
        firstLetter && /[\p{Script=Arabic}\p{Script=Hebrew}]/u.test(firstLetter) ? 'rtl' : 'ltr'
      ctx.save()
      ctx.translate(x + width / 2, y + height / 2)
      ctx.scale(scale, 1)
      if (scene.artwork !== 'tower') {
        ctx.fillStyle = '#f9d4a9'
        ctx.fillText(name, 0, 1)
        ctx.fillStyle = ink
      }
      ctx.fillText(name, 0, 0)
      ctx.restore()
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
  ctx.fillStyle = dawnLight
  ctx.fillText(heading, start, 48, scene.width - 32)
  ctx.font = `400 13px ${font}`
  ctx.fillStyle = '#fff3da'
  ctx.fillText(count, start, 67, scene.width - 32)
  ctx.textAlign = 'center'
  ctx.font = `600 13px ${font}`
  ctx.fillText(scene.rtl ? 'رجال الفجر' : 'Men of Dawn', center, header + scene.height + 16)
  if (dates) {
    ctx.font = `400 12px ${font}`
    ctx.fillText(dates, center, header + scene.height + 32)
  }
  return canvas
}

function paintScene(
  ctx: CanvasRenderingContext2D,
  scene: Scene,
  roof: HTMLImageElement | undefined,
) {
  const { artwork, height } = scene
  const sky = ctx.createLinearGradient(0, 0, 16, height)
  sky.addColorStop(0, dawnSky)
  sky.addColorStop(0.52, '#725b58')
  sky.addColorStop(1, '#c49973')
  ctx.fillStyle = sky
  ctx.fillRect(0, 0, width, height)
  for (const [x, y, radius] of [
    [45, 28, 0.9],
    [28, 73, 1.15],
    [82, 5, 0.75],
    [310, 35, 0.8],
    [367, 7, 1.1],
    [350, 72, 1.2],
    [289, 9, 0.95],
    [23, 133, 0.7],
    [366, 143, 0.8],
  ]) {
    dot(ctx, '#ffe7b0a1', x, y, radius)
  }
  polygon(ctx, '#394b47', [
    [0, height - 41],
    [74, height - 84],
    [126, height - 57],
    [221, height - 103],
    [300, height - 64],
    [width, height - 89],
    [width, height],
    [0, height],
  ])
  polygon(ctx, '#22353c', [
    [0, height - 23],
    [91, height - 48],
    [185, height - 16],
    [289, height - 52],
    [width, height - 31],
    [width, height],
    [0, height],
  ])

  if (artwork === 'tower') {
    paintTower(ctx, scene, roof)
  } else {
    paintGate(ctx, { artwork, bottom: scene.bottom, rows: scene.rows, lamps: scene.lamps, height })
  }
  // An even dusting of grain ties together the sky, clay, and timber.
  let grain = 123
  for (let i = 0; i < 1450; i++) {
    grain = (Math.imul(grain, 1664525) + 1013904223) >>> 0
    const x = (grain / 4294967296) * width
    grain = (Math.imul(grain, 1664525) + 1013904223) >>> 0
    ctx.fillStyle = i % 2 ? '#fdf1cc17' : '#151d2817'
    ctx.fillRect(x, (grain / 4294967296) * height, 0.9, 0.9)
  }
}

function paintTower(
  ctx: CanvasRenderingContext2D,
  { rows, bottom }: Scene,
  roof: HTMLImageElement | undefined,
) {
  const roofTop = 26
  const eave = 82
  const first = rows[0] ?? { x: 63.5, width: 263 }
  const last = rows.at(-1) ?? { x: 26.5, width: 337 }
  const eaveLeft = first.x - 16
  const eaveRight = width - eaveLeft
  const baseWidth = last.width + 3
  const baseLeft = (width - baseWidth) / 2
  dot(ctx, dawnLight, center - 3, 58, 52)
  ctx.beginPath()
  ctx.arc(center - 3, 58, 57, 0, Math.PI * 2)
  ctx.strokeStyle = '#ffe2a883'
  ctx.lineWidth = 0.8
  ctx.stroke()
  polygon(ctx, '#254551', [
    [eaveLeft, eave],
    [center - 3, roofTop],
    [eaveRight, eave],
  ])
  if (roof) {
    ctx.save()
    ctx.clip()
    ctx.globalAlpha = 0.55
    ctx.drawImage(roof, 244, 106, 141, 73, eaveLeft, roofTop, eaveRight - eaveLeft, eave - roofTop)
    ctx.restore()
  }
  polygon(ctx, '#18283961', [
    [center - 3, roofTop],
    [eaveRight, eave],
    [center - 2, eave],
  ])
  rect(ctx, '#ba976c', eaveLeft - 2, eave - 3, eaveRight - eaveLeft + 4, 5)

  const masonry =
    rows.length > 0
      ? rows
      : Array.from({ length: 6 }, (_, index) => {
          const rowWidth = 263 + (74 * index) / 5
          const x = (width - rowWidth) / 2
          const y = 83 + index * 34
          const count = index === 0 ? 3 : 4
          const brickWidth = rowWidth / count
          return {
            x,
            y,
            width: rowWidth,
            height: 34,
            tiles: Array.from({ length: count }, (_, column) => ({
              x: x + column * brickWidth,
              y,
              width: brickWidth,
              height: 34,
            })),
          }
        })

  let brick = 0
  for (const [index, row] of masonry.entries()) {
    rect(ctx, index < 3 ? '#613e36' : '#684c42', row.x - 4, row.y, row.width + 8, row.height + 2, 1)
    if (index > 0 && index % 2 === 0) {
      rect(ctx, '#254551', row.x - 9, row.y - 2, row.width + 18, 5)
    }
    for (const { x, y, width, height } of row.tiles) {
      rect(
        ctx,
        brickColors[(brick + index * 2) % brickColors.length],
        x + 1.35,
        y + 2,
        width - 2.7,
        height - 3.1,
        1.1,
      )
      stroke(ctx, '#ffe7bd87', [x + 3, y + 3.4], [x + width - 3, y + 3.4])
      stroke(ctx, '#68433750', [x + 3, y + height - 2], [x + width - 3, y + height - 2])
      for (let speck = 0; speck < 7; speck++) {
        const dx = (brick * 17 + speck * 11) % Math.max(1, width - 8)
        const dy = (speck * 13) % (height - 10)
        dot(ctx, speck % 2 ? '#fff0c76b' : '#603e333e', x + 4 + dx, y + 5 + dy, 0.55)
      }
      brick++
    }
  }
  rect(ctx, '#613e36', baseLeft, bottom, baseWidth, 36, 2)
  rect(ctx, '#283f44', center - 25, bottom + 7, 50, 32, [24, 24, 0, 0])
  rect(ctx, '#f2bd78', center - 19, bottom + 11, 38, 29, [18, 18, 0, 0])
  stroke(ctx, '#bd8658', [center, bottom + 13], [center, bottom + 39])
  rect(ctx, '#254551', baseLeft - 7, bottom + 35, baseWidth + 14, 7, 1)
  rect(ctx, '#e1ba7d', baseLeft + 4, bottom + 43, baseWidth - 8, 2, 1)
}

function paintGate(
  ctx: CanvasRenderingContext2D,
  {
    artwork,
    bottom,
    rows,
    lamps,
    height,
  }: Pick<Scene, 'rows' | 'lamps' | 'height' | 'bottom'> & {
    artwork: 'arch' | 'gate'
  },
) {
  const rounded = artwork === 'arch'
  const spring = rounded ? 130 : 106
  const frame = portal(spring, bottom, 159, rounded ? 114 : 34)
  const entrance = portal(spring + 4, bottom, 125, rounded ? 82 : 14)
  ctx.fillStyle = '#785643'
  ctx.fill(frame)
  ctx.strokeStyle = '#d9ac79'
  ctx.lineWidth = 2
  ctx.stroke(frame)

  ctx.save()
  ctx.clip(frame)
  for (let y = spring; y < bottom; y += 24) {
    stroke(ctx, '#bb936a', [32, y], [358, y])
    const offset = y % 48 ? 16 : 0
    for (const x of [49 + offset, 319 + offset]) stroke(ctx, '#513933', [x, y], [x, y + 24])
  }
  if (rounded) {
    for (let i = 1; i < 10; i++) {
      const angle = (i * Math.PI) / 10
      stroke(
        ctx,
        '#d9ac7970',
        [center + Math.cos(angle) * 124, spring - Math.sin(angle) * 79],
        [center + Math.cos(angle) * 159, spring - Math.sin(angle) * 114],
      )
    }
  } else {
    rect(ctx, '#b6865b', 34, 73, 322, 20)
    rect(ctx, '#edc792', 30, 71, 330, 4)
    rect(ctx, '#54413b', 30, 94, 330, 4)
  }
  ctx.restore()

  ctx.save()
  ctx.clip(entrance)
  const passage = ctx.createLinearGradient(0, spring - 66, 0, bottom)
  passage.addColorStop(0, '#55495b')
  passage.addColorStop(0.57, '#e9a874')
  passage.addColorStop(0.73, '#ffe2ac')
  passage.addColorStop(1, '#a47053')
  ctx.fillStyle = passage
  ctx.fillRect(0, 0, width, bottom)
  const horizon = bottom - 72
  dot(ctx, '#ffedbd', center + 4, horizon - 38, 20)
  polygon(ctx, '#9d6d50', [
    [63, horizon],
    [95, horizon - 21],
    [141, horizon],
    [162, horizon - 22],
    [188, horizon - 5],
    [227, horizon - 21],
    [270, horizon - 6],
    [310, horizon - 16],
    [328, horizon + 16],
    [63, horizon + 16],
  ])
  rect(ctx, '#6d5647', 174, horizon - 15, 42, 16)
  ctx.fillStyle = '#6d5647'
  ctx.beginPath()
  ctx.ellipse(center, horizon - 15, 21, 17, 0, Math.PI, 0)
  ctx.fill()
  rect(ctx, '#6d5647', 223, horizon - 47, 5, 47)
  polygon(ctx, '#6d5647', [
    [221, horizon - 47],
    [225.5, horizon - 57],
    [230, horizon - 47],
  ])
  polygon(ctx, '#d6a77a', [
    [176, horizon],
    [213, horizon],
    [289, bottom],
    [101, bottom],
  ])
  for (const x of [108, 158, 232, 282]) {
    stroke(ctx, '#86604d', [center + (x - center) * 0.2, horizon], [x, bottom])
  }
  for (const offset of [8, 20, 36, 57]) {
    stroke(ctx, '#9a6f53', [122, horizon + offset], [268, horizon + offset])
  }
  ctx.restore()

  rect(ctx, '#c89868', 14, bottom - 2, 362, 9, 1)
  rect(ctx, '#87634f', 9, bottom + 6, 372, 6, 1)
  polygon(ctx, '#c69a70', [
    [145, bottom + 12],
    [245, bottom + 12],
    [287, height],
    [103, height],
  ])
  stroke(ctx, '#eee0ae80', [111, height - 8], [279, height - 8])
  stroke(ctx, '#79523f88', [151, bottom + 12], [126, height])
  stroke(ctx, '#79523f88', [239, bottom + 12], [264, height])

  const { top, pitch, rows: blankRows } = door[artwork]
  const panelRows =
    rows.length > 0
      ? rows
      : Array.from({ length: blankRows }, (_, index) => ({ y: top + index * pitch, height: pitch }))
  paintDoor(ctx, leftWing, top, bottom, panelRows, false)
  paintDoor(ctx, rightWing, top, bottom, panelRows, true)

  ctx.beginPath()
  for (const [index, [x, y]] of lamps.entries()) {
    if (index === 0) ctx.moveTo(x, y - 10)
    else ctx.lineTo(x, y - 10)
  }
  ctx.strokeStyle = '#583d2b'
  ctx.lineWidth = 1.2
  ctx.stroke()
  for (const [x, y] of lamps) paintLamp(ctx, x, y)
}

function portal(spring: number, bottom: number, radiusX: number, radiusY: number) {
  const path = new Path2D()
  path.moveTo(center - radiusX, bottom)
  path.lineTo(center - radiusX, spring)
  path.ellipse(center, spring, radiusX, radiusY, 0, Math.PI, 0)
  path.lineTo(center + radiusX, bottom)
  path.closePath()
  return path
}

function paintDoor(
  ctx: CanvasRenderingContext2D,
  wing: Band,
  top: number,
  bottom: number,
  rows: Pick<Row, 'y' | 'height'>[],
  right: boolean,
) {
  const { x, width } = wing
  const edge = x + width
  const outer = right ? edge + 4 : x - 4
  const hinge = right ? x : edge
  const shape: Point[] = [
    [outer, top - 25],
    [hinge, top - 9],
    [hinge, bottom],
    [outer, bottom + 15],
  ]
  const timber = ctx.createLinearGradient(x, top, edge, top)
  timber.addColorStop(0, right ? '#674535' : '#91613f')
  timber.addColorStop(0.55, '#a26c47')
  timber.addColorStop(1, right ? '#91613f' : '#674535')
  polygon(ctx, timber, shape)
  ctx.save()
  ctx.clip()
  for (const { y, height } of rows) {
    const panel = ctx.createLinearGradient(0, y, 0, y + height)
    panel.addColorStop(0, '#a07250')
    panel.addColorStop(0.22, '#c18e62')
    panel.addColorStop(1, '#c79569')
    rect(ctx, '#664332', x + 1, y + 1, width - 2, height - 2, 2)
    rect(ctx, panel, x + 3, y + 3, width - 6, height - 6, 2)
    stroke(ctx, '#f7d0a788', [x + 4, y + height - 4], [edge - 4, y + height - 4])
    for (let knot = 0; knot < 3; knot++) {
      const at = y + 6 + knot * (height / 4)
      ctx.beginPath()
      ctx.moveTo(x + 4, at)
      ctx.bezierCurveTo(x + 47, at + 3, x + 65, at - 5, edge - 4, at + (knot % 2) * 3)
      ctx.strokeStyle = knot % 2 ? '#75452e26' : '#ffedc934'
      ctx.lineWidth = 0.8
      ctx.stroke()
    }
  }
  stroke(
    ctx,
    '#e1b182',
    [outer + (right ? -2 : 2), top - 25],
    [outer + (right ? -2 : 2), bottom + 15],
    2.5,
  )
  stroke(ctx, '#e1b182', [outer, top - 24], [hinge, top - 8], 2)
  stroke(ctx, '#5e3b2b', [outer, bottom + 9], [hinge, bottom - 5], 3)
  ctx.restore()
  stroke(ctx, '#2f2a29', [hinge, top - 8], [hinge, bottom], 3)
  rect(ctx, '#916947', right ? hinge + 1 : hinge - 9, bottom - 24, 8, 17, 2)
  dot(ctx, '#f2bf75', right ? hinge + 5 : hinge - 5, bottom - 20, 1.7)
}

function paintLamp(ctx: CanvasRenderingContext2D, x: number, y: number) {
  const light = ctx.createRadialGradient(x, y, 2, x, y, 20)
  light.addColorStop(0, '#ffc47787')
  light.addColorStop(1, '#ffc47700')
  rect(ctx, light, x - 20, y - 20, 40, 40)
  stroke(ctx, '#503628', [x, y - 12], [x, y - 7], 1.4)
  polygon(ctx, '#52382c', [
    [x - 6, y - 5],
    [x, y - 10],
    [x + 6, y - 5],
  ])
  rect(ctx, '#684331', x - 5, y - 5, 10, 12, 2)
  rect(ctx, '#ffcc80', x - 3.5, y - 4, 7, 8, 1.6)
  dot(ctx, '#fff0ae', x, y + 1, 2.7)
  stroke(ctx, '#9b663a', [x, y - 4], [x, y + 4], 0.75)
  rect(ctx, '#52382c', x - 6, y + 5, 12, 2, 1)
}

function rect(
  ctx: CanvasRenderingContext2D,
  color: string | CanvasGradient,
  x: number,
  y: number,
  width: number,
  height: number,
  radius: number | number[] = 0,
) {
  ctx.fillStyle = color
  ctx.beginPath()
  ctx.roundRect(x, y, width, height, radius)
  ctx.fill()
}

function dot(ctx: CanvasRenderingContext2D, color: string, x: number, y: number, radius: number) {
  ctx.fillStyle = color
  ctx.beginPath()
  ctx.arc(x, y, radius, 0, Math.PI * 2)
  ctx.fill()
}

function stroke(ctx: CanvasRenderingContext2D, color: string, from: Point, to: Point, width = 1) {
  ctx.strokeStyle = color
  ctx.lineWidth = width
  ctx.beginPath()
  ctx.moveTo(...from)
  ctx.lineTo(...to)
  ctx.stroke()
}

function polygon(ctx: CanvasRenderingContext2D, color: string | CanvasGradient, points: Point[]) {
  ctx.fillStyle = color
  ctx.beginPath()
  for (const [x, y] of points) ctx.lineTo(x, y)
  ctx.closePath()
  ctx.fill()
}
