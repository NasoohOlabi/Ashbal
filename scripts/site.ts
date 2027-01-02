import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { z } from 'zod'

const label = z
  .string()
  .min(1)
  .max(64)
  .regex(/^[\p{L}\p{M}\p{N} .'’()-]+$/u)
  .refine((value) => value === value.trim())
export const profileSchema = z.strictObject({
  nameAr: label,
  nameEn: label,
  shortNameAr: label,
  origin: z.url({ protocol: /^https$/ }).refine((value) => URL.parse(value)?.origin === value),
  palette: z.enum(['olive', 'tile-blue']),
  markShape: z.enum(['natural', 'circle']),
})

const colors = {
  olive: { bar: '#393d28', dark: '#211f1a', splash: '#211e15' },
  'tile-blue': { bar: '#163f60', dark: '#102234', splash: '#102234' },
}

export function loadSite(slug = process.env.ASHBAL_SITE ?? 'al-bouti') {
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug)) throw new Error('Invalid ASHBAL_SITE')
  const directory = join('sites', slug)
  const profile = profileSchema.parse(
    JSON.parse(readFileSync(join(directory, 'site.json'), 'utf8')),
  )
  const palette = colors[profile.palette]
  return { directory, profile, palette, path: resolve(directory, 'site.json') }
}

export function iconFilename(files: Map<string, Buffer>, name: string) {
  const bytes = files.get(name + '.png')
  if (!bytes) throw new Error('Missing icon ' + name)
  const hash = createHash('sha256').update(bytes).digest('hex').slice(0, 16)
  return name + '-' + hash + '.png'
}

export function siteAssets({ directory, profile, palette }: ReturnType<typeof loadSite>) {
  const files = new Map<string, Buffer>()
  function png(name: string, size?: number) {
    const bytes = readFileSync(join(directory, name + '.png'))
    if (
      bytes.toString('hex', 0, 8) !== '89504e470d0a1a0a' ||
      (size && (bytes.readUInt32BE(16) !== size || bytes.readUInt32BE(20) !== size))
    ) {
      throw new Error(`Invalid ${directory}/${name}.png`)
    }
    return bytes
  }
  for (const [size, paths] of [
    [16, ['favicon-16x16']],
    [32, ['favicon-32x32']],
    [64, ['pwa-64x64']],
    [180, ['apple-touch-icon-180x180']],
    [192, ['pwa-192', 'pwa-192x192']],
    [512, ['pwa-512', 'pwa-512x512']],
  ] as const) {
    const bytes = png(String(size), size)
    for (const path of paths) files.set(path + '.png', bytes)
  }
  for (const theme of ['light', 'dark']) {
    const mark = 'mark-' + theme
    files.set(
      `brand/ashbal/${mark}.png`,
      profile.markShape === 'circle' ? png('512', 512) : png(mark),
    )
  }
  for (const name of ['favicon.svg', 'favicon.ico']) {
    files.set(name, readFileSync(join(directory, name)))
  }
  function publishIcon(name: string) {
    const filename = iconFilename(files, name)
    files.set(filename, files.get(name + '.png')!)
    return './' + filename
  }
  publishIcon('apple-touch-icon-180x180')
  const icons = [192, 512].map((size) => ({
    src: publishIcon('pwa-' + size),
    sizes: `${size}x${size}`,
    type: 'image/png',
    purpose: 'any',
  }))

  const mask = png('maskable', 512)
  files.set('pwa-maskable-512.png', mask)
  files.set('maskable-icon-512x512.png', mask)
  icons.push({
    src: publishIcon('pwa-maskable-512'),
    sizes: '512x512',
    type: 'image/png',
    purpose: 'maskable',
  })
  for (const station of [false, true]) {
    const file = station ? 'station.webmanifest' : 'manifest.webmanifest'
    const id = station ? '/attendance-station' : './'
    files.set(
      file,
      Buffer.from(
        JSON.stringify({
          name: station ? 'محطة الحضور' : profile.nameAr,
          short_name: station ? 'محطة الحضور' : profile.shortNameAr,
          lang: 'ar',
          dir: 'rtl',
          id,
          scope: id,
          start_url: station ? id : './?page=app',
          display: 'standalone',
          related_applications: [
            { platform: 'webapp', url: './' + file, id: new URL(id, profile.origin).href },
          ],
          theme_color: palette.bar,
          background_color: palette.splash,
          icons,
        }),
      ),
    )
  }
  return files
}
