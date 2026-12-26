import { copyFileSync, readFileSync, writeFileSync, rmSync } from 'node:fs'

// Run only in the disposable Docker build tree. Never interpolate arbitrary
// environment values into source, HTML or script contexts.
const site = process.env.ASHBAL_SITE
if (!site) process.exit(0)
if (site !== 'sayyid-alkawnain') throw new Error('Unknown ASHBAL_SITE')

const webFiles = [
  'index.html',
  'src/brand/names.ts',
  'src/App.tsx',
  'shared/invitations.ts',
  'public/manifest.webmanifest',
  'public/station.webmanifest',
  'rust-sync/src/mcp_http.rs',
  'rust-sync/src/mcp_consent.html',
]
const telegram = process.argv[2] === 'telegram'
const telegramFiles = ['rust-telegram/src/auth.rs', 'rust-telegram/src/link.html']
for (const file of telegram ? telegramFiles : webFiles) {
  const original = readFileSync(file, 'utf8')
  const branded = original
    .replaceAll('جامع البوطي', 'مسجد سيد الكونين')
    .replaceAll('Al-Bouti Mosque Youth Course', 'Sayyid Al Kawnain Youth Course')
    .replaceAll('https://youth.masjid-albouti.net', 'https://sayyid-alkawnain.up.railway.app')
    .replace(/<link rel="icon" href="\.\/favicon\.svg"[^>]*>/, '')
  if (original === branded || /البوطي|Al-Bouti|masjid-albouti/.test(branded))
    throw new Error(`Review site branding in ${file}`)
  writeFileSync(file, branded)
}

if (telegram) process.exit(0)

for (const [size, files] of Object.entries({
  16: ['favicon-16x16'],
  32: ['favicon-32x32'],
  64: ['pwa-64x64'],
  180: ['apple-touch-icon-180x180'],
  192: ['pwa-192', 'pwa-192x192'],
  512: [
    'pwa-512',
    'pwa-512x512',
    'pwa-maskable-512',
    'maskable-icon-512x512',
    'brand/ashbal/mark-light',
    'brand/ashbal/mark-dark',
  ],
})) {
  for (const file of files) copyFileSync(`sites/${site}/${size}.png`, `public/${file}.png`)
}
rmSync('public/favicon.svg')
rmSync('public/favicon.ico')
