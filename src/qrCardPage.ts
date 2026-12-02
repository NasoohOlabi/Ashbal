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
  const { bleed } = print
  const { background } = qrCardColors(print)
  if (background.toLowerCase() !== '#ffffff') {
    pdf.setFillColor(background)
    pdf.rect(x - bleed, y - bleed, width + 2 * bleed, height + 2 * bleed, 'F')
  }
}

export function drawQrCardCutMarks(
  pdf: jsPDF,
  { x, y, width, height }: CardBounds,
  {
    columns,
    count,
    gap,
    bleed,
    ink,
  }: { columns: number; count: number; gap: number; bleed: number; ink: string },
) {
  const rows = Math.ceil(count / columns)
  const usedColumns = Math.min(columns, count)
  const lastRowColumns = count - (rows - 1) * columns
  pdf.setDrawColor(0)
  pdf.setLineWidth(0.1)
  const markStart = bleed + 0.5
  const markEnd = bleed + 1.8
  const right = x + usedColumns * width + (usedColumns - 1) * gap
  const bottom = y + rows * height + (rows - 1) * gap
  const cutEdges = (start: number, size: number, count: number) => {
    const edges = [start]
    for (let index = 0; index < count; index++) {
      const end = start + index * (size + gap) + size
      edges.push(end)
      if (gap && index + 1 < count) edges.push(end + gap)
    }
    return edges
  }
  for (const cutX of cutEdges(x, width, usedColumns)) {
    pdf.line(cutX, y - markStart, cutX, y - markEnd)
    pdf.line(cutX, bottom + markStart, cutX, bottom + markEnd)
  }
  for (const cutY of cutEdges(y, height, rows)) {
    pdf.line(x - markStart, cutY, x - markEnd, cutY)
    pdf.line(right + markStart, cutY, right + markEnd, cutY)
  }
  pdf.setDrawColor(ink)
  for (let column = 1; column < usedColumns; column++) {
    const cut = x + column * (width + gap)
    const end = column < lastRowColumns ? bottom : bottom - height - gap
    pdf.line(cut, y, cut, end)
    if (gap) pdf.line(cut - gap, y, cut - gap, end)
  }
  for (let row = 1; row < rows; row++) {
    const cut = y + row * (height + gap)
    const end = row === rows - 1 ? x + lastRowColumns * (width + gap) - gap : right
    pdf.line(x, cut, end, cut)
    if (gap) pdf.line(x, cut - gap, end, cut - gap)
  }
}
