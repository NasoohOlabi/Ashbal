import { chromium } from '@playwright/test'
import { readFile, writeFile } from 'node:fs/promises'

// Run after scripts/render-pwa-icons.mjs al-bouti. Keep the circular seal in
// seal.png as the source, including its gold rim. OS-masked icons need full bleed.
const file = (size) => new URL('./' + size + '.png', import.meta.url)
const seal = await readFile(file('seal'), 'base64')
const browser = await chromium.launch()
try {
  const page = await browser.newPage()
  const icons = await page.evaluate(async (source) => {
    const image = new Image()
    image.src = 'data:image/png;base64,' + source
    await image.decode()
    const canvas = document.createElement('canvas')
    canvas.width = canvas.height = 512
    const ctx = canvas.getContext('2d')
    const fill = ctx.createLinearGradient(180, 0, 332, 512)
    fill.addColorStop(0, '#fffef7')
    fill.addColorStop(0.52, '#faf4e5')
    fill.addColorStop(0.94, '#e6d3ac')
    fill.addColorStop(1, '#c7aa76')
    const results = {}
    for (const size of [512, 192, 64, 180, 'maskable']) {
      const opaque = size === 180 || size === 'maskable'
      ctx.clearRect(0, 0, 512, 512)
      ctx.fillStyle = fill
      ctx.beginPath()
      ctx.roundRect(0, 0, 512, 512, opaque ? 0 : 112)
      ctx.fill()
      ctx.save()
      const radius = size === 'maskable' ? 198 : 236
      ctx.beginPath()
      ctx.arc(256, 256, radius, 0, 2 * Math.PI)
      ctx.shadowColor = '#75450c55'
      ctx.shadowBlur = 12
      ctx.shadowOffsetY = 7
      ctx.fill()
      ctx.shadowColor = 'transparent'
      ctx.clip()
      ctx.drawImage(image, 256 - radius, 256 - radius, 2 * radius, 2 * radius)
      ctx.restore()
      const output = document.createElement('canvas')
      output.width = output.height = size === 'maskable' ? 512 : size
      const dest = output.getContext('2d')
      dest.imageSmoothingQuality = 'high'
      dest.drawImage(canvas, 0, 0, output.width, output.height)
      results[size] = output.toDataURL().split(',')[1]
    }
    return results
  }, seal)
  for (const [size, data] of Object.entries(icons))
    await writeFile(file(size), Buffer.from(data, 'base64'))
} finally {
  await browser.close()
}
