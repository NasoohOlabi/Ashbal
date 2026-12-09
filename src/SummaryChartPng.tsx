import { Button } from '@base-ui/react/button'
import { Download } from 'lucide-react'
import { useState } from 'react'

type Segment = { count: number; color: string }
type Chart = {
  title: string
  valueLabel: string
  max: number
  bars: { label: string; count: number; segments: Segment[] }[]
} & (
  | { kind: 'histogram'; ticks: number[]; axisLabel: string }
  | {
      kind: 'trend'
      mode: string
      average: number
      averageLabel: string
      earlier: string
      later: string
      legend: { label: string; color: string }[]
    }
)

const font = '"Ashbal Plex Arabic", "Ashbal Plex", Arial, sans-serif'
const ink = '#303722'
const muted = '#5c624f'
const axis = '#78806c'
const trend = '#8b520c'

export function SummaryChartDownload({
  ar,
  label,
  filename,
  getChart,
}: {
  ar: boolean
  label: string
  filename: string
  getChart: () => Chart
}) {
  const [state, setState] = useState<'ready' | 'saving' | 'failed'>('ready')

  async function download() {
    setState('saving')
    try {
      const chart = getChart()
      await Promise.allSettled([
        document.fonts.load(`700 32px ${font}`, chart.title),
        document.fonts.load(`400 18px ${font}`, `${chart.valueLabel} 0123456789-`),
        document.fonts.load(`600 18px ${font}`, '0123456789'),
      ])
      const canvas = drawChart(chart, ar)
      const blob = await new Promise<Blob>((resolve, reject) => {
        canvas.toBlob((value) => {
          if (value) resolve(value)
          else reject(new Error('Could not create PNG'))
        }, 'image/png')
      })
      const url = URL.createObjectURL(blob)
      const link = document.createElement('a')
      link.href = url
      link.download = filename
      document.body.append(link)
      try {
        link.click()
      } finally {
        link.remove()
        window.setTimeout(() => URL.revokeObjectURL(url), 60_000)
      }
      setState('ready')
    } catch {
      setState('failed')
    }
  }

  return (
    <>
      <Button
        type="button"
        className="secondary inline-flex size-11 shrink-0 items-center justify-center p-0 disabled:opacity-50"
        aria-label={label}
        title={label}
        disabled={state === 'saving'}
        focusableWhenDisabled
        onClick={() => void download()}
      >
        <Download size={18} aria-hidden="true" />
      </Button>
      {state === 'failed' && (
        <p role="alert" className="order-last col-span-full text-sm">
          {ar ? 'تعذر تنزيل المخطط. حاول مرة أخرى.' : 'Could not download the chart. Try again.'}
        </p>
      )}
    </>
  )
}

