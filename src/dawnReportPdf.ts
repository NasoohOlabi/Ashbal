import {
  attendanceHistogram,
  attendanceHistogramTicks,
  type AttendanceHistogramBucket,
} from '../shared/attendanceHistogram'
import lantern from './assets/dawn-lantern.png'
import { brandAsset } from './brand/assets'
import { dawnCourseName } from './Courses'
import type { DawnRankRow } from './DawnReport'

const width = 1240
const height = 1754
const margin = 76
const firstRow = 350
const footer = 1630
const chartHeight = 282
const chartTop = 298
// Reserve 32 pixels per day for two-digit labels and spacing.
const bucketsPerChart = Math.floor((width - 2 * margin - 62) / 32)
const chartsPerPage = Math.floor((footer - 28 - chartTop) / chartHeight)
const font = '"Ashbal Plex Arabic", "Ashbal Plex", sans-serif'
const excerpts = ['وَقُلِ اعْمَلُوا', 'وَفِي ذَٰلِكَ فَلْيَتَنَافَسِ الْمُتَنَافِسُونَ']

type ReportPage = {
  charts: AttendanceHistogramBucket[][]
  rows: { row: DawnRankRow; lines: string[]; rowHeight: number }[]
}

async function image(source: string) {
  const asset = new Image()
  asset.src = source
  await asset.decode()
  return asset
}

function wrapName(canvas: CanvasRenderingContext2D, name: string, available: number) {
  const lines: string[] = []
  let line = ''
  for (const word of name.trim().split(/\s+/)) {
    const joined = line ? `${line} ${word}` : word
    if (line && canvas.measureText(joined).width > available) {
      lines.push(line)
      line = word
    } else {
      line = joined
    }
  }
  lines.push(line)
  return lines
}

function drawHistogram({
  canvas,
  buckets,
  ticks,
  top,
  ar,
  format,
}: {
  canvas: CanvasRenderingContext2D
  buckets: AttendanceHistogramBucket[]
  ticks: number[]
  top: number
  ar: boolean
  format: (value: number) => string
}) {
  const plotStart = margin + 62
  const plotEnd = width - margin
  const plotWidth = plotEnd - plotStart
  const baseline = top + 208
  const scale = 136 / ticks[ticks.length - 1]
  const x = (leading: number) => (ar ? width - leading : leading)

  canvas.save()
  canvas.textAlign = 'start'
  canvas.fillStyle = '#303b47'
  canvas.font = `600 30px ${font}`
  canvas.fillText(ar ? 'الحضور حسب عدد الأيام' : 'Attendance by days present', x(margin), top + 14)
  canvas.font = `400 22px ${font}`
  canvas.textAlign = 'end'
  canvas.fillText(ar ? 'الطلاب' : 'Students', x(plotEnd), top + 14)

  for (const tick of ticks) {
    const y = baseline - tick * scale
    canvas.fillStyle = tick === 0 ? '#758080' : '#c8c8bb'
    canvas.fillRect(ar ? margin : plotStart, y, plotWidth, 1)
    canvas.fillStyle = '#4b5553'
    canvas.fillText(format(tick), x(plotStart - 12), y)
  }

  canvas.textAlign = 'center'
  const slot = plotWidth / buckets.length
  const barWidth = Math.min(46, slot * 0.58)
  buckets.forEach(({ days, students }, index) => {
    const center = x(plotStart + (index + 0.5) * slot)
    const barHeight = students * scale
    canvas.fillStyle = '#166534'
    canvas.fillRect(center - barWidth / 2, baseline - barHeight, barWidth, barHeight)
    canvas.fillStyle = '#303b47'
    canvas.font = `600 22px ${font}`
    canvas.fillText(format(students), center, baseline - barHeight - 15, slot - 2)
    canvas.font = `400 22px ${font}`
    canvas.fillText(format(days), center, baseline + 21, slot - 2)
  })
  canvas.fillText(ar ? 'أيام الحضور' : 'Days present', x(plotStart + plotWidth / 2), baseline + 49)
  canvas.restore()
}

