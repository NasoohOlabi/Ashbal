import { readFileSync } from 'node:fs'
import { loadSite, siteAssets } from './site.ts'

const selected = loadSite()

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
  plugins: [
    {
      name: 'site-profile',
      setup(build) {
        build.onResolve({ filter: /^#site-profile$/ }, () => ({
          path: selected.path,
        }))
      },
    },
  ],
  define: {
    qrPdfLogo: JSON.stringify(
      'data:image/png;base64,' +
        siteAssets(selected).get('brand/ashbal/mark-light.png').toString('base64'),
    ),
    qrPdfArabicFont: asset('plex-arabic-600.woff2', 'font/woff2'),
  },
})
if (!result.success) throw new AggregateError(result.logs, 'Could not build QR card PDF renderer')
