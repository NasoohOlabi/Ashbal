import {
  expect,
  test,
  type Browser,
  type BrowserContext,
  type Page,
  type Route,
} from '@playwright/test'
import { create } from 'qrcode'
import { z } from 'zod'
import { button, issuer, peerUrl } from './peerJourney'
import { mockSyntheticNotebook } from './syntheticNotebook'

// Ensure request routes cover every page, and keep pairing codes out of artifacts.
test.use({ serviceWorkers: 'block', permissions: ['camera'], trace: 'off', screenshot: 'off' })

const blockHttp = (route: Route) => route.abort('internetdisconnected')
const date = '2026-11-18'
const card = `ABQ1.${'A'.repeat(22)}`
const waiting = (page: Page) => page.getByText('1 scan waiting to send', { exact: true })
const panel = (page: Page) => page.getByRole('dialog', { name: 'Local network' })
const partFrame = z.object({ type: z.literal('part'), data: z.string(), end: z.boolean() })
const peerMessage = z.looseObject({ type: z.string() })

async function newPeer(browser: Browser, baseURL: string) {
  const context = await browser.newContext({
    baseURL,
    permissions: ['camera'],
    serviceWorkers: 'block',
  })

  return context
}

async function installPeerObserver(page: Page, language = 'en') {
  await page.addInitScript((value) => {
    localStorage.setItem('halaqa-language-preference', value)
    const traffic = new Map<RTCDataChannel, string[]>()
    Object.defineProperty(window, 'peerTraffic', { value: traffic })
    const send = RTCDataChannel.prototype.send
    RTCDataChannel.prototype.send = function (this: RTCDataChannel, data: unknown) {
      Reflect.apply(send, this, [data])
      if (this.label !== 'ashbal-peers-1' || typeof data !== 'string') return
      if (!traffic.has(this)) traffic.set(this, [])
      traffic.get(this)?.push(data)
    }
  }, language)
}

async function peerTraffic(page: Page) {
  const channels = await page.evaluate(() => {
    const observed = Reflect.get(window, 'peerTraffic') as Map<RTCDataChannel, string[]>
    return Array.from(observed.values())
  })
  return channels.map((frames) => {
    let payload = ''
    const messages = []
    let rawCard = frames.some((frame) => frame.includes('ABQ1.'))
    for (const text of frames) {
      const { data: frame } = partFrame.safeParse(JSON.parse(text))
      if (!frame) continue
      payload += frame.data
      if (frame.end) {
        rawCard ||= payload.includes('ABQ1.')
        messages.push(peerMessage.parse(JSON.parse(payload)))
        payload = ''
      }
    }
    return { messages, rawCard }
  })
}

async function setHttpBlocked(page: Page, blocked: boolean) {
  // Leave the browser's network interfaces up so local ICE still works.
  if (blocked) await page.route('**/*', blockHttp)
  else await page.unroute('**/*', blockHttp)
  await page.evaluate((online) => {
    Object.defineProperty(navigator, 'onLine', { configurable: true, value: online })
    window.dispatchEvent(new Event(online ? 'online' : 'offline'))
  }, !blocked)
}

async function installSyntheticCamera(page: Page) {
  const { modules } = create(card, { errorCorrectionLevel: 'M' })
  await page.addInitScript(
    ({ size, pixels }) => {
      Object.defineProperty(navigator.mediaDevices, 'getUserMedia', {
        value: async () => {
          const margin = 4
          const scale = 8
          const canvas = document.createElement('canvas')
          canvas.width = canvas.height = (size + margin * 2) * scale
          const ctx = canvas.getContext('2d')
          if (!ctx) throw new Error('Synthetic camera needs a canvas context')
          const stream = canvas.captureStream(20)
          const draw = () => {
            if (!stream.active) return
            ctx.fillStyle = '#fff'
            ctx.fillRect(0, 0, canvas.width, canvas.height)
            if (document.body.dataset.showCard === 'true') {
              ctx.fillStyle = '#000'
              for (let row = 0; row < size; row++) {
                for (let col = 0; col < size; col++) {
                  if (pixels[row * size + col]) {
                    ctx.fillRect((col + margin) * scale, (row + margin) * scale, scale, scale)
                  }
                }
              }
            }
            requestAnimationFrame(draw)
          }
          draw()
          return stream
        },
      })
    },
    { size: modules.size, pixels: Array.from(modules.data) },
  )
}

