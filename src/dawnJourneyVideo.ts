import { z } from 'zod'
import { journeyCountCopy, planJourney } from './dawnJourneyModel'
import type { Language } from './useLanguage'

export const dawnVideoMaxDates = 30

export const dawnVideoSchema = z
  .strictObject({
    dates: z.array(z.iso.date()).max(dawnVideoMaxDates),
    patterns: z.record(z.string().regex(/^[01]{1,30}$/), z.int().positive()),
  })
  .refine(({ dates, patterns }) => {
    const keys = Object.keys(patterns)
    return (
      keys.every((pattern) => pattern.length === dates.length && pattern.includes('1')) &&
      dates.every(
        (date, index) =>
          (index === 0 || dates[index - 1] < date) &&
          keys.some((pattern) => pattern[index] === '1'),
      )
    )
  })

type VideoData = z.infer<typeof dawnVideoSchema>
type JourneyPlan = ReturnType<typeof planJourney>

const width = 720
const height = 405
const revealMs = 380
const marchMs = 720
const stopMs = 1540
const finalHoldMs = 900
const palette = {
  date: '#ffda8f',
  text: '#f0f2d9',
  loss: '#c5d9ce',
  gain: '#b8e3cc',
  first: '#f9fff3',
  repeat: '#bceba5',
  streak: '#66e86a',
  returned: '#73ded4',
  held: '#ccd5bc',
}
const formats = ['video/mp4;codecs=avc1', 'video/mp4', 'video/webm;codecs=vp8', 'video/webm']

export function supportsDawnVideo() {
  return (
    typeof HTMLCanvasElement.prototype.captureStream === 'function' &&
    typeof MediaRecorder !== 'undefined' &&
    formats.some((format) => MediaRecorder.isTypeSupported(format))
  )
}

function mix(from: number, to: number, progress: number) {
  return from + (to - from) * progress
}

function ease(value: number) {
  const amount = Math.min(1, Math.max(0, value))
  return amount * amount * (3 - 2 * amount)
}

function cameraAt(days: JourneyPlan['days'], day: number) {
  return {
    center: (days[Math.max(0, day - 2)].x + days[day].x) / 2,
    zoom: day === 0 ? 1.18 : day === 1 ? 1.12 : 1,
  }
}

function circle(context: CanvasRenderingContext2D, x: number, y: number, radius: number) {
  context.beginPath()
  context.arc(x, y, radius, 0, Math.PI * 2)
}

