import type { jsPDF } from 'jspdf'
import { qrCardColors, type QrCardPrintSettings } from './qrCardPrint'

type CardBounds = { x: number; y: number; width: number; height: number }

export function setQrCardPageBoxes(
  pdf: jsPDF,
  { x, y, width, height }: CardBounds,
  pageHeight: number,
  bleed: number,
) {
  const toPoints = (millimeters: number) => (millimeters * 72) / 25.4
  const box = (outset: number) => ({
    bottomLeftX: toPoints(x - outset),
    bottomLeftY: toPoints(pageHeight - y - height - outset),
    topRightX: toPoints(x + width + outset),
    topRightY: toPoints(pageHeight - y + outset),
  })
  // jsPDF serializes these page context boxes in PDF points.
  const page = pdf.getCurrentPageInfo().pageContext
  page.trimBox = box(0)
  page.bleedBox = box(bleed)
}

export function drawQrCardBackground(
  pdf: jsPDF,
  { x, y, width, height }: CardBounds,
  print: QrCardPrintSettings,
) {
  const { bleed, trimMarks } = print
  const { background } = qrCardColors(print)
  if (background.toLowerCase() !== '#ffffff') {
    pdf.setFillColor(background)
    pdf.rect(x - bleed, y - bleed, width + 2 * bleed, height + 2 * bleed, 'F')
  }
  if (!trimMarks) return
  pdf.setDrawColor(0)
  pdf.setLineWidth(0.1)
  const markStart = bleed + 0.5
  const markEnd = bleed + 1.8
  for (const dx of [0, width]) {
    for (const dy of [0, height]) {
      const sx = dx === 0 ? -1 : 1
      const sy = dy === 0 ? -1 : 1
      pdf.line(x + dx + sx * markStart, y + dy, x + dx + sx * markEnd, y + dy)
      pdf.line(x + dx, y + dy + sy * markStart, x + dx, y + dy + sy * markEnd)
    }
  }
}
