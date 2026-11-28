import { chromium } from '@playwright/test'
import { readFile, writeFile } from 'node:fs/promises'

// Rasterize the approved Arabic wordmark; no emblem or external font service.
const source = await readFile('public/favicon.svg', 'utf8')
const square = source.replace('rx="36"', 'rx="0"')
const font = (await readFile('public/brand/ashbal/plex-arabic-700.woff2')).toString('base64')
const browser = await chromium.launch()
try {
  for (const [size, files, svg] of [
    [64, ['pwa-64x64.png'], source],
    [180, ['apple-touch-icon-180x180.png'], square],
    [192, ['pwa-192.png', 'pwa-192x192.png'], square],
    [
      512,
      ['pwa-512.png', 'pwa-512x512.png', 'pwa-maskable-512.png', 'maskable-icon-512x512.png'],
      square,
    ],
  ]) {
    const page = await browser.newPage({
      viewport: { width: size, height: size },
      deviceScaleFactor: 1,
    })
    await page.setContent(
      `<style>@font-face{font-family:Ashbal;src:url(data:font/woff2;base64,${font});font-weight:700}html,body{margin:0}svg{display:block;width:${size}px;height:${size}px}text{font-family:Ashbal,sans-serif}</style>${svg}`,
    )
    await page.evaluate(() => document.fonts.ready)
    const png = await page.screenshot({ omitBackground: true })
    await Promise.all(files.map((file) => writeFile(`public/${file}`, png)))
    if (size === 64) {
      const header = Buffer.alloc(22)
      header.writeUInt16LE(1, 2) // ICO image type
      header.writeUInt16LE(1, 4) // One image
      header[6] = size
      header[7] = size
      header.writeUInt16LE(1, 10) // Color planes
      header.writeUInt16LE(32, 12)
      header.writeUInt32LE(png.length, 14)
      header.writeUInt32LE(header.length, 18)
      await writeFile('public/favicon.ico', Buffer.concat([header, png]))
    }
    await page.close()
  }
} finally {
  await browser.close()
}