function dawnPainter({
  context,
  data,
  language,
}: {
  context: CanvasRenderingContext2D
  data: VideoData
  language: Language
}) {
  const ar = language === 'ar'
  const countCopy = journeyCountCopy[language]
  const { initial, days, layout } = planJourney({
    data: {
      dates: data.dates,
      students: Object.entries(data.patterns).flatMap(([pattern, count]) =>
        Array.from({ length: count }, () => ({ id: null, pattern })),
      ),
    },
    ar,
    vertical: false,
  })
  const locale = ar ? 'ar-SY-u-nu-arab' : 'en-GB'
  const number = new Intl.NumberFormat(locale)
  const date = new Intl.DateTimeFormat(locale, {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    timeZone: 'UTC',
  })
  const range = date.formatRange(
    new Date(data.dates[0]),
    new Date(data.dates[data.dates.length - 1]),
  )
  const labels = days.map(
    ({ date }) =>
      `${number.format(Number(date.slice(8)))}/${number.format(Number(date.slice(5, 7)))}`,
  )
  const cameras = days.map((_, day) => cameraAt(days, day))
  const gradient = context.createLinearGradient(0, 0, width * 0.25, height)
  gradient.addColorStop(0, '#102720')
  gradient.addColorStop(1, '#193f34')
  const glow = context.createRadialGradient(0, height, 0, 0, height, width * 0.6)
  glow.addColorStop(0, '#b58b4829')
  glow.addColorStop(1, '#b58b4800')

  return function paint(time: number) {
    const day = Math.min(days.length - 1, Math.floor(time / stopMs))
    const elapsed = time - day * stopMs
    const reveal = ease(elapsed / revealMs)
    const march = ease((elapsed - revealMs) / marchMs)
    const prior = days[day - 1]?.dots ?? initial
    const active = march > 0 ? days[day] : days[day - 1]
    const dots = active?.dots ?? initial
    const previousCamera = cameras[Math.max(0, day - 1)]
    const camera = cameras[day]
    const zoom = mix(previousCamera.zoom, camera.zoom, reveal)
    const center = mix(previousCamera.center, camera.center, reveal)
    const left = center - width / (2 * zoom)
    const right = center + width / (2 * zoom)

    context.fillStyle = gradient
    context.fillRect(0, 0, width, height)
    context.fillStyle = glow
    context.fillRect(0, 0, width, height)
    context.direction = ar ? 'rtl' : 'ltr'
    context.textAlign = 'start'
    const textX = ar ? width - 36 : 36
    context.fillStyle = palette.date
    context.font = '600 16px sans-serif'
    context.fillText(ar ? 'رجال الفجر' : 'Men of Dawn', textX, 33)
    context.fillStyle = palette.text
    context.font = '700 31px sans-serif'
    context.fillText(ar ? 'مسار الحضور' : 'Attendance journey', textX, 68)
    context.font = '500 16px sans-serif'
    context.fillText(range, textX, 93)
    context.direction = 'ltr'
    context.textAlign = ar ? 'left' : 'right'
    context.fillText(`${number.format(day + 1)} / ${number.format(days.length)}`, width - textX, 68)

    context.save()
    context.translate(width / 2 - center * zoom, 122 - layout.dateY * zoom)
    context.scale(zoom, zoom)
    context.beginPath()
    context.moveTo(days[0].x, layout.markerY)
    context.lineTo(mix(days[Math.max(0, day - 1)].x, days[day].x, reveal), layout.markerY)
    context.strokeStyle = '#94b6a48a'
    context.lineWidth = 2
    context.setLineDash([3, 7])
    context.stroke()
    context.setLineDash([])

    context.textAlign = 'center'
    for (let stop = Math.max(0, day - 3); stop <= day; stop++) {
      const { x, present, joinedAtStop } = days[stop]
      if (x + layout.platformWidth / 2 < left || x - layout.platformWidth / 2 > right) continue
      context.globalAlpha = stop === day ? reveal : 1
      context.beginPath()
      context.roundRect(
        x - layout.platformWidth / 2,
        layout.platformY,
        layout.platformWidth,
        layout.platformHeight,
        13,
      )
      context.fillStyle = stop === day ? '#c5d69c0b' : '#b0d1a607'
      context.strokeStyle = stop === day ? '#f3d9a2c9' : '#9cb6a474'
      context.lineWidth = 1
      context.fill()
      context.stroke()
      circle(context, x, layout.markerY, 7)
      context.fillStyle = stop === day ? palette.date : '#b4cdb5'
      context.fill()
      context.strokeStyle = '#213f34'
      context.lineWidth = 4
      context.stroke()
      context.font = '650 18px sans-serif'
      context.fillStyle = stop === day ? palette.date : palette.text
      context.direction = 'ltr'
      context.fillText(labels[stop], x, layout.dateY)
      context.direction = ar ? 'rtl' : 'ltr'
      context.font = '650 16px sans-serif'
      context.fillStyle = palette.text
      context.fillText(countCopy.present(number.format(present)), x, layout.countY)
      if (joinedAtStop > 0) {
        const label = countCopy.joined(number.format(joinedAtStop))
        context.font = '650 12px sans-serif'
        const halfLabel = context.measureText(label).width / 2
        if (x - halfLabel >= left && x + halfLabel <= right) {
          context.fillStyle = palette.gain
          context.fillText(label, x, layout.gainY)
        }
      }

      const lost = active?.heldAtStop[stop - 1]
      if (!lost) continue
      const gapX = (days[stop - 1].x + x) / 2
      const label = countCopy.lost(number.format(lost))
      context.font = '650 14px sans-serif'
      const halfLabel = context.measureText(label).width / 2
      if (gapX - halfLabel < left || gapX + halfLabel > right) continue
      context.fillStyle = palette.loss
      context.fillText(label, gapX, layout.countY)
    }

    for (const [index, dot] of dots.entries()) {
      if (dot.status === 'unseen') continue
      const before = prior[index]
      const x = mix(before.x, dot.x, march)
      if (x < left - 12 || x > right + 12) continue
      const y = mix(before.y, dot.y, march)
      context.globalAlpha = before.status === 'unseen' ? march : 1
      context.lineWidth = 1.4
      if (dot.status === 'streak' || dot.status === 'returned') {
        circle(context, x, y, dot.haloRadius)
        context.strokeStyle = dot.status === 'streak' ? '#dcffaf' : palette.returned
        context.setLineDash(dot.status === 'returned' ? [3, 2] : [])
        context.stroke()
      }
      circle(context, x, y, dot.dotRadius)
      if (dot.status === 'held') {
        context.strokeStyle = palette.held
        context.setLineDash([2, 2])
        context.stroke()
      } else {
        context.fillStyle = palette[dot.status]
        context.fill()
      }
    }
    context.restore()
  }
}

