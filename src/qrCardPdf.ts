import QRCode from 'qrcode'

import { brandAsset } from './brand/assets'
import { courseNameAr } from './brand/names'

export const qrCardTitle = courseNameAr

export type QrCard = { studentId: string; name: string; qr: string }
export type QrCardSize = 'economy' | 'wallet' | 'compact' | 'large'
export type QrCardPaper = 'a4' | 'letter' | 'card'

const sizes: Record<QrCardSize, [number, number]> = {
  economy: [60, 40],
  wallet: [85.6, 54],
  compact: [76, 48],
  large: [100, 65],
}

export function qrCardLayout(size: QrCardSize, paper: QrCardPaper, count: number) {
  const [width, height] = sizes[size]
  const [pageWidth, pageHeight] =
    paper === 'card' ? [width, height] : paper === 'a4' ? [210, 297] : [215.9, 279.4]
  const columns = paper === 'card' ? 1 : Math.floor((pageWidth - 20 + 4) / (width + 4))
  const rows = paper === 'card' ? 1 : Math.floor((pageHeight - 20 + 4) / (height + 4))
  return {
    width,
    height,
    pageWidth,
    pageHeight,
    columns,
    rows,
    pages: Math.ceil(count / (columns * rows)),
  }
}

/** Generates one private PDF batch. Callers must revalidate access and activity for each batch. */
export async function createQrCardPdf({
  cards,
  size,
  paper,
  ar,
}: {
  cards: QrCard[]
  size: QrCardSize
  paper: QrCardPaper
  ar: boolean
}): Promise<Blob> {
  if (!cards.length || cards.length > 250) throw new Error('A PDF must contain 1–250 cards')
  const { jsPDF } = await import('jspdf')
  const layout = qrCardLayout(size, paper, cards.length)
  const { width, height, pageWidth, pageHeight, columns, rows } = layout
  const pdf = new jsPDF({
    unit: 'mm',
    format: [pageWidth, pageHeight],
    orientation: pageWidth > pageHeight ? 'landscape' : 'portrait',
    compress: true,
  })
  const sorted = [...cards].sort(
    (a, b) =>
      a.name.localeCompare(b.name, ar ? 'ar' : 'en') || a.studentId.localeCompare(b.studentId),
  )
  const logo = new Image()
  logo.src = brandAsset('mark-light.png')
  await Promise.all([
    logo.decode(),
    document.fonts.load(
      '600 36px "Ashbal Plex Arabic"',
      `${qrCardTitle} ${sorted.map((card) => card.name).join(' ')}`,
    ),
  ])
  const canvas = document.createElement('canvas')
  canvas.width = 900
  canvas.height = 500
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('Canvas unavailable')
  const logoScale = 330 / Math.max(logo.naturalWidth, logo.naturalHeight)
  const logoWidth = logo.naturalWidth * logoScale
  const logoHeight = logo.naturalHeight * logoScale
  const textWidth = width * 0.51
  const textHeight = height * 0.82
  const heightCorrection = (canvas.height * textWidth) / (canvas.width * textHeight)
  const drawText = (text: string, baseline: number) => {
    ctx.save()
    ctx.translate(canvas.width / 2, baseline)
    ctx.scale(1, heightCorrection)
    ctx.fillText(text, 0, 0, 820)
    ctx.restore()
  }
  const perPage = columns * rows
  const left = (pageWidth - (columns * width + (columns - 1) * 4)) / 2
  const top = (pageHeight - (rows * height + (rows - 1) * 4)) / 2
  sorted.forEach((card, index) => {
    if (index && index % perPage === 0)
      pdf.addPage([pageWidth, pageHeight], pageWidth > pageHeight ? 'landscape' : 'portrait')
    const position = index % perPage
    const x = left + (position % columns) * (width + 4)
    const y = top + Math.floor(position / columns) * (height + 4)
    if (size !== 'economy') {
      pdf.setFillColor(251, 247, 231)
      pdf.rect(x, y, width, height, 'F')
    }
    pdf.setDrawColor(150, 140, 105)
    pdf.rect(x, y, width, height)
    if (paper !== 'card') {
      pdf.setDrawColor(0)
      pdf.setLineWidth(0.1)
      for (const dx of [0, width])
        for (const dy of [0, height]) {
          const sx = dx === 0 ? -1 : 1
          const sy = dy === 0 ? -1 : 1
          pdf.line(x + dx + sx * 0.5, y + dy, x + dx + sx * 1.8, y + dy)
          pdf.line(x + dx, y + dy + sy * 0.5, x + dx, y + dy + sy * 1.8)
        }
    }
    ctx.clearRect(0, 0, canvas.width, canvas.height)
    ctx.save()
    ctx.translate((canvas.width - logoWidth) / 2, (180 - logoHeight * heightCorrection) / 2)
    ctx.scale(1, heightCorrection)
    ctx.drawImage(logo, 0, 0, logoWidth, logoHeight)
    ctx.restore()
    ctx.direction = 'rtl'
    ctx.textAlign = 'center'
    ctx.fillStyle = '#414a2e'
    ctx.font = '600 68px "Ashbal Plex Arabic", sans-serif'
    drawText(qrCardTitle, 260)
    ctx.direction = ar ? 'rtl' : 'ltr'
    ctx.fillStyle = '#24281b'
    ctx.font = '600 76px "Ashbal Plex Arabic", sans-serif'
    const words = card.name.trim().split(/\s+/)
    const lines: string[] = []
    for (const word of words) {
      const line = lines[lines.length - 1]
      if (line && ctx.measureText(`${line} ${word}`).width <= 820)
        lines[lines.length - 1] = `${line} ${word}`
      else lines.push(word)
    }
    const lineHeight = Math.min(88, 150 / lines.length)
    ctx.font = `600 ${Math.min(76, lineHeight * 0.9)}px "Ashbal Plex Arabic", sans-serif`
    lines.forEach((line, lineIndex) => drawText(line, 350 + lineIndex * lineHeight))
    pdf.addImage(
      canvas.toDataURL('image/png'),
      'PNG',
      x + width * (ar ? 0.44 : 0.05),
      y + height * 0.09,
      textWidth,
      textHeight,
    )
    const matrix = QRCode.create(card.qr, { errorCorrectionLevel: 'M' }).modules
    const qrSize = size === 'wallet' ? 27 : size === 'large' ? 32 : 24
    const qx = ar ? x + width * 0.05 : x + width - qrSize - width * 0.05
    const qy = y + (height - qrSize) / 2
    const moduleSize = qrSize / (matrix.size + 8)
    pdf.setFillColor(255, 255, 255)
    pdf.rect(qx, qy, qrSize, qrSize, 'F')
    pdf.setFillColor(0, 0, 0)
    for (let row = 0; row < matrix.size; row++)
      for (let col = 0; col < matrix.size; col++) {
        if (matrix.get(row, col))
          pdf.rect(
            qx + (col + 4) * moduleSize,
            qy + (row + 4) * moduleSize,
            moduleSize,
            moduleSize,
            'F',
          )
      }
  })
  return pdf.output('blob')
}
