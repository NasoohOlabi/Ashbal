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
import { button, issuer, pairDevice, peerUrl, showNetwork } from './peerJourney'
import { courseId, mockSyntheticNotebook } from './syntheticNotebook'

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
  await context.addInitScript(() => localStorage.setItem('halaqa-language-preference', 'en'))
  return context
}

async function installPeerObserver(page: Page) {
  await page.addInitScript(() => {
    localStorage.setItem('halaqa-language-preference', 'en')
    const traffic = new Map<RTCDataChannel, string[]>()
    Object.defineProperty(window, 'peerTraffic', { value: traffic })
    const send = RTCDataChannel.prototype.send
    RTCDataChannel.prototype.send = function (this: RTCDataChannel, data: unknown) {
      Reflect.apply(send, this, [data])
      if (this.label !== 'ashbal-peers-1' || typeof data !== 'string') return
      if (!traffic.has(this)) traffic.set(this, [])
      traffic.get(this)?.push(data)
    }
  })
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
  linked = false,
) {
  const pairingId = `synthetic-station-${slot}`.padEnd(43, '0')
  const setupCode = `AS3FG5JK7${slot}`
  const scans: unknown[] = []
  const status = {
    courseName: 'Synthetic course',
    date,
    pairingId,
    enabled: true,
    expiresAt: '2099-01-01T00:00:00.000Z',
    nextSequence: 1,
  }
  let paired = linked
  await installPeerObserver(page)
  await installSyntheticCamera(page)
  await page.route('**/attendance-station/status', (route) =>
    route.fulfill(
      paired
        ? { headers: linked ? { 'x-ashbal-peers': '1' } : undefined, json: status }
        : { status: 401, json: {} },
    ),
  )
  await page.route('**/attendance-station/pair', (route) => {
    expect(route.request().postDataJSON()).toEqual({ code: setupCode })
    paired = true
    return route.fulfill({ json: status })
  })
  await page.route('**/attendance-station/scan', (route) => {
    scans.push(route.request().postDataJSON())
    status.nextSequence++
    return route.fulfill({ json: { outcome: 'submitted' } })
  })
  await authorize(page, 'station')
  await page.goto('/attendance-station')
  if (linked) return { page, pairingId, scans }
  await page.getByRole('textbox', { name: 'Setup code' }).fill(setupCode)
  await button(page, 'Pair device').click()

  // Load the QR decoder online with a blank frame before starting the offline scan.
  await page.bringToFront()
  await button(page, 'Start camera').click()
  await expect
    .poll(() => page.locator('video').evaluate((video) => (video as HTMLVideoElement).readyState))
    .toBeGreaterThanOrEqual(2)
  await button(page, 'Stop').click()
  await button(page, 'Local network').click()
  await button(page, 'Join network').click()
  await expect(button(page, 'Show pairing text')).toBeVisible()
  return { page, pairingId, scans }
}

async function prepareHost(page: Page, authorize: ReturnType<typeof issuer>) {
  const notebook = await mockSyntheticNotebook(page, { names: ['Emil', 'Omar'], sessionDate: date })
  await installPeerObserver(page)
  await authorize(page, 'administrator')
  await page.goto(peerUrl)
  await expect(page.getByRole('group', { name: 'Attendance for Omar' })).toBeVisible()
  await showNetwork(page)
  await button(page, 'Host network').click()
  await expect(button(page, 'Add device')).toBeEnabled()
  return notebook
}