function startRecorder(stream: MediaStream) {
  for (const mimeType of formats) {
    if (!MediaRecorder.isTypeSupported(mimeType)) continue
    try {
      const recorder = new MediaRecorder(stream, { mimeType, videoBitsPerSecond: 2_500_000 })
      recorder.start()
      return recorder
    } catch {
      // Some encoders report support but cannot start on the current device.
    }
  }
  throw new Error('Dawn video encoder unavailable')
}

export async function createDawnVideo({
  data,
  language,
  signal,
}: {
  data: VideoData
  language: Language
  signal: AbortSignal
}) {
  signal.throwIfAborted()
  const canvas = document.createElement('canvas')
  canvas.width = 1280
  canvas.height = 720
  const context = canvas.getContext('2d', { alpha: false })
  if (!context || data.dates.length === 0) throw new Error('Dawn video canvas unavailable')
  context.scale(canvas.width / width, canvas.height / height)
  const paint = dawnPainter({ context, data, language })
  paint(0)
  const stream = canvas.captureStream(30)
  let recorder: MediaRecorder | undefined
  let frame = 0
  let removeListeners = () => {}
  try {
    const encoder = startRecorder(stream)
    recorder = encoder
    const duration = data.dates.length * stopMs + finalHoldMs
    const chunks: Blob[] = []
    let start = performance.now()
    let pausedAt = start
    let finished = false
    return await new Promise<Blob>((resolve, reject) => {
      const abort = () => reject(signal.reason)
      const visibility = () => {
        if (document.hidden && encoder.state === 'recording') {
          pausedAt = performance.now()
          encoder.pause()
        } else if (!document.hidden && encoder.state === 'paused') {
          start += performance.now() - pausedAt
          encoder.resume()
        }
      }
      const draw = (now: number) => {
        try {
          if (encoder.state === 'recording') {
            const time = Math.max(0, now - start)
            paint(time)
            if (time >= duration) {
              finished = true
              encoder.stop()
              return
            }
          }
          frame = requestAnimationFrame(draw)
        } catch (error) {
          reject(error)
        }
      }
      encoder.ondataavailable = ({ data }) => {
        if (data.size > 0) chunks.push(data)
      }
      encoder.onerror = () => reject(new Error('Dawn video encoding failed'))
      encoder.onstop = () => {
        if (!finished || chunks.length === 0) reject(new Error('Dawn video recording stopped'))
        else resolve(new Blob(chunks, { type: chunks[0].type || encoder.mimeType }))
      }
      signal.addEventListener('abort', abort, { once: true })
      document.addEventListener('visibilitychange', visibility)
      removeListeners = () => {
        signal.removeEventListener('abort', abort)
        document.removeEventListener('visibilitychange', visibility)
        encoder.ondataavailable = null
        encoder.onerror = null
        encoder.onstop = null
      }
      visibility()
      frame = requestAnimationFrame(draw)
    })
  } finally {
    cancelAnimationFrame(frame)
    removeListeners()
    if (recorder && recorder.state !== 'inactive') recorder.stop()
    for (const track of stream.getTracks()) track.stop()
  }
}
