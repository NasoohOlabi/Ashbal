import { chromium } from '@playwright/test'
import { existsSync } from 'node:fs'
import { readFile, writeFile } from 'node:fs/promises'

import { loadSite } from './site.ts'

const { directory, palette, profile } = loadSite(process.argv[2])
const circle = profile.markShape === 'circle'
const compactPath = `${directory}/compact.svg`
const compact = existsSync(compactPath) ? await readFile(compactPath, 'utf8') : undefined
const mark = (await readFile(`${directory}/${circle ? '512' : 'mark-dark'}.png`)).toString('base64')
const svg = (width) =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512"><rect width="512" height="512" fill="${palette.splash}"/><defs><clipPath id="seal"><circle cx="256" cy="256" r="${width / 2}"/></clipPath></defs><image ${circle ? 'clip-path="url(#seal)"' : ''} href="data:image/png;base64,${mark}" x="${(512 - width) / 2}" y="0" width="${width}" height="512" preserveAspectRatio="xMidYMid meet"/></svg>`
const browser = await chromium.launch()
try {
  for (const size of [16, 32, 64, 180, 192, 512, 'maskable']) {
    // A supplied square seal already serves as the full-size app icon.
    if (circle && size === 512) continue
    const pixels = size === 'maskable' ? 512 : size
    const width = size === 'maskable' ? (circle ? 396 : 288) : circle ? 512 : 440
    const page = await browser.newPage({ viewport: { width: pixels, height: pixels } })
    await page.setContent(
      `<style>html,body{margin:0}svg{display:block;width:100vw;height:100vh}</style>${pixels <= 32 && compact ? compact : svg(width)}`,
    )
    const png = await page.screenshot()
    await writeFile(`${directory}/${size}.png`, png)
    if (size === 32) {
      await writeFile(
        `${directory}/favicon.svg`,
        compact ??
          `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><image href="data:image/png;base64,${png.toString('base64')}" width="32" height="32"/></svg>\n`,
      )
      const header = Buffer.alloc(22)
      header.writeUInt16LE(1, 2)
      header.writeUInt16LE(1, 4)
      header[6] = size
      header[7] = size
      header.writeUInt16LE(1, 10)
      header.writeUInt16LE(32, 12)
      header.writeUInt32LE(png.length, 14)
      header.writeUInt32LE(header.length, 18)
      await writeFile(`${directory}/favicon.ico`, Buffer.concat([header, png]))
    }
    await page.close()
  }
} finally {
  await browser.close()
}