for (const online of [true, false])
  test(
    online
      ? 'local network delivers changes while immediate cloud uploads await replies'
      : 'local network connects existing stations automatically with another staff account and stays live after internet loss',
    online ? {} : { tag: '@offline' },
    async ({ page: host, browser, baseURL }) => {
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
      await authorize(host, 'administrator')
      await discover(host)
      await host.goto(peerUrl)
      const contexts: BrowserContext[] = []
      try {
        const teacherContext = await newPeer(browser, baseURL)
        contexts.push(teacherContext)
        const teacher = await teacherContext.newPage()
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
            return prepareStation(page, slot, authorize, true)
          }),
        )
        await expect(button(host, 'Local network')).toHaveAttribute(
          'aria-description',
          'Connected devices · ' + (stations.length + 1),
          { timeout: 75000 },
        )
        if (online) await expect.poll(() => verifiedStations.size, { timeout: 45_000 }).toBe(1)
        for (const page of [host, teacher, ...stations.map((station) => station.page)]) {
          await expect(panel(page)).toHaveCount(0)
          await expect(page.locator('video')).toHaveCount(0)
          // These isolated contexts disable the service worker. Load the scanner
          // before cutting HTTP just as an operator starting a shift would.
          if (page !== host && page !== teacher) {
            await page.bringToFront()
            await button(page, 'Start camera').click()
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
          await expect(host.getByText(/Pending on peer/)).toBeVisible()
          await expect(panel(host)).toHaveCount(0)
          for (const { page } of stations) {
            await page.bringToFront()
            await page.locator('body').evaluate((body) => {
              body.dataset.showCard = 'true'
            })
            await expect(waiting(page)).toBeVisible()
            await expect(page.getByText('Unique 1', { exact: true })).toBeVisible()
          }
          const total = 'Station scans · 1 unique · ' + (stations.length - 1) + ' repeats'
          await expect(host.getByText(total)).toBeVisible()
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
          await expect(host.getByText(/Pending on peer/)).toHaveCount(0)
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
            Object.defineProperty(this, 'iceConnectionState', { value: 'failed' })
            this.dispatchEvent(new Event('iceconnectionstatechange'))
          },
          { once: true },
        )
        return Reflect.apply(original, this, [description])
      }
    })
    const host = Buffer.alloc(32, 4).toString('base64url')
    const offer =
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
    const inbox = [{ from: host, code: offer }]
    let answered = false
    let report: unknown
    await page.route('**/peers/rendezvous', async (route) => {
      const header = route.request().headers()['x-ashbal-metrics']
      if (header) {
        report = JSON.parse(header)
        return route.abort()
      }
      if (route.request().postDataJSON().code) answered = true
      await route.fulfill({ json: { host, peers: [], inbox: inbox.splice(0) } })
    })
    const { pairingId, scans } = await prepareStation(page, 1, issuer(), true)
    await expect.poll(() => answered, { timeout: 15000 }).toBe(true)
    await page.evaluate(() => window.dispatchEvent(new Event('simulate-isolation')))
    await expect
      .poll(() => report)
      .toMatchObject({ attempts: 1, answers: 1, remoteMdnsOnly: 1, iceFailed: 1 })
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

test(
  'local network shares private scan totals across three mounted stations',
  { tag: '@offline' },
  async ({ page: host, browser, baseURL }) => {
    test.setTimeout(120_000)
    if (!baseURL) throw new Error('Station contexts require the preview baseURL')
    const authorize = issuer()
    const notebook = await prepareHost(host, authorize)
    const contexts: BrowserContext[] = []
    try {
      const stations = []
      for (const slot of [1, 2, 3]) {
        const context = await newPeer(browser, baseURL)
        contexts.push(context)
        stations.push(await prepareStation(await context.newPage(), slot, authorize))
      }

      await Promise.all(
        [host, ...stations.map(({ page }) => page)].map((page) => setHttpBlocked(page, true)),
      )
      for (const { page } of stations) await pairDevice(host, page)

      for (const { page } of stations) {
        await page.bringToFront()
        await button(page, 'Close network panel').click()
        await page.locator('body').evaluate((body) => {
          body.dataset.showCard = 'true'
        })
        await button(page, 'Start camera').click()
        await expect(waiting(page)).toBeVisible()
        await button(page, 'Stop').click()
        await button(page, 'Local network').click()
      }

      for (const page of [host, ...stations.map(({ page }) => page)]) {
        const table = panel(page).getByRole('table', { name: 'Live scan totals' })
        const rows = table.locator('tbody').getByRole('row')
        await expect(rows).toHaveCount(1)
        await expect(rows.getByRole('rowheader')).toContainText(
          page === host ? 'Synthetic course' : 'Current course',
        )
        await expect(rows.locator(`time[datetime="${date}"]`).first()).toHaveText('18 Nov 2026')
        await expect(rows.getByRole('cell').nth(-2)).toHaveText('1')
        await expect(rows.getByRole('cell').last()).toHaveText('2')
      }

      const hostTraffic = await peerTraffic(host)
      expect(hostTraffic).toHaveLength(3)
      for (const { messages, rawCard } of hostTraffic) {
        expect(rawCard).toBe(false)
        expect(messages).toContainEqual({ type: 'total', courseId, date, unique: 1, repeats: 2 })
        expect(messages.every(({ type }) => type === 'salt' || type === 'total')).toBe(true)
      }
      const stationTraffic = await Promise.all(stations.map(({ page }) => peerTraffic(page)))
      for (const traffic of stationTraffic) {
        expect(traffic).toEqual([
          {
            rawCard: false,
            messages: [{ type: 'scan', sequence: 1, digest: expect.stringMatching(/^[\w-]{43}$/) }],
          },
        ])
      }
      expect(stationTraffic[1]).toEqual(stationTraffic[0])
      expect(stationTraffic[2]).toEqual(stationTraffic[0])
      await expect(panel(host).getByText('No incoming changes yet.')).toBeVisible()
      expect(notebook.events).toHaveLength(2)

      for (const { page, pairingId, scans } of stations) {
        expect(scans).toEqual([])
        await page.bringToFront()
        await button(page, 'Close network panel').click()
        await expect(waiting(page)).toBeVisible()
        await setHttpBlocked(page, false)
        await expect(waiting(page)).toHaveCount(0)
        expect(scans).toEqual([{ pairingId, date, sequence: 1, qr: card }])
      }
      expect(notebook.events).toHaveLength(2)
    } finally {
      await Promise.all(contexts.map((context) => context.close()))
    }
  },
)

