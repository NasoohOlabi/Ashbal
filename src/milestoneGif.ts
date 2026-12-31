import { GIFEncoder, applyPalette, quantize } from 'gifenc'
import type { Language } from './useLanguage'

const width = 390
const arcTop = 90
const font = '"Ashbal Plex Arabic", "Ashbal Plex", sans-serif'
const delay = 100
const cycle = 6000

type Poster = {
  score: string
  title: string
  heading: string
  count: string
  dates: string
  language: Language
  names: string[]
  message: string
}

function drawPoster(card: HTMLElement, poster: Poster, arcHeight: number) {
  const canvas = document.createElement('canvas')
  const ctx = canvas.getContext('2d', { willReadFrequently: true })
  if (!ctx) throw new Error('Canvas unavailable')
  const styles = getComputedStyle(card)
  const color = (name: string) => styles.getPropertyValue(`--dawn-${name}`).trim()
  const rtl = poster.language === 'ar'
  const header = arcTop + arcHeight
  const gap = 8
  const inset = 16
  const inner = width - 2 * inset
  const tile = (inner - gap) / 2
  const nameWidth = tile - 28
  const lineHeight = 21
  ctx.font = `500 14px ${font}`
  const wrap = (text: string, limit: number) => {
    const lines: string[] = []
    let line = ''
    for (const word of text.split(/\s+/)) {
      const next = line ? `${line} ${word}` : word
      if (line && ctx.measureText(next).width > limit) {
        lines.push(line)
        line = word
      } else line = next
    }
    return [...lines, line]
  }

  let y = header + inset
  const rows = []
  for (let i = 0; i < poster.names.length; i += 2) {
    const cells = poster.names.slice(i, i + 2).map((name) => wrap(name, nameWidth))
    const height = 12 + lineHeight * Math.max(...cells.map((lines) => lines.length))
    rows.push({ cells, y, height })
    y += height + gap
  }
  const message = wrap(poster.message, inner)
  const height = y + 68 + message.length * lineHeight
  // Keep the previous scale for tall rosters to limit full-frame encoding memory on phones.
  const scale = width * height * 9 <= 6_000_000 ? 3 : 2
  canvas.width = width * scale
  canvas.height = height * scale
  ctx.scale(scale, scale)
  ctx.fillStyle = '#fff'
  ctx.fillRect(0, 0, width, canvas.height / scale)
  const sky = ctx.createLinearGradient(0, 0, 0, header)
  sky.addColorStop(0, color('sky-start'))
  sky.addColorStop(1, color('sky-end'))
  ctx.fillStyle = sky
  ctx.fillRect(0, 0, width, header)
  ctx.textBaseline = 'middle'
  ctx.direction = rtl ? 'rtl' : 'ltr'
  const start = rtl ? width - inset : inset
  ctx.fillStyle = '#fffaf0'
  ctx.font = `700 21px ${font}`
  ctx.fillText(poster.title, start, 29, inner - 84)
  ctx.fillStyle = color('accent')
  ctx.font = `600 15px ${font}`
  ctx.fillText(poster.heading, start, 57, inner / 2)
  ctx.beginPath()
  const badge = rtl ? inset : width - inset - 72
  ctx.roundRect(badge, 16, 72, 26, 13)
  ctx.fill()
  ctx.textAlign = 'end'
  ctx.fillStyle = '#f4eddd'
  ctx.fillText(poster.count, width - start, 57, inner / 2)
  ctx.textAlign = 'center'
  ctx.direction = 'ltr'
  ctx.fillStyle = color('sky-start')
  ctx.fillText(poster.score, badge + 36, 29, 64)

  ctx.font = `500 14px ${font}`
  for (const row of rows) {
    row.cells.forEach((lines, index) => {
      const x = inset + (rtl ? 1 - index : index) * (tile + gap)
      const mid = row.y + row.height / 2
      ctx.fillStyle = color('name-bg')
      ctx.beginPath()
      ctx.roundRect(x, row.y, tile, row.height, 10)
      ctx.fill()
      ctx.fillStyle = color('accent')
      ctx.beginPath()
      ctx.arc(x + (rtl ? tile - 12 : 12), mid, 2.5, 0, 2 * Math.PI)
      ctx.fill()
      ctx.fillStyle = color('name-ink')
      ctx.direction = /[\p{Script=Arabic}\p{Script=Hebrew}]/u.test(lines.join(' ')) ? 'rtl' : 'ltr'
      lines.forEach((line, i) =>
        ctx.fillText(
          line,
          x + tile / 2 + (rtl ? -6 : 6),
          mid + (i - (lines.length - 1) / 2) * lineHeight,
          nameWidth,
        ),
      )
    })
  }
  ctx.direction = rtl ? 'rtl' : 'ltr'
  ctx.fillStyle = color('name-ink')
  message.forEach((line, i) => ctx.fillText(line, width / 2, y + 16 + i * lineHeight, inner))
  y += message.length * lineHeight + 10
  ctx.fillStyle = color('sky-end')
  ctx.fillRect(0, y, width, 58)
  ctx.fillStyle = '#fffaf0'
  ctx.font = `600 14px ${font}`
  ctx.fillText(rtl ? 'رجال الفجر' : 'Men of Dawn', width / 2, y + 17)
  ctx.font = `500 13px ${font}`
  ctx.fillText(poster.dates, width / 2, y + 39, inner)
  return { ctx, scale }
}

