import { z } from 'zod'
import { createQrCardPdf } from './qrCardPdf'
import { defaultQrCardPrintSettings } from './qrCardPrint'

declare const qrPdfLogo: string
declare const qrPdfArabicFont: string

const requestSchema = z.object({
  ar: z.boolean(),
  cards: z.array(
    z.object({
      studentId: z.uuid(),
      name: z.string(),
      qr: z.string().regex(/^ABQ1\.[A-Za-z0-9_-]{22}$/),
    }),
  ),
})

async function render() {
  const { ar, cards } = requestSchema.parse(
    JSON.parse(document.getElementById('payload')?.textContent ?? ''),
  )
  document.fonts.add(
    new FontFace('Ashbal Plex Arabic', `url(${qrPdfArabicFont})`, {
      weight: '600',
      unicodeRange: 'U+0600-06FF, U+0750-077F, U+0870-08FF, U+FB50-FDFF, U+FE70-FEFF',
    }),
  )
  const blob = await createQrCardPdf({
    cards,
    print: { ...defaultQrCardPrintSettings, size: 'wallet', bleed: 2 },
    ar,
    logoSource: qrPdfLogo,
  })
  await fetch(location.href, { method: 'POST', body: blob })
}

void render()
