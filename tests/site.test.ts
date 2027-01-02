import { createHash } from 'node:crypto'
import { readdirSync } from 'node:fs'
import { expect, it } from 'vitest-runner'
import { loadSite, profileSchema, siteAssets } from '../scripts/site'
import { parseArgs } from '../scripts/verify-live'

it('rejects unknown sites, unsafe labels, arbitrary themes and operational fields', () => {
  for (const slug of ['', '../al-bouti', 'unknown-site', 'al-bouti/..'])
    expect(() => loadSite(slug)).toThrow()
  const { profile } = loadSite('al-bouti')
  for (const change of [
    { origin: 'example' },
    { origin: 'https://example.test/path' },
    { origin: 'http://example.test' },
    { origin: 'https://user@example.test' },
    { nameEn: '<script>' },
    { shortNameAr: ' ' },
    { palette: 'custom-css' },
    { role: 'administrator' },
  ])
    expect(profileSchema.safeParse({ ...profile, ...change }).success).toBe(false)
})

it('keeps every deployment, launcher, station and icon set independent', () => {
  const origins = new Set<string>()
  const projects = new Set<string>()
  for (const entry of readdirSync('sites', { withFileTypes: true })) {
    if (!entry.isDirectory()) continue
    const selected = loadSite(entry.name)
    const { profile, palette } = selected
    const { project, origin } = parseArgs(['--site', entry.name])
    expect(origin).toBe(profile.origin)
    expect(origins.has(origin)).toBe(false)
    expect(projects.has(project)).toBe(false)
    origins.add(origin)
    projects.add(project)
    const files = siteAssets(selected)
    for (const station of [false, true]) {
      const path = station ? 'station.webmanifest' : 'manifest.webmanifest'
      const manifest = JSON.parse(files.get(path)?.toString() ?? '')
      expect(manifest).toMatchObject({
        name: station ? 'محطة الحضور' : profile.nameAr,
        theme_color: palette.bar,
        background_color: palette.splash,
        related_applications: [{ id: origin + (station ? '/attendance-station' : '/') }],
      })
      expect(manifest.icons).toHaveLength(3)
      for (const icon of manifest.icons) {
        const name =
          icon.purpose === 'maskable' ? 'pwa-maskable-512' : 'pwa-' + icon.sizes.split('x')[0]
        const bytes = files.get(name + '.png')
        if (!bytes) throw new Error('Missing legacy icon ' + name)
        const hash = createHash('sha256').update(bytes).digest('hex').slice(0, 16)
        expect(icon.src).toBe('./' + name + '-' + hash + '.png')
        expect(files.get(icon.src.slice(2))?.equals(bytes)).toBe(true)
      }
    }
    expect(files.has('brand/ashbal/mark-light.png')).toBe(true)
    expect(files.has('brand/ashbal/mark-dark.png')).toBe(true)
  }
})
