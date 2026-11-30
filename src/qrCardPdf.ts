import QRCode from 'qrcode'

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
  await document.fonts.load(
    '600 36px "Ashbal Plex Arabic"',
    sorted.map((card) => card.name).join(' '),
  )
  const canvas = document.createElement('canvas')
  canvas.width = 900
  canvas.height = 500
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('Canvas unavailable')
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
    ctx.direction = ar ? 'rtl' : 'ltr'
    ctx.textAlign = ar ? 'right' : 'left'
    ctx.fillStyle = '#414a2e'
    ctx.font = '600 48px "Ashbal Plex Arabic", sans-serif'
    const textX = ar ? 860 : 40
    ctx.fillText(ar ? 'أشبال' : 'Ashbal', textX, 100, 820)
    ctx.fillStyle = '#24281b'
    ctx.font = '600 52px "Ashbal Plex Arabic", sans-serif'
    const words = card.name.trim().split(/\s+/)
    const lines: string[] = []
    for (const word of words) {
      const line = lines[lines.length - 1]
      if (line && ctx.measureText(`${line} ${word}`).width <= 820)
        lines[lines.length - 1] = `${line} ${word}`
      else lines.push(word)
    }
    const lineHeight = Math.min(62, 300 / Math.max(lines.length, 1))
    ctx.font = `600 ${Math.min(52, lineHeight * 0.8)}px "Ashbal Plex Arabic", sans-serif`
    lines.forEach((line, lineIndex) => ctx.fillText(line, textX, 180 + lineIndex * lineHeight, 820))
    pdf.addImage(
      canvas.toDataURL('image/png'),
      'PNG',
      x + width * (ar ? 0.44 : 0.05),
      y + height * 0.19,
      width * 0.51,
      height * 0.62,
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
