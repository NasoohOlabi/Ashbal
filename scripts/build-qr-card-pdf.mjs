import { readFileSync } from 'node:fs'

const asset = (filename, mime) => {
  const path = new URL(`../public/brand/ashbal/${filename}`, import.meta.url)
  return JSON.stringify(`data:${mime};base64,${readFileSync(path).toString('base64')}`)
}

const result = await Bun.build({
  entrypoints: ['src/qrCardPdfEntry.ts'],
  outdir: process.argv[2],
  naming: 'qr-card-pdf.js',
  target: 'browser',
  minify: true,
  define: {
    qrPdfLogo: asset('mark-light.png', 'image/png'),
    qrPdfArabicFont: asset('plex-arabic-600.woff2', 'font/woff2'),
  },
})
if (!result.success) throw new AggregateError(result.logs, 'Could not build QR card PDF renderer')