async function prepareStation(
  page: Page,
  slot: number,
  authorize: ReturnType<typeof issuer>,
  language = 'en',
) {
  const pairingId = `synthetic-station-${slot}`.padEnd(43, '0')
  const scans: unknown[] = []
  const status = {
    courseName: 'Synthetic course',
    date,
    pairingId,
    enabled: true,
    expiresAt: '2099-01-01T00:00:00.000Z',
    nextSequence: 1,
  }
  await installPeerObserver(page, language)
  await installSyntheticCamera(page)
  await page.route('**/attendance-station/status', (route) =>
    route.fulfill({ headers: { 'x-ashbal-peers': '1' }, json: status }),
  )
  await page.route('**/attendance-station/scan', (route) => {
    scans.push(route.request().postDataJSON())
    status.nextSequence++
    return route.fulfill({ json: { outcome: 'submitted' } })
  })
  await authorize(page, 'station')
  await page.goto('/attendance-station')
  return { page, pairingId, scans }
}

for (const online of [true, false])
  test(
    online
      ? 'local network delivers changes while immediate cloud uploads await replies'
      : 'local network connects existing stations automatically with another staff account and stays live after internet loss',
    online ? { tag: '@landscape' } : { tag: ['@offline', '@landscape'] },
    async ({ page: host, browser, baseURL }, info) => {
      const language = online ? 'en' : 'ar'
      const preview = online ? /Pending on peer/ : /معلّق على جهاز آخر/
      async function evidence(page: Page, name: string) {
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
          true,
        )
        await info.attach(name + '-' + language, {
          body: await page.screenshot(),
          contentType: 'image/png',
        })
      }
      test.setTimeout(110_000)
      if (!baseURL) throw new Error('Station contexts require a baseURL')
      const authorize = issuer()
      let coordinator: string | null = null
      const boxes = new Map<string, { from: string; code: string }[]>()
      const verifiedStations = new Set<Page>()
      const discover = (page: Page) =>
        page.route('**/peers/rendezvous', async (route) => {
          const header = route.request().headers()['x-ashbal-metrics']
          if (header) {
            const counts = z.record(z.string(), z.int().nonnegative()).parse(JSON.parse(header))
            expect(header.length).toBeLessThanOrEqual(1024)
            if (counts.verified && route.request().url().includes('/attendance-station/'))
              verifiedStations.add(page)
          }
          const { key, to, code } = route.request().postDataJSON()
          if (page === host) coordinator = key
          if (!boxes.has(key)) boxes.set(key, [])
          if (to && code) boxes.get(to)?.push({ from: key, code })
          await route.fulfill({
            json: {
              host: coordinator,
              peers: page === host ? [...boxes.keys()].filter((id) => id !== key) : [],
              inbox: boxes.get(key)!.splice(0),
            },
          })
        })
      const roster = await mockSyntheticNotebook(host, {
        names: ['Emil', 'Omar'],
        sessionDate: date,
        supportsPeers: true,
      })
      await installPeerObserver(host, language)
      await authorize(host, 'administrator')
      await discover(host)
      await host.goto(peerUrl)
      const contexts: BrowserContext[] = []
      try {
        const teacherContext = await newPeer(browser, baseURL)
        contexts.push(teacherContext)
        const teacher = await teacherContext.newPage()
        await teacher.addInitScript(() => localStorage.setItem('halaqa-language-preference', 'en'))
        const writer = await mockSyntheticNotebook(teacher, {
          supportsPeers: true,
          sharedRoster: roster,
          userId: crypto.randomUUID(),
          role: 'teacher',
          sessionDate: date,
        })
        await authorize(teacher, 'teacher')
        await discover(teacher)
        await teacher.goto(peerUrl)
        const stations = await Promise.all(
          (online ? [1] : [1, 2, 3]).map(async (slot) => {
            const context = await newPeer(browser, baseURL)
            contexts.push(context)
            const page = await context.newPage()
            await discover(page)
            await page.setViewportSize(host.viewportSize()!)
            return prepareStation(page, slot, authorize, language)
          }),
        )
        // Wait for authenticated application traffic, without an operator action.
        await expect
          .poll(
            async () =>
              (await peerTraffic(host)).filter(({ messages }) =>
                messages.some(({ type }) => type === 'salt' || type === 'directory'),
              ).length,
            { timeout: 75000 },
          )
          .toBe(stations.length + 1)
        if (online) await expect.poll(() => verifiedStations.size, { timeout: 45_000 }).toBe(1)
        for (const page of [host, teacher, ...stations.map((station) => station.page)]) {
          await expect(panel(page)).toHaveCount(0)
          await expect(page.locator('video')).toHaveCount(0)
          // These isolated contexts disable the service worker. Load the scanner
          // before cutting HTTP just as an operator starting a shift would.
          if (page !== host && page !== teacher) {
            await page.bringToFront()
            await button(page, online ? 'Start camera' : 'تشغيل الكاميرا').click()
            await expect
              .poll(() =>
                page.locator('video').evaluate((video) => (video as HTMLVideoElement).readyState),
              )
              .toBeGreaterThanOrEqual(2)
          }
          if (online) continue
          await setHttpBlocked(page, true)
          // A full shift after the original authorization, still inside the
          // synthetic mounted station's 16-hour window.
          await page.clock.setFixedTime(new Date(Date.now() + 10 * 3_600_000))
        }
        // On a slow internet connection both uploads must already be in flight
        // when the local changes appear. Only the original devices upload.
        const uploads: string[] = []
        let release!: () => void
        const replies = new Promise<void>((resolve) => {
          release = resolve
        })
        if (online) {
          const hold = async (route: Route) => {
            uploads.push(new URL(route.request().url()).pathname)
            await replies
            await route.fallback()
          }
          await teacher.route('**/api/attendance/sync', hold)
          await stations[0].page.route('**/attendance-station/scan', hold)
        }
        try {
          await teacher
            .getByRole('group', { name: 'Attendance for Omar' })
            .getByRole('button', { name: /present/i })
            .click()
          await button(teacher, 'Record for this date').click()
          await expect(host.getByText(preview)).toBeVisible()
          await expect(panel(host)).toHaveCount(0)
          for (const { page } of stations) {
            await page.bringToFront()
            await page.locator('body').evaluate((body) => {
              body.dataset.showCard = 'true'
            })
            await expect(
              online ? waiting(page) : page.getByText(/عدد البطاقات بانتظار الإرسال/),
            ).toBeVisible()
            await expect(
              page.getByText(online ? 'Local unique 1' : 'فريدة محليًا ١', { exact: true }),
            ).toBeVisible()
            const traffic = await peerTraffic(page)
            expect(traffic.some((channel) => channel.rawCard)).toBe(false)
            expect(
              traffic.flatMap((channel) => channel.messages).map((message) => message.type),
            ).toEqual(['scan'])
          }
          const total = 'Local scans · 1 unique · ' + (stations.length - 1) + ' repeats'
          await expect(host.getByText(online ? total : /مسح محلي.*١ فريدة.*٢ مكرّرة/)).toBeVisible()
          await evidence(host, 'peer-attendance')
          await evidence(stations[0].page, 'peer-station')
          await expect(teacher.getByText(total)).toBeVisible()
          if (online) {
            await expect
              .poll(() => uploads.slice().sort())
              .toEqual(['/api/attendance/sync', '/attendance-station/scan'])
            expect(stations[0].scans).toHaveLength(0)
            expect(writer.events).toHaveLength(2)
          }
        } finally {
          release()
        }
        if (online) {
          await expect.poll(() => writer.events.length).toBe(3)
          await expect(waiting(stations[0].page)).toHaveCount(0)
          await expect(host.getByText(preview)).toHaveCount(0)
          expect(stations[0].scans).toHaveLength(1)
          expect(uploads).toHaveLength(2)
          expect(roster.events).toHaveLength(2)
        }
      } finally {
        await Promise.all(contexts.map((context) => context.close()))
      }
    },
  )