test(
  'local network lets a student join without hosting or receiving pending staff changes',
  { tag: '@offline' },
  async ({ page: host, browser, baseURL }) => {
    test.setTimeout(90_000)
    if (!baseURL) throw new Error('Peer contexts require the preview baseURL')
    const authorize = issuer()
    const notebook = await prepareHost(host, authorize)
    const studentContext = await newPeer(browser, baseURL)
    const staffContext = await newPeer(browser, baseURL)
    try {
      const student = await studentContext.newPage()
      const staff = await staffContext.newPage()
      const { studentId, name } = notebook.students[0]
      const note = 'Synthetic note pending on the host'
      await Promise.all([
        (async () => {
          await mockSyntheticNotebook(student, {
            userId: crypto.randomUUID(),
            seedDefaultCourse: false,
          })
          await student.route('**/api/me', (route) =>
            route.fulfill({
              json: {
                account: {
                  id: studentId,
                  name,
                  role: 'student',
                  canRead: true,
                  canWrite: false,
                  expiresAt: null,
                },
              },
            }),
          )
          await student.route('**/api/student/attendance', (route) =>
            route.fulfill({
              json: { student: { studentId, name, group: '' }, courses: [], attendance: [] },
            }),
          )
          await authorize(student, 'student')
          await student.goto('/?page=app')
          await expect(student.getByRole('heading', { name: 'My attendance' })).toBeVisible()
          await showNetwork(student)
          await expect(button(student, 'Host network')).toHaveCount(0)
          await button(student, 'Join network').click()
          await expect(button(student, 'Show pairing text')).toBeVisible()
        })(),
        (async () => {
          await mockSyntheticNotebook(staff, {
            userId: crypto.randomUUID(),
            role: 'teacher',
            sharedRoster: notebook,
          })
          await authorize(staff, 'teacher')
          await staff.goto(peerUrl)
          await showNetwork(staff)
          await button(staff, 'Join network').click()
          await expect(button(staff, 'Show pairing text')).toBeVisible()
        })(),
      ])
      await Promise.all([host, student, staff].map((page) => setHttpBlocked(page, true)))

      await button(host, 'Close network panel').click()
      await button(host, 'Omar').click()
      await button(host, 'Add note').click()
      await host.getByRole('textbox', { name: 'Note', exact: true }).fill(note)
      await button(host, 'Save note').click()
      await expect(host.getByText(note, { exact: true })).toBeVisible()
      await showNetwork(host)

      await pairDevice(host, student)
      await pairDevice(host, staff)
      await expect(panel(staff).getByText(note, { exact: true })).toBeVisible()
      await expect(
        panel(student).getByRole('heading', { name: 'Pending changes from other devices' }),
      ).toHaveCount(0)
      await expect(panel(student).getByText(note, { exact: true })).toHaveCount(0)
      const traffic = await peerTraffic(host)
      expect(traffic).toHaveLength(2)
      // The first data channel belongs to the student, paired before the teacher.
      expect(traffic[0].messages).not.toContainEqual(expect.objectContaining({ type: 'edit' }))
      expect(traffic[0].messages).not.toContainEqual(expect.objectContaining({ type: 'directory' }))
      expect(traffic[1].messages).toContainEqual(expect.objectContaining({ type: 'edit' }))
      expect(notebook.events).toHaveLength(2)
    } finally {
      await Promise.all([studentContext.close(), staffContext.close()])
    }
  },
)