export async function milestoneGif(card: HTMLElement, poster: Poster) {
  const source = card.querySelector<SVGSVGElement>('.dawn-lantern-arc')
  if (!source) throw new Error('Lanterns unavailable')
  // Animate a private copy even when the page is paused or prefers reduced motion.
  const svg = source.cloneNode(true) as SVGSVGElement
  const height = source.height.baseVal.value
  await document.fonts.ready
  const { ctx, scale } = drawPoster(card, poster, height)
  svg.setAttribute('color', getComputedStyle(source).color)
  svg.setAttribute('viewBox', `0 0 ${width} ${height}`)
  svg.setAttribute('width', String(width * scale))
  svg.setAttribute('height', String(height * scale))
  const lamps = Array.from(svg.querySelectorAll('[data-dawn-lamp]'), (lamp) => ({
    light: lamp.querySelector('.lantern-light')!,
    halo: lamp.querySelector<SVGCircleElement>('.lantern-halo'),
  }))
  const w = ctx.canvas.width
  const top = arcTop * scale
  const sky = ctx.getImageData(0, top, w, height * scale)
  const gif = GIFEncoder()
  const serializer = new XMLSerializer()
  const image = new Image()
  let palette: number[][] = []
  let previous = new Uint8Array(0)
  for (let time = 0; time < cycle; time += delay) {
    lamps.forEach(({ light, halo }, index) => {
      if (halo) {
        const glow = (1 - Math.cos(((time + index * 390) * 2 * Math.PI) / cycle)) / 2
        light.setAttribute('opacity', String(0.92 + 0.08 * glow))
        halo.setAttribute('opacity', String(0.9 + 0.1 * glow))
        halo.setAttribute(
          'transform',
          `translate(0 24) scale(${0.98 + 0.06 * glow}) translate(0 -24)`,
        )
      } else {
        // Stagger the two weak wicks and alternate single and double flashes.
        const phase = (time + (index === 0 ? 100 : 600)) % 1500
        light.setAttribute('opacity', phase === 0 || phase === 200 || phase === 900 ? '1' : '0.11')
      }
    })
    image.src =
      'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(serializer.serializeToString(svg))
    await image.decode()
    ctx.putImageData(sky, 0, top)
    ctx.drawImage(image, 0, arcTop, width, height)
    // Keep the full first frame. Subsequent frames only update changed lantern pixels.
    if (time === 0) {
      const data = ctx.getImageData(0, 0, w, ctx.canvas.height).data
      palette = quantize(data, 255)
      const first = applyPalette(data, palette)
      previous = first.slice(top * w, (top + sky.height) * w)
      gif.writeFrame(first, w, ctx.canvas.height, {
        palette: [...palette, [0, 0, 0]],
        delay,
        repeat: 0,
        dispose: 1,
      })
    } else {
      const current = applyPalette(ctx.getImageData(0, top, w, sky.height).data, palette)
      const pixels = new Uint8Array(w * (top + sky.height)).fill(255)
      for (let i = 0; i < current.length; i++) {
        if (previous[i] !== current[i]) pixels[top * w + i] = current[i]
      }
      previous = current
      gif.writeFrame(pixels, w, top + sky.height, {
        delay,
        dispose: 1,
        transparent: true,
        transparentIndex: 255,
      })
    }
  }
  gif.finish()
  return new Blob([gif.bytes()], { type: 'image/gif' })
}
