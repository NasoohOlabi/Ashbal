import type { Locator, Page } from '@playwright/test'

export async function stripedProfilePhoto(page: Page) {
  const png = await page.evaluate(() => {
    const canvas = document.createElement('canvas')
    canvas.width = 256
    canvas.height = 384
    const context = canvas.getContext('2d')
    if (!context) throw new Error('Could not create synthetic photo')
    context.fillStyle = '#e02020'
    context.fillRect(0, 0, 86, canvas.height)
    context.fillStyle = '#20c020'
    context.fillRect(86, 0, 84, canvas.height)
    context.fillStyle = '#2020e0'
    context.fillRect(170, 0, 86, canvas.height)
    context.fillStyle = '#fff'
    context.fillRect(120, 174, 16, 5)
    return canvas.toDataURL('image/png').split(',')[1]
  })
  return { name: 'portrait.png', mimeType: 'image/png', buffer: Buffer.from(png, 'base64') }
}

export function photoColors(photo: Locator) {
  return photo.evaluate(async (source: HTMLImageElement | HTMLCanvasElement) => {
    if (source instanceof HTMLImageElement) await source.decode()
    const canvas = document.createElement('canvas')
    canvas.width = canvas.height = 100
    const context = canvas.getContext('2d')
    if (!context) throw new Error('Could not sample the crop')
    context.drawImage(source, 0, 0, 100, 100)
    return [10, 50, 90].map((x) => {
      const [red, green, blue] = context.getImageData(x, 50, 1, 1).data
      if (red > 100 && red > green + 50 && red > blue + 50) return 'red'
      if (green > 100 && green > red + 50 && green > blue + 50) return 'green'
      if (blue > 100 && blue > green + 50 && blue > red + 50) return 'blue'
      return 'other'
    })
  })
}