export async function downloadDawnReport({
  rows,
  ranking,
  ar,
}: {
  rows: DawnRankRow[]
  ranking: DawnRankRow[]
  ar: boolean
}) {
  const exportedAt = new Date()
  const timeZone = 'Asia/Damascus'
  const timestamp = new Intl.DateTimeFormat(ar ? 'ar-SY-u-nu-arab' : 'en-GB', {
    timeZone,
    dateStyle: 'long',
    timeStyle: 'medium',
  }).format(exportedAt)
  const exportedLabel = ar
    ? `وقت التصدير (دمشق): ${timestamp}`
    : `Exported (Damascus time): ${timestamp}`
  const filenameTimestamp = new Intl.DateTimeFormat('sv-SE', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    fractionalSecondDigits: 3,
  })
    .format(exportedAt)
    .replaceAll(':', '-')
    .replace(',', '.')
  const filename = `${ar ? 'ترتيب حضور رجال الفجر' : 'Dawn attendance ranking'} - ${filenameTimestamp}.pdf`
  const [{ jsPDF }, lamp, logo] = await Promise.all([
    import('jspdf'),
    image(lantern),
    image(brandAsset('mark-dark.png')),
    document.fonts.load(`700 62px ${font}`, dawnCourseName),
    document.fonts.load(`400 30px ${font}`, rows.map(({ name }) => name).join(' ')),
    document.fonts.load(`400 24px ${font}`, exportedLabel),
    document.fonts.load(`600 32px ${font}`, excerpts.join(' ')),
    document.fonts.load(
      `600 30px ${font}`,
      ar ? 'الحضور حسب عدد الأيام' : 'Attendance by days present',
    ),
  ])
  const pdf = new jsPDF({ format: 'a4', unit: 'mm', compress: true })
  pdf.setProperties({ title: `${dawnCourseName} - ${ar ? 'ترتيب الحضور' : 'Attendance ranking'}` })
  const sheet = document.createElement('canvas')
  sheet.width = width
  sheet.height = height
  const c = sheet.getContext('2d', { alpha: false })
  if (!c) throw new Error('Canvas unavailable')

  const number = new Intl.NumberFormat(ar ? 'ar-SY-u-nu-arab' : 'en', { useGrouping: false })
  const x = (leading: number) => (ar ? width - leading : leading)
  const text = (value: string, leading: number, y: number, maxWidth = width) =>
    c.fillText(value, x(leading), y, maxWidth)
  const nameStart = margin + 126
  const nameWidth = width - nameStart - margin - 180
  c.font = `400 30px ${font}`
  const buckets = attendanceHistogram(ranking.map(({ presentDays }) => presentDays))
  const ticks = attendanceHistogramTicks(buckets)
  let page: ReportPage = { charts: [], rows: [] }
  const pages: ReportPage[] = [page]
  for (let index = 0; index < buckets.length; index += bucketsPerChart) {
    if (page.charts.length === chartsPerPage) {
      page = { charts: [], rows: [] }
      pages.push(page)
    }
    page.charts.push(buckets.slice(index, index + bucketsPerChart))
  }
  let used = 0
  for (const row of rows) {
    const lines = wrapName(c, row.name, nameWidth)
    const rowHeight = Math.max(54, 36 * lines.length + 14)
    if (
      (page.rows.length || page.charts.length) &&
      firstRow + page.charts.length * chartHeight + used + rowHeight > footer - 28
    ) {
      page = { charts: [], rows: [] }
      pages.push(page)
      used = 0
    }
    page.rows.push({ row, lines, rowHeight })
    used += rowHeight
  }

  pages.forEach((page, pageIndex) => {
    if (pageIndex > 0) pdf.addPage()
    c.direction = ar ? 'rtl' : 'ltr'
    c.textBaseline = 'middle'
    c.fillStyle = '#fcf8ef'
    c.fillRect(0, 0, width, height)

    c.fillStyle = '#132039'
    c.fillRect(0, 0, width, 252)
    const lampX = x(width - margin - 65)
    const glow = c.createRadialGradient(lampX, 165, 8, lampX, 165, 240)
    glow.addColorStop(0, '#76504b')
    glow.addColorStop(1, '#13203900')
    c.fillStyle = glow
    c.fillRect(0, 0, width, 252)
    c.strokeStyle = '#d4a45d55'
    c.strokeRect(23, 19, width - 46, 211)
    const lampHeight = 220
    const lampWidth = (lamp.naturalWidth / lamp.naturalHeight) * lampHeight
    c.drawImage(lamp, lampX - lampWidth / 2, -19, lampWidth, lampHeight)
    c.fillStyle = '#d4a45d'
    c.fillRect(0, 252, width, 4)
    const logoSize = 84
    c.drawImage(logo, ar ? x(margin + logoSize) : x(margin), 76, logoSize, logoSize)
    c.textAlign = 'start'
    c.fillStyle = '#f2c582'
    c.font = `600 25px ${font}`
    text(ar ? 'ترتيب الحضور' : 'Attendance ranking', margin + 106, 67)
    c.fillStyle = '#fff6e7'
    c.font = `700 62px ${font}`
    text(dawnCourseName, margin + 106, 124)
    c.fillStyle = '#efe1cc'
    c.font = `400 26px ${font}`
    c.direction = 'rtl'
    c.textAlign = ar ? 'right' : 'left'
    text(excerpts[pageIndex % excerpts.length], margin + 106, 191, width - 2 * margin - 245)

    c.direction = ar ? 'rtl' : 'ltr'
    page.charts.forEach((buckets, index) =>
      drawHistogram({
        canvas: c,
        buckets,
        ticks,
        top: chartTop + index * chartHeight,
        ar,
        format: number.format,
      }),
    )
    const tableOffset = page.charts.length * chartHeight
    c.textAlign = 'start'
    if (page.rows.length) {
      c.fillStyle = '#e9dfcd'
      c.fillRect(margin, chartTop + tableOffset, width - 2 * margin, 52)
      c.fillStyle = '#303b47'
      c.font = `600 27px ${font}`
      text(ar ? 'الطالب' : 'Student', nameStart, 326 + tableOffset)
      c.textAlign = 'center'
      text(ar ? 'الترتيب' : 'Rank', margin + 52, 326 + tableOffset)
      text(ar ? 'أيام الحضور' : 'Days present', width - margin - 82, 326 + tableOffset)
    }

    let y = firstRow + tableOffset
    page.rows.forEach(({ row, lines, rowHeight }, index) => {
      const middle = y + rowHeight / 2
      c.fillStyle = row.rank === 1 ? '#f5e7c9' : index % 2 ? '#f5efe3' : '#fcf8ef'
      c.fillRect(margin, y, width - 2 * margin, rowHeight)
      c.fillStyle = '#e7decd'
      c.fillRect(margin, y + rowHeight, width - 2 * margin, 1)
      c.fillStyle = row.rank === 1 ? '#e8bd6e' : '#e9deca'
      c.beginPath()
      c.arc(x(margin + 52), middle, 19, 0, Math.PI * 2)
      c.fill()
      c.fillStyle = '#4b3e2a'
      c.textAlign = 'center'
      c.font = `600 23px ${font}`
      text(number.format(row.rank), margin + 52, middle, 35)
      c.fillStyle = '#2a433c'
      c.font = `700 32px ${font}`
      text(number.format(row.presentDays), width - margin - 82, middle)
      c.fillStyle = '#202a3d'
      c.textAlign = 'start'
      c.font = `400 30px ${font}`
      lines.forEach((line, lineIndex) =>
        text(line, nameStart, middle + (lineIndex - (lines.length - 1) / 2) * 36, nameWidth),
      )
      y += rowHeight
    })

    c.fillStyle = '#d4bd97'
    c.fillRect(margin, footer, width - 2 * margin, 1)
    c.textAlign = 'center'
    c.direction = 'ltr'
    c.fillStyle = '#65574a'
    c.font = `400 19px ${font}`
    c.fillText(
      `${number.format(pageIndex + 1)} / ${number.format(pages.length)}`,
      width / 2,
      footer + 49,
    )
    if (pageIndex === pages.length - 1) {
      c.direction = ar ? 'rtl' : 'ltr'
      c.font = `400 24px ${font}`
      c.fillText(exportedLabel, width / 2, footer + 88, width - 2 * margin)
    }
    pdf.addImage(sheet.toDataURL('image/jpeg', 0.94), 'JPEG', 0, 0, 210, 297)
  })

  pdf.save(filename)
}