test(
  'local network reports an ICE failure without blocking station recovery',
  { tag: '@offline' },
  async ({ page }) => {
    // Exercise the real answer path, then simulate an unreachable hotspot peer.
    await page.addInitScript(() => {
      const original = RTCPeerConnection.prototype.setRemoteDescription
      RTCPeerConnection.prototype.setRemoteDescription = function (description) {
        window.addEventListener(
          'simulate-isolation',
          () => {
            Object.defineProperty(this, 'connectionState', {
              value: 'disconnected',
              configurable: true,
            })
            this.dispatchEvent(new Event('connectionstatechange'))
            Object.defineProperty(this, 'connectionState', {
              value: 'connected',
              configurable: true,
            })
            this.dispatchEvent(new Event('connectionstatechange'))
            Object.defineProperty(this, 'iceConnectionState', { value: 'failed' })
            this.dispatchEvent(new Event('iceconnectionstatechange'))
          },
          { once: true },
        )
        return Reflect.apply(original, this, [description])
      }
    })
    const host = Buffer.alloc(32, 4).toString('base64url')
    const makeOffer = () =>
      'ASHBAL-PEERS-1:' +
      JSON.stringify([
        'offer',
        1,
        crypto.randomUUID(),
        'actpass',
        [
          'ufrg',
          'a'.repeat(24),
          'f'.repeat(64),
          '0',
          5000,
          true,
          [['A', 2122260223, crypto.randomUUID() + '.local', 12345]],
        ],
      ])
    const inbox = [{ from: host, code: makeOffer() }]
    let answers = 0
    let report: unknown
    await page.route('**/peers/rendezvous', async (route) => {
      const header = route.request().headers()['x-ashbal-metrics']
      if (header) {
        report = JSON.parse(header)
        return route.abort()
      }
      // The coordinator replaced its first offer while this station was joining.
      if (route.request().postDataJSON().code && ++answers === 1)
        inbox.push({ from: host, code: makeOffer() })
      await route.fulfill({ json: { host, peers: [], inbox: inbox.splice(0) } })
    })
    const { pairingId, scans } = await prepareStation(page, 1, issuer())
    await expect.poll(() => answers, { timeout: 15000 }).toBe(2)
    await page.evaluate(() => window.dispatchEvent(new Event('simulate-isolation')))
    await expect
      .poll(() => report)
      .toMatchObject({
        attempts: 2,
        answers: 2,
        remoteMdnsOnly: 2,
        iceInterrupted: 1,
        iceRecovered: 1,
        iceFailed: 1,
      })
    await button(page, 'Start camera').click()
    await expect(page.locator('video')).toBeVisible()
    await setHttpBlocked(page, true)
    await page.locator('body').evaluate((body) => {
      body.dataset.showCard = 'true'
    })
    await expect(waiting(page)).toBeVisible()
    expect(scans).toHaveLength(0)
    await button(page, 'Stop').click()
    await setHttpBlocked(page, false)
    await expect(waiting(page)).toHaveCount(0)
    expect(scans).toEqual([{ pairingId, date, sequence: 1, qr: card }])
  },
)
