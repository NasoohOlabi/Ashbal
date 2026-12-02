import QRCode from 'qrcode'

import { brandAsset } from './brand/assets'
import { courseNameAr } from './brand/names'
import { drawQrCardBackground, drawQrCardCutMarks, setQrCardPageBoxes } from './qrCardPage'
import { qrCardColors, qrCardLayout, type QrCardPrintSettings } from './qrCardPrint'

export const qrCardTitle = courseNameAr

export type QrCard = { studentId: string; name: string; qr: string }

export async function createQrCardPdf({
  cards,
  print,
  ar,
  signal,
}: {
  cards: QrCard[]
  print: QrCardPrintSettings
  ar: boolean
  signal?: AbortSignal
}): Promise<Blob> {
  if (!cards.length) throw new Error('A PDF must contain at least one card')
  const { jsPDF } = await import('jspdf')
  const { width, height, pageWidth, pageHeight, columns, rows, left, top, gap } = qrCardLayout(
    print,
    cards.length,
  )
  const { background, ink } = qrCardColors(print)
  const orientation = pageWidth > pageHeight ? 'landscape' : 'portrait'
  const pdf = new jsPDF({
    unit: 'mm',
    format: [pageWidth, pageHeight],
    orientation,
    compress: true,
  })
  pdf.viewerPreferences({ PrintScaling: 'None' })
  const sorted = [...cards].sort(
    (a, b) =>
      a.name.localeCompare(b.name, ar ? 'ar' : 'en') || a.studentId.localeCompare(b.studentId),
  )
  const logo = new Image()
  logo.src = brandAsset(ink === '#ffffff' ? 'mark-dark.png' : 'mark-light.png')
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
  const qrSize = Math.min(width / 2, height * 0.8)
  const inset = Math.max(2, width * 0.04)
  const textWidth = width - 2 * inset - qrSize - 2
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
  for (const [index, card] of sorted.entries()) {
    // Let navigation and cancellation run during large exports.
    if (index % 12 === 0) {
      await new Promise<void>((resolve) => setTimeout(resolve, 0))
      signal?.throwIfAborted()
    }
    if (index && index % perPage === 0) pdf.addPage([pageWidth, pageHeight], orientation)
    const position = index % perPage
    if (position === 0 && print.trimMarks) {
      const count = Math.min(perPage, sorted.length - index)
      drawQrCardCutMarks(
        pdf,
        { x: left, y: top, width, height },
        {
          columns: Math.min(columns, count),
          rows: Math.ceil(count / columns),
          gap,
          bleed: print.bleed,
        },
      )
    }
    const x = left + (position % columns) * (width + gap)
    const y = top + Math.floor(position / columns) * (height + gap)
    const bounds = { x, y, width, height }
    if (print.paper === 'card') setQrCardPageBoxes(pdf, bounds, pageHeight, print.bleed)
    drawQrCardBackground(pdf, bounds, print)
    ctx.clearRect(0, 0, canvas.width, canvas.height)
    ctx.save()
    ctx.translate((canvas.width - logoWidth) / 2, (180 - logoHeight * heightCorrection) / 2)
    ctx.scale(1, heightCorrection)
    ctx.drawImage(logo, 0, 0, logoWidth, logoHeight)
    ctx.restore()
    ctx.save()
    if (print.style === 'mono') {
      ctx.globalCompositeOperation = 'source-in'
      ctx.fillStyle = ink
      ctx.fillRect(0, 0, canvas.width, canvas.height)
    }
    ctx.globalCompositeOperation = 'destination-over'
    ctx.fillStyle = background
    ctx.fillRect(0, 0, canvas.width, canvas.height)
    ctx.restore()
    ctx.direction = 'rtl'
    ctx.textAlign = 'center'
    ctx.fillStyle = ink
    ctx.font = '600 68px "Ashbal Plex Arabic", sans-serif'
    drawText(qrCardTitle, 260)
    ctx.direction = ar ? 'rtl' : 'ltr'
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
    // Pre-encoded images keep the large PDF from retaining decoded PNG pixel buffers.
    pdf.addImage(
      canvas.toDataURL('image/jpeg', 0.96),
      'JPEG',
      ar ? x + width - inset - textWidth : x + inset,
      y + height * 0.09,
      textWidth,
      textHeight,
      `card-label-${index}`,
    )
    const matrix = QRCode.create(card.qr, { errorCorrectionLevel: 'M' }).modules
    const qx = ar ? x + inset : x + width - qrSize - inset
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
  }
  return pdf.output('blob')
}