function drawChart(chart: Chart, ar: boolean) {
  const margin = 36
  const columnWidth = 94
  const plotHeight = 160
  const rowHeight = 232
  const plotTop = 112
  const plotStart = margin + (chart.kind === 'histogram' ? 56 : 0)
  const columns = Math.min(
    chart.bars.length,
    Math.max(12, Math.ceil(Math.sqrt((chart.bars.length * rowHeight) / columnWidth))),
  )
  const plotWidth = Math.max(840 - plotStart - margin, columns * columnWidth)
  const width = plotStart + plotWidth + margin
  const rows = Math.ceil(chart.bars.length / columns)
  const footer = plotTop + rows * rowHeight
  const height = footer + (chart.kind === 'trend' && chart.legend.length ? 76 : 44)
  // Fit long histories within mobile canvas limits while keeping every bar and label in the image.
  const scale = Math.min(1, 4096 / width, 4096 / height)
  const canvas = document.createElement('canvas')
  canvas.width = Math.floor(width * scale)
  canvas.height = Math.floor(height * scale)
  const ctx = canvas.getContext('2d', { alpha: false })
  if (!ctx) throw new Error('Canvas unavailable')

  ctx.scale(scale, scale)
  ctx.fillStyle = '#ffffff'
  ctx.fillRect(0, 0, width, height)
  ctx.direction = ar ? 'rtl' : 'ltr'
  ctx.textBaseline = 'middle'
  const x = (leading: number) => (ar ? width - leading : leading)
  const line = (from: number, to: number, y: number) => {
    ctx.beginPath()
    ctx.moveTo(x(from), y)
    ctx.lineTo(x(to), y)
    ctx.stroke()
  }

  ctx.textAlign = 'start'
  ctx.fillStyle = ink
  ctx.font = `700 32px ${font}`
  ctx.fillText(chart.title, x(margin), 47)
  ctx.fillStyle = muted
  ctx.font = `400 18px ${font}`
  ctx.fillText(
    chart.kind === 'trend' ? `${chart.mode} · ${chart.valueLabel}` : chart.valueLabel,
    x(margin),
    81,
  )
  if (chart.kind === 'trend' && chart.bars.length > 1) {
    ctx.textAlign = 'end'
    ctx.fillText(chart.averageLabel, x(width - margin), 81)
    const textWidth = ctx.measureText(chart.averageLabel).width
    ctx.strokeStyle = axis
    ctx.setLineDash([6, 5])
    line(width - margin - textWidth - 36, width - margin - textWidth - 10, 81)
    ctx.setLineDash([])
  }

  const slot = plotWidth / columns
  const barWidth = Math.min(44, slot * 0.6)
  const barHeight = (count: number) => (count / chart.max) * plotHeight
  for (let row = 0; row < rows; row++) {
    const bars = chart.bars.slice(row * columns, (row + 1) * columns)
    const base = plotTop + row * rowHeight + plotHeight
    ctx.strokeStyle = axis
    line(plotStart, width - margin, base)
    if (chart.kind === 'histogram') {
      ctx.textAlign = 'end'
      ctx.font = `400 16px ${font}`
      ctx.fillStyle = muted
      ctx.strokeStyle = '#dedfd5'
      for (const tick of chart.ticks) {
        const y = base - barHeight(tick)
        if (tick) line(plotStart, width - margin, y)
        ctx.fillText(String(tick), x(plotStart - 12), y)
      }
    } else if (chart.bars.length > 1) {
      ctx.setLineDash([6, 5])
      line(plotStart, width - margin, base - barHeight(chart.average))
      ctx.setLineDash([])
    }

    const center = (index: number) => x(plotStart + (index + 0.5) * slot)
    bars.forEach(({ segments }, index) => {
      let bottom = base
      for (const { count, color } of segments) {
        const bar = barHeight(count)
        bottom -= bar
        ctx.fillStyle = color
        ctx.fillRect(center(index) - barWidth / 2, bottom, barWidth, bar)
      }
    })
    if (chart.kind === 'trend' && bars.length > 1) {
      ctx.beginPath()
      ctx.moveTo(center(0), base - barHeight(bars[0].count))
      bars.slice(1).forEach(({ count }, index) => {
        ctx.lineTo(center(index + 1), base - barHeight(count))
      })
      ctx.strokeStyle = trend
      ctx.lineWidth = 2
      ctx.stroke()
      ctx.lineWidth = 1
    }

    ctx.direction = 'ltr'
    ctx.textAlign = 'center'
    bars.forEach(({ label, count }, index) => {
      ctx.fillStyle = ink
      ctx.font = `600 18px ${font}`
      ctx.fillText(String(count), center(index), base - barHeight(count) - 16, slot - 6)
      ctx.fillStyle = muted
      ctx.font = `400 16px ${font}`
      ctx.fillText(label, center(index), base + 22, slot - 6)
    })
    ctx.direction = ar ? 'rtl' : 'ltr'
  }

  ctx.font = `400 18px ${font}`
  if (chart.kind === 'histogram') {
    ctx.fillText(chart.axisLabel, x(plotStart + plotWidth / 2), footer)
  } else {
    ctx.textAlign = 'start'
    ctx.fillText(chart.earlier, x(margin), footer)
    ctx.textAlign = 'end'
    ctx.fillText(chart.later, x(width - margin), footer)
    const start = margin + ctx.measureText(chart.earlier).width + 12
    const end = width - margin - ctx.measureText(chart.later).width - 12
    ctx.strokeStyle = axis
    line(start, end, footer)
    ctx.beginPath()
    ctx.moveTo(x(end - 6), footer - 5)
    ctx.lineTo(x(end), footer)
    ctx.lineTo(x(end - 6), footer + 5)
    ctx.stroke()

    ctx.textAlign = 'start'
    let leading = margin
    for (const { label, color } of chart.legend) {
      ctx.fillStyle = color
      ctx.fillRect(x(leading + (ar ? 12 : 0)), footer + 30, 12, 12)
      ctx.fillStyle = muted
      ctx.fillText(label, x(leading + 20), footer + 36)
      leading += ctx.measureText(label).width + 44
    }
  }
  return canvas
}
