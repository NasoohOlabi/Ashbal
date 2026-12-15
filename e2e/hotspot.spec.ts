import { expect, test, type Page } from '@playwright/test'
import { testLink, verifyHotspotLayout } from './hotspotJourney'

// Keep the short-lived, device-specific WebRTC descriptions out of recorded evidence.
test.use({ trace: 'off', screenshot: 'off' })

for (const language of ['en', 'ar'] as const) {
  test(
    `hotspot test opens from cache in ${language}`,
    { tag: '@offline' },
    async ({ page, isMobile }, info) => {
      if (isMobile) await page.setViewportSize({ width: 320, height: 640 })
      await verifyHotspotLayout(page, info, language)
    },
  )
}

function button(page: Page, name: string) {
  return page.getByRole('button', { name, exact: true })
}

test(
  'the normal station still opens offline without WebRTC',
  { tag: '@offline' },
  async ({ page, context }) => {
    await page.addInitScript(() => {
      Object.defineProperty(window, 'RTCPeerConnection', { value: undefined })
    })
    await page.goto(testLink)
    await expect(page.getByRole('alert')).toContainText('cannot connect devices directly')
    await page.evaluate(() => navigator.serviceWorker.ready)
    await context.setOffline(true)
    await page.goto('/attendance-station#hotspot-test')
    await expect(page.getByRole('heading', { name: 'Self check-in', exact: true })).toBeVisible()
    await expect(button(page, 'Pair device')).toBeVisible()
    await expect(button(page, 'Host test')).toHaveCount(0)
  },
)

// Feed the other screen's actual QR image to the existing decoder through a simulated camera.
async function scanScreen(source: Page, target: Page) {
  const qr = source.getByRole('img', { name: 'Pairing QR code' })
  await expect(qr).toBeVisible()
  const image = await qr.getAttribute('src')
  if (!image) throw new Error('Missing pairing image')
  await target.evaluate((src) => {
    Object.defineProperty(navigator.mediaDevices, 'getUserMedia', {
      configurable: true,
      value: async () => {
        const code = new Image()
        code.src = src
        await code.decode()
        const canvas = document.createElement('canvas')
        canvas.width = canvas.height = 640
        const ctx = canvas.getContext('2d')!
        ctx.imageSmoothingEnabled = false
        const stream = canvas.captureStream(10)
        const draw = () => {
          if (stream.active) {
            ctx.drawImage(code, 0, 0, 640, 640)
            requestAnimationFrame(draw)
          }
        }
        draw()
        return stream
      },
    })
  }, image)
  await button(target, 'Scan code').click()
}

async function pasteCode(source: Page, target: Page) {
  await expect(source.getByRole('img', { name: 'Pairing QR code' })).toBeVisible()
  const code = source.getByLabel('Pairing code', { exact: true })
  const input = target.getByLabel('Received code', { exact: true })
  if (!(await code.isVisible())) await button(source, 'Show pairing text').click()
  if (!(await input.isVisible())) await button(target, 'Show pairing text').click()
  await input.fill(await code.inputValue())
  await button(target, 'Use code').click()
}

test(
  'three WebRTC stations share sample cards with HTTP blocked',
  { tag: '@offline' },
  async ({ page: host, context }) => {
    test.setTimeout(60_000)
    // Match a camera-enabled browser. Use real local ICE, DTLS and data channels.
    await context.grantPermissions(['camera'])
    const calls: string[] = []
    context.on('request', (request) => {
      const { pathname } = new URL(request.url())
      if (/^\/(api|attendance-station|socket\.io)\//.test(pathname) || request.method() !== 'GET')
        calls.push(pathname)
    })
    await host.goto(testLink)
    await host.evaluate(() => navigator.serviceWorker.ready)
    // Chromium's offline switch disables local ICE too. Keep the LAN available and cut HTTP.
    await context.route('**/*', (route) => route.abort('internetdisconnected'))
    await host.reload()
    await button(host, 'Host test').click()
    const pages = [host]
    for (const slot of [1, 2, 3]) {
      const station = await context.newPage()
      pages.push(station)
      await station.goto(testLink)
      await button(station, 'Join test').click()
      if (slot === 2) {
        await button(station, 'Show pairing text').click()
        await station.getByLabel('Received code').fill(`ABQ1.${'A'.repeat(22)}`)
        await button(station, 'Use code').click()
        await expect(station.getByRole('alert')).toContainText('Could not join')
      }
      await button(host, `Pair station ${slot}`).click()
      const exchange = slot === 1 ? scanScreen : pasteCode
      await exchange(host, station)
      await exchange(station, host)
      await expect(button(station, 'Send card A')).toBeEnabled({ timeout: 10_000 })
      if (slot === 1) await button(station, 'Send card A').click()
      await expect(station.getByLabel('Unique cards')).toHaveText('1')
    }
    await button(pages[2], 'Send card A').click()
    await button(pages[3], 'Send card B').click()
    for (const page of pages) {
      await expect(page.getByLabel('Unique cards')).toHaveText('2')
      await expect(page.getByLabel('Repeat scans')).toHaveText('1')
    }
    await button(pages[1], 'End test').click()
    await expect(button(host, 'Pair station 1')).toBeVisible()
    await button(pages[2], 'Send card C').click()
    await expect(pages[3].getByLabel('Unique cards')).toHaveText('3')
    await button(pages[1], 'Join test').click()
    await button(host, 'Pair station 1').click()
    await pasteCode(host, pages[1])
    await pasteCode(pages[1], host)
    await expect(pages[1].getByLabel('Unique cards')).toHaveText('3')
    await expect(pages[1].getByLabel('Repeat scans')).toHaveText('1')
    await button(host, 'End test').click()
    await expect(button(pages[2], 'Retry pairing')).toBeVisible()
    await expect(button(pages[2], 'Send card C')).toHaveCount(0)
    expect(calls).toEqual([])
    expect(
      await host.evaluate(async () => (await indexedDB.databases()).map((db) => db.name)),
    ).not.toContain('ashbal-qr-station')
  },
)
