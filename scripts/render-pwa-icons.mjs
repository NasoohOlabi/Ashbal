import { chromium } from '@playwright/test'
import { readFile, writeFile } from 'node:fs/promises'

// The cropped, transparent mark is the canonical source for all install icons.
const mark = (await readFile('public/brand/ashbal/mark-dark.png')).toString('base64')
const svg = (width) =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512"><rect width="512" height="512" fill="#211e15"/><image href="data:image/png;base64,${mark}" x="${(512 - width) / 2}" y="0" width="${width}" height="512" preserveAspectRatio="xMidYMid meet"/></svg>`
const browser = await chromium.launch()
try {
  for (const [size, files, width] of [
    [16, ['favicon-16x16.png'], 440],
    [32, ['favicon-32x32.png'], 440],
    [64, ['pwa-64x64.png'], 440],
    [180, ['apple-touch-icon-180x180.png'], 440],
    [192, ['pwa-192.png', 'pwa-192x192.png'], 440],
    [512, ['pwa-512.png', 'pwa-512x512.png'], 440],
    [512, ['pwa-maskable-512.png', 'maskable-icon-512x512.png'], 288],
  ]) {
    const page = await browser.newPage({ viewport: { width: size, height: size } })
    await page.setContent(
      `<style>html,body{margin:0}svg{display:block;width:100vw;height:100vh}</style>${svg(width)}`,
    )
    const png = await page.screenshot()
    await Promise.all(files.map((file) => writeFile(`public/${file}`, png)))
    if (size === 32) {
      await writeFile(
        'public/favicon.svg',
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
      await writeFile('public/favicon.ico', Buffer.concat([header, png]))
    }
    await page.close()
  }
} finally {
  await browser.close()
}
