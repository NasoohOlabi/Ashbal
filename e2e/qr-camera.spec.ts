import { expect, test, type Locator, type Page } from '@playwright/test'
import jsQR from 'jsqr'
import { create } from 'qrcode'
import { z } from 'zod'
import type { StationCompetition } from '../shared/stationCompetition'
import { courseId, mockSyntheticNotebook } from './syntheticNotebook'

const qrPayload = `ABQ1.${'A'.repeat(22)}`
const alternateQrPayload = `ABQ1.${'B'.repeat(21)}A`
const autoApprovalQrPayload = `ABQ1.${'C'.repeat(21)}A`
const sessionId = 'synthetic-qr-session'
// It is December 3 in the browser and already December 4 in Damascus.
const stationTime = new Date('2026-12-03T22:30:00.000Z')
const stationDate = '2026-12-04'
const stationAttendancePath = `/?page=app&tab=attendance&course=${courseId}&date=${stationDate}`
const mountedTest = test.extend({ timezoneId: 'UTC' })
const scanBodySchema = z.object({ sequence: z.number(), qr: z.string() })
const mountedScanSchema = scanBodySchema.extend({
  date: z.iso.date(),
  pairingId: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
})
const stationCreationSchema = z.object({
  mode: z.literal('mounted'),
  name: z.string().optional(),
  courseId: z.literal(courseId),
  date: z.literal(stationDate),
})
const stationActionSchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('rename'), name: z.string() }),
  z.object({ action: z.literal('set_enabled'), enabled: z.boolean(), date: z.string().optional() }),
  z.object({ action: z.literal('set_auto_approve'), autoApprove: z.boolean() }),
  z.object({ action: z.literal('new_code') }),
  z.object({ action: z.literal('get_link') }),
  z.object({ action: z.literal('rotate_link') }),
])
const reviewDecisionSchema = z.object({
  decision: z.enum(['approve', 'reject']),
  target: z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('record'), id: z.string() }),
    z.object({ kind: z.literal('all'), through: z.string() }),
  ]),
})
const stationStatus = {
  courseName: 'Synthetic course',
  date: stationDate,
  expiresAt: '2099-01-01T00:00:00.000Z',
  nextSequence: 1,
}

type MountedStation = {
  sessionId: string
  name: string
  enabled: boolean
  autoApprove: boolean
  paired: boolean
  ended: boolean
  expiresAt: string
  pairingCode: string
  magicCode: string
  deviceRevision: number
  nextSequence: number
  activity: StationActivity[]
  pending: PendingAttendance[]
}

type StationActivity = {
  id: string
  at: string
  date: string
  kind:
    | 'connected'
    | 'enabled'
    | 'disabled'
    | 'pending'
    | 'approved'
    | 'saved'
    | 'rejected'
    | 'link_rotated'
    | 'deleted'
  autoApproved?: true
  studentName: string | null
}

type PendingAttendance = Pick<StationActivity, 'id' | 'at' | 'date'> & { studentName: string }

function stationSummary({
  sessionId,
  name,
  enabled,
  autoApprove,
  paired,
  ended,
  expiresAt,
}: MountedStation) {
  return { sessionId, name, enabled, autoApprove, paired, ended, expiresAt }
}

function stationPairingId({ sessionId, deviceRevision }: MountedStation) {
  return `${sessionId}-${deviceRevision}`.padEnd(43, '0')
}

function mockMountedStations({ interruptFirstScan = false } = {}) {
  type ScanOutcome = 'submitted' | 'already_present' | 'ask_staff'
  const stations: MountedStation[] = []
  const reviewDecisions: z.infer<typeof reviewDecisionSchema>[] = []
  const scanAttempts: z.infer<typeof mountedScanSchema>[] = []
  const sessionsPath = '/api/attendance/qr/sessions'
  let scanOutcome: ScanOutcome = 'submitted'
  const lastAccepted = new Map<
    MountedStation,
    { scan: z.infer<typeof mountedScanSchema>; outcome: ScanOutcome | 'saved' }
  >()
  let scanFailure: 'unavailable' | 'lost-response' | null = interruptFirstScan
    ? 'unavailable'
    : null
  let latestActivityId = 0
  let nextMagicNumber = 0
  const newMagicCode = () => String(++nextMagicNumber).padStart(43, 'M')
  function record(
    station: MountedStation,
    kind: StationActivity['kind'],
    studentName: string | null = null,
  ) {
    const entry: StationActivity = {
      id: String(++latestActivityId),
      at: new Date(stationTime.getTime() + latestActivityId * 60_000).toISOString(),
      date: stationStatus.date,
      kind,
      studentName,
    }
    station.activity.unshift(entry)
    return entry
  }
  function submit(station: MountedStation, studentName: string) {
    const { id, at, date } = record(station, 'pending', studentName)
    const entry = { id, at, date, studentName }
    station.pending.unshift(entry)
    return entry
  }
  function findStation(url: string) {
    const id = new URL(url).pathname.split('/').at(-2)
    return stations.find((station) => station.sessionId === id)
  }
  return {
    stations,
    reviewDecisions,
    scanAttempts,
    submit,
    setScanOutcome(outcome: ScanOutcome) {
      scanOutcome = outcome
    },
    async installStaff(page: Page) {
      await page.clock.install({ time: stationTime })
      await page.route(
        (url) => url.pathname === sessionsPath,
        (route) => {
          if (route.request().method() === 'GET') {
            return route.fulfill({ json: { stations: stations.map(stationSummary) } })
          }
          const { name } = stationCreationSchema.parse(route.request().postDataJSON())
          const number = stations.length + 2
          const station: MountedStation = {
            sessionId: `${sessionId}-${number}`,
            name: name ?? `Station ${stations.length + 1}`,
            enabled: true,
            autoApprove: false,
            paired: false,
            ended: false,
            expiresAt: stationStatus.expiresAt,
            pairingCode: `AS3FG5JK7${number}`,
            magicCode: newMagicCode(),
            deviceRevision: 0,
            nextSequence: 1,
            activity: [],
            pending: [],
          }
          stations.push(station)
          return route.fulfill({
            json: {
              ...stationSummary(station),
              pairingCode: station.pairingCode,
              pairingExpiresAt: stationStatus.expiresAt,
              magicCode: station.magicCode,
            },
          })
        },
      )
      await page.route(`**${sessionsPath}/*/station`, (route) => {
        const station = findStation(route.request().url())
        if (!station || station.ended) return route.fulfill({ status: 410, json: {} })
        const action = stationActionSchema.parse(route.request().postDataJSON())
        if (action.action === 'rename') station.name = action.name
        if (action.action === 'set_enabled') {
          if (action.enabled) expect(action.date).toBe(stationDate)
          station.enabled = action.enabled
          record(station, action.enabled ? 'enabled' : 'disabled')
        }
        if (action.action === 'set_auto_approve') station.autoApprove = action.autoApprove
        if (action.action === 'rotate_link') {
          station.magicCode = newMagicCode()
          station.deviceRevision += 1
          station.paired = false
          record(station, 'link_rotated')
        }
        if (action.action === 'get_link' || action.action === 'rotate_link')
          return route.fulfill({
            json: { ...stationSummary(station), magicCode: station.magicCode },
          })
        if (action.action === 'new_code') {
          return route.fulfill({
            json: {
              ...stationSummary(station),
              pairingCode: station.pairingCode,
              pairingExpiresAt: stationStatus.expiresAt,
            },
          })
        }
        return route.fulfill({ json: stationSummary(station) })
      })
      await page.route(`**${sessionsPath}/*/end`, (route) => {
        expect(route.request().method()).toBe('POST')
        const station = findStation(route.request().url())
        if (!station) return route.fulfill({ status: 404, json: {} })
        station.ended = true
        station.enabled = false
        station.paired = false
        record(station, 'deleted')
        return route.fulfill({ json: { ended: true } })
      })
      await page.route(
        (url) => url.pathname.startsWith(sessionsPath) && url.pathname.endsWith('/activity'),
        (route) => {
          expect(route.request().method()).toBe('GET')
          const url = new URL(route.request().url())
          const station = findStation(url.href)
          if (!station) return route.fulfill({ status: 404, json: {} })
          const before = url.searchParams.get('before')
          const start =
            before === null ? 0 : station.activity.findIndex(({ id }) => id === before) + 1
          const entries = station.activity.slice(start, start + 2)
          const nextBefore =
            start + entries.length < station.activity.length ? entries.at(-1)?.id : null
          return route.fulfill({ json: { entries, nextBefore } })
        },
      )
      await page.route(
        (url) => url.pathname.startsWith(sessionsPath) && url.pathname.endsWith('/review'),
        (route) => {
          const url = new URL(route.request().url())
          const station = findStation(url.href)
          if (!station) return route.fulfill({ status: 404, json: {} })
          if (route.request().method() === 'GET') {
            const before = url.searchParams.get('before')
            const eligible = station.pending.filter(
              ({ id }) => !before || Number(id) < Number(before),
            )
            const entries = eligible.slice(0, 2)
            return route.fulfill({
              json: {
                entries,
                nextBefore: eligible.length > 2 ? entries.at(-1)?.id : null,
                through: station.pending[0]?.id ?? null,
                pendingCount: station.pending.length,
              },
            })
          }
          expect(route.request().method()).toBe('POST')
          const review = reviewDecisionSchema.parse(route.request().postDataJSON())
          reviewDecisions.push(review)
          const { decision, target } = review
          const resolved = station.pending.filter(({ id }) =>
            target.kind === 'record' ? id === target.id : Number(id) <= Number(target.through),
          )
          station.pending = station.pending.filter((entry) => !resolved.includes(entry))
          for (const { studentName } of resolved)
            record(station, decision === 'approve' ? 'approved' : 'rejected', studentName)
          return route.fulfill({
            json: {
              approved: decision === 'approve' ? resolved.length : 0,
              rejected: decision === 'reject' ? resolved.length : 0,
              skipped: 0,
            },
          })
        },
      )
    },
    async installDevice(page: Page, stationUrl: URL) {
      let connected: { station: MountedStation; revision: number } | undefined
      const attempts: string[] = []
      function currentStation() {
        return connected &&
          !connected.station.ended &&
          connected.station.deviceRevision === connected.revision
          ? connected.station
          : undefined
      }
      function deviceStatus(station: MountedStation) {
        return {
          ...stationStatus,
          enabled: station.enabled,
          name: station.name,
          nextSequence: station.nextSequence,
          pairingId: stationPairingId(station),
        }
      }
      await page.route('**/attendance-station/status', (route) => {
        const station = currentStation()
        return route.fulfill(
          station ? { json: deviceStatus(station) } : { status: connected ? 410 : 401, json: {} },
        )
      })
      await page.route('**/attendance-station/pair', (route) => {
        expect(route.request().method()).toBe('POST')
        expect(route.request().url()).toBe(new URL('/attendance-station/pair', stationUrl).href)
        const { code } = z.object({ code: z.string() }).parse(route.request().postDataJSON())
        attempts.push(code)
        const station = stations.find(
          (entry) =>
            !entry.ended &&
            (entry.magicCode === code ||
              (entry.pairingCode === code && !entry.paired && entry.enabled)),
        )
        if (!station) return route.fulfill({ status: 410, json: {} })
        if (currentStation() !== station) {
          station.deviceRevision += 1
          record(station, 'connected')
        }
        station.paired = true
        connected = { station, revision: station.deviceRevision }
        return route.fulfill({ json: deviceStatus(station) })
      })
      await page.route('**/attendance-station/scan', (route) => {
        const station = currentStation()
        if (!station) return route.fulfill({ status: connected ? 410 : 401, json: {} })
        if (!station.enabled) return route.fulfill({ status: 423, json: {} })
        const scan = mountedScanSchema.parse(route.request().postDataJSON())
        const { sequence, qr, date, pairingId } = scan
        scanAttempts.push(scan)
        expect(date).toBe(stationStatus.date)
        expect(pairingId).toBe(stationPairingId(station))
        const previous = lastAccepted.get(station)
        if (sequence === previous?.scan.sequence) {
          expect(scan).toEqual(previous.scan)
          return route.fulfill({ json: { outcome: previous.outcome } })
        }
        const studentName = {
          [qrPayload]: 'Omar',
          [alternateQrPayload]: 'Amal',
          [autoApprovalQrPayload]: 'Bilal',
        }[qr]
        if (!studentName) throw new Error('Unexpected synthetic QR payload')
        expect(sequence).toBe(station.nextSequence)
        if (scanFailure === 'unavailable') {
          scanFailure = 'lost-response'
          return route.fulfill({ status: 503, json: {} })
        }
        station.nextSequence += 1
        const outcome = scanOutcome === 'submitted' && station.autoApprove ? 'saved' : scanOutcome
        if (outcome === 'submitted') submit(station, studentName)
        if (outcome === 'saved') record(station, 'saved', studentName).autoApproved = true
        lastAccepted.set(station, { scan, outcome })
        if (scanFailure === 'lost-response') {
          scanFailure = null
          return route.abort('failed')
        }
        return route.fulfill({ json: { outcome } })
      })
      return attempts
    },
  }
}

function syntheticQrPattern(text: string) {
  const code = create(text, { errorCorrectionLevel: 'M' })
  return { size: code.modules.size, modules: Array.from(code.modules.data) }
}

async function installSyntheticCamera(page: Page, vibrate: 'record' | 'missing') {
  await page.addInitScript(
    ({ pattern, alternate, autoApproval, vibrate }) => {
      const pulses: string[] = []
      const originalStart = OscillatorNode.prototype.start
      OscillatorNode.prototype.start = function (...args) {
        document.body.dataset.qrSounds = String(Number(document.body.dataset.qrSounds ?? 0) + 1)
        return originalStart.apply(this, args)
      }
      Object.defineProperty(navigator, 'vibrate', {
        configurable: true,
        value:
          vibrate === 'record'
            ? (duration: number | number[]) => {
                pulses.push(Array.isArray(duration) ? duration.join('-') : String(duration))
                document.body.dataset.qrPulses = pulses.join(',')
                return true
              }
            : undefined,
      })
      const margin = 4
      const scale = 8
      const span = pattern.size + margin * 2
      Object.defineProperty(navigator.mediaDevices, 'getUserMedia', {
        configurable: true,
        value: async ({ video }: MediaStreamConstraints) => {
          const preference = typeof video === 'object' && video.facingMode
          const facingMode =
            typeof preference === 'object' && 'ideal' in preference ? preference.ideal : undefined
          const canvas = document.createElement('canvas')
          canvas.width = span * scale
          canvas.height = span * scale
          const context = canvas.getContext('2d')
          const stream = canvas.captureStream(20)
          const [track] = stream.getVideoTracks()
          if (!track) throw new Error('Synthetic camera has no video track')
          const paint = () => {
            if (!context || track.readyState !== 'live') return
            context.fillStyle = '#ffffff'
            context.fillRect(0, 0, canvas.width, canvas.height)
            const frame = document.body.dataset.qrFrame
            const card =
              frame === 'alternate' ? alternate : frame === 'auto' ? autoApproval : pattern
            if (frame !== 'clear') {
              context.fillStyle = '#000000'
              for (let row = 0; row < card.size; row += 1) {
                for (let col = 0; col < card.size; col += 1) {
                  if (!card.modules[row * card.size + col]) continue
                  context.fillRect((col + margin) * scale, (row + margin) * scale, scale, scale)
                }
              }
            }
            window.requestAnimationFrame(paint)
          }
          paint()
          Object.defineProperties(track, {
            label: {
              value: facingMode === 'user' ? 'Synthetic front camera' : 'Synthetic rear camera',
            },
            getSettings: { value: () => ({ facingMode }) },
          })
          return stream
        },
      })
    },
    {
      pattern: syntheticQrPattern(qrPayload),
      alternate: syntheticQrPattern(alternateQrPayload),
      autoApproval: syntheticQrPattern(autoApprovalQrPayload),
      vibrate,
    },
  )
}

function mockQrSession(page: Page, studentName = 'Omar') {
  const scans: { sequence: number; qr: string }[] = []
  const starts: unknown[] = []
  const ends: string[] = []
  let outcome: 'saved' | 'already_present' | 'ask_staff' | 'fail' = 'saved'
  let nextSequence = 1
  const expiresAt = '2099-01-01T00:00:00.000Z'
  return {
    scans,
    starts,
    ends,
    setOutcome(next: typeof outcome) {
      outcome = next
    },
    async install() {
      await page.route('**/api/attendance/qr/**', (route) => {
        const { pathname } = new URL(route.request().url())
        if (route.request().method() === 'POST' && pathname === '/api/attendance/qr/sessions') {
          starts.push(route.request().postDataJSON())
          return route.fulfill({ json: { sessionId, expiresAt } })
        }
        if (pathname === `/api/attendance/qr/sessions/${sessionId}`) {
          return route.fulfill({
            json: {
              courseName: 'Synthetic course',
              date: '2026-12-01',
              expiresAt,
              nextSequence,
            },
          })
        }
        if (pathname === `/api/attendance/qr/sessions/${sessionId}/scan`) {
          const body = scanBodySchema.parse(route.request().postDataJSON())
          scans.push(body)
          if (outcome === 'fail') return route.fulfill({ status: 503, json: {} })
          nextSequence = body.sequence + 1
          return route.fulfill({
            json: { outcome, studentName: outcome === 'ask_staff' ? undefined : studentName },
          })
        }
        if (pathname === `/api/attendance/qr/sessions/${sessionId}/end`) {
          ends.push(sessionId)
          return route.fulfill({ json: {} })
        }
        return route.fallback()
      })
    },
  }
}

test('handheld QR confirms the historical date before starting a session', async ({ page }) => {
  const date = '2026-01-01'
  await page.clock.setFixedTime(stationTime)
  await mockSyntheticNotebook(page)
  await installSyntheticCamera(page, 'missing')
  const qr = mockQrSession(page)
  await qr.install()
  await page.goto(`/?page=app&tab=attendance&course=${courseId}&date=${date}`)
  await page.getByRole('link', { name: 'QR', exact: true }).click()
  const start = page.getByRole('button', { name: 'Scanner', exact: true })
  const dialog = page.getByRole('alertdialog', { name: 'Confirm attendance date' })
  await start.click()
  await expect(dialog.locator('time')).toHaveAttribute('datetime', date)
  await dialog.getByRole('button', { name: 'Cancel', exact: true }).click()
  await expect(start).toBeVisible()
  await expect(page.getByRole('region', { name: 'Stations', exact: true })).toBeVisible()
  expect(qr.starts).toHaveLength(0)

  await start.click()
  await dialog.getByRole('button', { name: 'Record for this date', exact: true }).click()
  await expect.poll(() => qr.scans).toHaveLength(1)
  expect(qr.starts).toEqual([{ mode: 'handheld', date, courseId }])

  await page.clock.setFixedTime(new Date(stationTime.getTime() + 86_400_000))
  await removeCard(page, page.locator('.qr-scanner [role="status"]'))
  await showCard(page)
  const resume = page.getByRole('button', { name: 'Start camera', exact: true })
  await expect(resume).toBeVisible()
  expect(qr.scans).toHaveLength(1)
  await resume.click()
  await expect(dialog.locator('time')).toHaveAttribute('datetime', date)
  await dialog.getByRole('button', { name: 'Cancel', exact: true }).click()
})

async function startHandheldScan(page: Page, administrator = false, ar = false) {
  await page.goto(`/?page=app&tab=attendance&course=${courseId}`)
  await page.getByRole('link', { name: 'QR', exact: true }).click()
  const scanner = ar ? 'الماسح' : 'Scanner'
  const start = ar ? 'بدء المسح' : 'Start scanning'
  await page.getByRole('button', { name: administrator ? scanner : start, exact: true }).click()
  return page.locator('.qr-scanner [role="status"]')
}

async function removeCard(page: Page, status: Locator) {
  await page.locator('body').evaluate((body) => {
    body.dataset.qrFrame = 'clear'
  })
  await expect(status).toBeEmpty({ timeout: 10_000 })
}

async function showCard(page: Page) {
  await page.locator('body').evaluate((body) => {
    delete body.dataset.qrFrame
  })
}

async function decodeDisplayedQr(page: Page, qr: Locator) {
  await qr.evaluate((element) => element.scrollIntoView({ block: 'center', behavior: 'instant' }))
  await expect(qr).toBeInViewport({ ratio: 1 })
  const png = await qr.screenshot({ scale: 'css' })
  const { pixels, width, height } = await page.evaluate(
    async (dataUrl) => {
      const image = new Image()
      image.src = dataUrl
      await image.decode()
      const canvas = document.createElement('canvas')
      canvas.width = image.naturalWidth
      canvas.height = image.naturalHeight
      const context = canvas.getContext('2d')
      if (!context) throw new Error('QR decoding requires a canvas context')
      context.drawImage(image, 0, 0)
      const { data, width, height } = context.getImageData(0, 0, canvas.width, canvas.height)
      return { pixels: Array.from(data), width, height }
    },
    `data:image/png;base64,${png.toString('base64')}`,
  )
  return jsQR(new Uint8ClampedArray(pixels), width, height)?.data
}

test(
  'reopens the mounted station shell offline and bypasses station API routes',
  { tag: '@offline' },
  async ({ page, context }) => {
    await page.goto('/')
    await page.evaluate(() => navigator.serviceWorker.ready)
    await context.setOffline(true)

    const navigation = await page.goto('/attendance-station')
    expect(navigation?.fromServiceWorker()).toBe(true)
    await expect(page.getByRole('heading', { name: 'Self check-in', exact: true })).toBeVisible()

    const requestsFailed = await page.evaluate(async () =>
      Promise.all(
        [
          fetch('/attendance-station/status'),
          fetch('/attendance-station/pair', { method: 'POST' }),
          fetch('/attendance-station/scan', { method: 'POST' }),
          fetch('/attendance-station/progress'),
        ].map((request) =>
          request.then(
            () => false,
            () => true,
          ),
        ),
      ),
    )
    expect(requestsFailed).toEqual([true, true, true, true])
    for (const path of ['?page=app', '/status', '/pair', '/scan', '/progress']) {
      await expect(page.goto(`/attendance-station${path}`)).rejects.toThrow()
    }
  },
)

mountedTest(
  'keeps mounted scans across an offline reload and retries delivery without duplicates',
  { tag: '@offline' },
  async ({ page, context, browser }) => {
    const mounted = mockMountedStations({ interruptFirstScan: true })
    // Staff must not warm the scanner's cache or install a worker on its behalf.
    const staff = await browser.newPage({ timezoneId: 'UTC' })
    await staff.addInitScript(() => localStorage.setItem('halaqa-language-preference', 'en'))
    await mockSyntheticNotebook(staff, { role: 'administrator' })
    await mounted.installStaff(staff)
    await staff.goto(stationAttendancePath)
    await staff.getByRole('link', { name: 'QR', exact: true }).click()
    const stations = staff.getByRole('region', { name: 'Stations', exact: true })
    await stations.getByRole('button', { name: 'Add station', exact: true }).click()
    await expect(stations.getByRole('listitem')).toHaveCount(1)
    const [station] = mounted.stations
    await mounted.installDevice(page, new URL('/attendance-station', staff.url()))
    await staff.close()
    await installSyntheticCamera(page, 'missing')

    await page.goto('/attendance-station')
    await page.getByRole('textbox', { name: 'Setup code' }).fill(station.pairingCode)
    await page.getByRole('button', { name: 'Pair device', exact: true }).click()
    const startCamera = page.getByRole('button', { name: 'Start camera', exact: true })
    await expect(startCamera).toBeVisible()
    await page.evaluate(() => navigator.serviceWorker.ready)
    expect(await page.evaluate(() => navigator.serviceWorker.controller === null)).toBe(true)
    await context.setOffline(true)
    await startCamera.click()
    const status = page.getByRole('status')
    await expect(status).toHaveText('Saved on this device. Waiting to send.')
    await expect(page.locator('.qr-camera-feedback')).toHaveCount(0)
    await expect(page.locator('body')).not.toHaveAttribute('data-qr-sounds')
    await expect(page.getByText('1 scan waiting to send', { exact: true })).toBeVisible()
    await page.locator('body').evaluate((body) => {
      body.dataset.qrFrame = 'alternate'
    })
    const waiting = page.getByText('2 scans waiting to send', { exact: true })
    await expect(waiting).toBeVisible()

    // Simulate an upgrade with retired local sharing data alongside unsent scans.
    await page.evaluate(async () => {
      localStorage.setItem('ashbal-peer-grant', 'old')
      localStorage.setItem('ashbal-peer-grant:old', 'old')
      for (const name of ['ashbal-peer-identities', 'ashbal-peer-journal']) {
        await new Promise<void>((resolve, reject) => {
          const request = indexedDB.open(name)
          request.onerror = () => reject(request.error)
          request.onsuccess = () => {
            request.result.close()
            resolve()
          }
        })
      }
    })
    const navigation = await page.reload()
    expect(navigation?.fromServiceWorker()).toBe(true)
    await expect(waiting).toBeVisible()
    await expect
      .poll(() =>
        page.evaluate(async () => {
          const databases = await indexedDB.databases()
          return [...Object.keys(localStorage), ...databases.map(({ name }) => name)].filter(
            (key) => key?.startsWith('ashbal-peer-'),
          )
        }),
      )
      .toEqual([])
    expect(station.pending).toEqual([])
    expect(mounted.scanAttempts).toEqual([])

    const scope = { date: stationStatus.date, pairingId: stationPairingId(station) }
    const first = { ...scope, qr: qrPayload, sequence: 1 }
    const second = { ...scope, qr: alternateQrPayload, sequence: 2 }
    const [unavailable] = await Promise.all([
      page.waitForResponse(
        (response) =>
          response.url().endsWith('/attendance-station/scan') && response.status() === 503,
      ),
      context.setOffline(false),
    ])
    expect(unavailable.request().postDataJSON()).toEqual(first)
    await expect(status).toHaveText('Submitted for review', { timeout: 12_000 })
    await expect(page.locator('body')).not.toHaveAttribute('data-qr-sounds')
    await expect(page.getByText(/scans? waiting to send$/)).toHaveCount(0)
    expect(mounted.scanAttempts).toEqual([first, first, first, second])
    expect(station.pending.map(({ studentName }) => studentName)).toEqual(['Amal', 'Omar'])
  },
)

for (const language of ['en', 'ar']) {
  mountedTest(`shows fresh paired station progress in ${language}`, async ({ page }, testInfo) => {
    const ar = language === 'ar'
    const theme = ar ? 'dark' : 'light'
    await page.emulateMedia({ colorScheme: theme })
    if (testInfo.project.name === 'mobile') await page.setViewportSize({ width: 320, height: 720 })
    await page.addInitScript((value) => {
      localStorage.setItem('halaqa-language-preference', value)
      localStorage.setItem('halaqa-theme', 'system')
      // iOS Safari 17.2 supports the installed station without AbortSignal.any.
      Object.defineProperty(AbortSignal, 'any', { configurable: true, value: undefined })
    }, language)
    await page.clock.install({ time: stationTime })
    await installSyntheticCamera(page, 'missing')
    let paired = false
    let enabled = true
    const status = () => ({ ...stationStatus, pairingId: 'A'.repeat(43), enabled })
    await page.route('**/attendance-station/status', (route) =>
      route.fulfill(paired ? { json: status() } : { status: 401, json: {} }),
    )
    await page.route('**/attendance-station/pair', (route) => {
      paired = true
      return route.fulfill({ json: status() })
    })
    await page.route('**/attendance-station/scan', (route) =>
      route.fulfill({ json: { outcome: 'submitted' } }),
    )
    let progressRequests = 0
    const currentName = ar
      ? 'محطة المدخل الجانبي للقاعة الرئيسية'
      : 'Main hall side entrance station'
    const secondName = ar ? 'محطة باب الحديقة' : 'Garden gate station'
    const archivedName = ar ? 'محطة الباب القديم' : 'Old gate station'
    const competition: StationCompetition = {
      today: stationDate,
      yesterday: '2026-12-03',
      stations: [
        {
          name: currentName,
          active: true,
          current: true,
          today: 12,
          yesterday: 8,
          total: 20,
          todayRank: 1,
          yesterdayRank: 2,
          totalRank: 2,
        },
        {
          name: secondName,
          active: true,
          today: 9,
          yesterday: 4,
          total: 13,
          todayRank: 2,
          yesterdayRank: 3,
          totalRank: 3,
        },
        {
          name: ar ? 'محطة الساحة' : 'Courtyard station',
          active: true,
          today: 3,
          yesterday: 0,
          total: 3,
          todayRank: 3,
          yesterdayRank: null,
          totalRank: 4,
        },
        {
          name: archivedName,
          active: false,
          today: 0,
          yesterday: 11,
          total: 22,
          todayRank: null,
          yesterdayRank: 1,
          totalRank: 1,
        },
      ],
    }
    let progress: {
      today: number
      yesterday: number
      rank: number | null
      rankedStations: number
      competition?: StationCompetition
    } = { today: 12, yesterday: 8, rank: 1, rankedStations: 3, competition }
    await page.route('**/attendance-station/progress', (route) => {
      expect(route.request().method()).toBe('GET')
      progressRequests += 1
      return progressRequests === 1
        ? route.abort('internetdisconnected')
        : route.fulfill({ json: progress })
    })

    await page.goto('/attendance-station')
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme)
    const label = ar ? 'تقدّم المحطة' : 'Station progress'
    const trigger = page.getByRole('button', { name: label, exact: true })
    await expect(trigger).toHaveCount(0)
    await page.getByRole('textbox', { name: ar ? 'رمز الإعداد' : 'Setup code' }).fill('AS3FG5JK72')
    await page.getByRole('button', { name: ar ? 'ربط الجهاز' : 'Pair device' }).click()
    await expect(trigger).toHaveAttribute('title', label)
    expect(await trigger.boundingBox()).toMatchObject({ width: 44, height: 44 })
    expect(progressRequests).toBe(0)

    await page.locator('body').evaluate((body) => {
      body.dataset.qrFrame = 'clear'
    })
    await page.getByRole('button', { name: ar ? 'تشغيل الكاميرا' : 'Start camera' }).click()
    const video = page.locator('.qr-camera video')
    await expect(video).toHaveClass('qr-camera-mirrored')
    const streamId = () =>
      video.evaluate((element) => {
        if (element instanceof HTMLVideoElement && element.srcObject instanceof MediaStream) {
          return element.srcObject.id
        }
      })
    const stream = await streamId()
    expect(stream).toBeTruthy()

    await trigger.click()
    const dialog = page.getByRole('dialog', { name: label })
    const close = dialog.getByRole('button', { name: ar ? 'إغلاق' : 'Close', exact: true })
    await expect(dialog.getByRole('alert')).toBeVisible()
    await dialog.getByRole('button', { name: ar ? 'إعادة المحاولة' : 'Retry' }).click()
    await expect(dialog.getByText(ar ? 'المركز الأول اليوم' : 'First place today')).toBeVisible()
    await expect(dialog.getByText(ar ? 'الترتيب ١ من ٣' : 'Rank 1 of 3')).toBeVisible()
    await expect(dialog.locator('dl')).toHaveText(ar ? 'اليوم١٢أمس٨' : 'Today12Yesterday8')
    const chart = dialog.getByRole('region', {
      name: ar ? 'منافسة المحطات' : 'Station competition',
    })
    const current = chart.locator('li[data-current="true"]')
    const currentLabel = ar ? 'هذه المحطة' : 'This station'
    const today = chart.getByRole('button', { name: ar ? 'اليوم' : 'Today', exact: true })
    const yesterday = chart.getByRole('button', { name: ar ? 'أمس' : 'Yesterday', exact: true })
    const all = chart.getByRole('button', { name: ar ? 'الكل' : 'All', exact: true })
    const archived = chart.getByRole('listitem').filter({ hasText: archivedName })
    const expectNoOverflow = async () => {
      for (const element of [dialog, chart]) {
        expect(
          await element.evaluate(({ scrollWidth, clientWidth }) => scrollWidth - clientWidth),
        ).toBeLessThanOrEqual(0)
      }
    }
    await expect(chart).toBeVisible()
    await expect(today).toHaveAttribute('aria-pressed', 'true')
    await expect(chart.getByRole('listitem').first()).toHaveAttribute('data-current', 'true')
    await expect(current.getByText(currentName, { exact: true })).toBeVisible()
    await expect(current.getByText(currentLabel, { exact: true })).toBeVisible()
    await expect(current).toHaveAttribute('aria-label', new RegExp(currentLabel))
    await expect(chart.getByText(secondName, { exact: true })).toBeVisible()
    await expect(archived).toHaveCount(0)
    await expect(dialog).toBeInViewport({ ratio: 1 })
    await expectNoOverflow()
    await testInfo.attach(`station-progress-${language}`, {
      body: await page.screenshot({ scale: 'css', animations: 'disabled' }),
      contentType: 'image/png',
    })
    const alternateTheme = ar ? 'light' : 'dark'
    await page.emulateMedia({ colorScheme: alternateTheme })
    await expect(page.locator('html')).toHaveAttribute('data-theme', alternateTheme)
    await expect(current.getByText(currentLabel, { exact: true })).toBeVisible()
    await expectNoOverflow()
    await testInfo.attach(`station-progress-${language}-${alternateTheme}`, {
      body: await page.screenshot({ scale: 'css', animations: 'disabled' }),
      contentType: 'image/png',
    })
    await yesterday.click()
    await expect(yesterday).toHaveAttribute('aria-pressed', 'true')
    await expect(chart.getByRole('listitem').first()).toContainText(archivedName)
    await expect(archived.getByText(ar ? 'محذوفة' : 'Archived', { exact: true })).toBeVisible()
    await expect(current.getByText(currentLabel, { exact: true })).toBeVisible()
    await expectNoOverflow()
    await all.click()
    await expect(all).toHaveAttribute('aria-pressed', 'true')
    await expect(chart.getByText(ar ? 'كل الجلسات' : 'All sessions', { exact: true })).toBeVisible()
    await expect(chart.getByRole('listitem')).toHaveCount(4)
    await expect(current.getByText(currentLabel, { exact: true })).toBeVisible()
    await expectNoOverflow()
    await today.click()
    await expect(today).toHaveAttribute('aria-pressed', 'true')
    await expect(archived).toHaveCount(0)

    const scanned = page.waitForRequest('**/attendance-station/scan')
    await showCard(page)
    expect((await scanned).postDataJSON()).toMatchObject({ qr: qrPayload })
    await close.click()
    await expect(dialog).toHaveCount(0)
    expect(await streamId()).toBe(stream)

    enabled = false
    progress = { today: 1, yesterday: 12, rank: 1, rankedStations: 1 }
    await page.clock.fastForward(15000)
    await expect(page.getByText(ar ? 'المحطة متوقفة مؤقتًا' : 'Station paused')).toBeVisible()
    await trigger.click()
    await expect(dialog.getByText(ar ? 'الترتيب ١ من ١' : 'Rank 1 of 1')).toBeVisible()
    await expect(chart).toHaveCount(0)
    await close.click()

    progress = {
      today: 0,
      yesterday: 12,
      rank: null,
      rankedStations: 2,
      competition: { ...competition, stations: [] },
    }
    await page.reload()
    await expect(page.getByText(ar ? 'المحطة متوقفة مؤقتًا' : 'Station paused')).toBeVisible()
    await trigger.click()
    await expect(
      dialog.getByText(
        ar
          ? 'يظهر الترتيب بعد اعتماد أول حضور اليوم.'
          : 'Your rank appears after your first approval today.',
      ),
    ).toBeVisible()
    await expect(chart).toHaveCount(0)
    expect(progressRequests).toBe(4)
  })
}

for (const language of ['en', 'ar']) {
  mountedTest(
    `reuses a station link and reviews station activity in ${language}`,
    { tag: '@landscape' },
    async ({ page, browser }, testInfo) => {
      test.setTimeout(60_000)
      const ar = language === 'ar'
      const mobile = testInfo.project.name !== 'chromium'
      const mounted = mockMountedStations()
      const firstName = ar ? 'المدخل الرئيسي' : 'Main door'
      const secondName = ar ? 'المدخل الجانبي' : 'Side door'
      await mockSyntheticNotebook(page, { role: 'administrator' })
      await mounted.installStaff(page)
      if (testInfo.project.name === 'mobile')
        await page.setViewportSize({ width: 320, height: 720 })
      const setTestLanguage = (value: string) => {
        localStorage.setItem('halaqa-language-preference', value)
      }
      await page.addInitScript(setTestLanguage, language)
      await page.addInitScript(() => {
        Object.defineProperty(navigator.clipboard, 'writeText', {
          value: async (value: string) => {
            if (document.body.dataset.clipboard === 'denied') throw new Error('Clipboard denied')
            document.body.dataset.clipboard = value
          },
        })
      })
      async function openStations() {
        await page.goto(stationAttendancePath)
        await page.getByRole('link', { name: 'QR', exact: true }).click()
      }
      await openStations()
      const panel = page.getByRole('region', { name: ar ? 'المحطات' : 'Stations', exact: true })
      const rows = panel.getByRole('listitem')
      const add = panel.getByRole('button', {
        name: ar ? 'إضافة محطة' : 'Add station',
        exact: true,
      })
      const rename = async (row: Locator, name: string) => {
        await row
          .getByRole('button', { name: ar ? 'إعادة تسمية المحطة' : 'Rename station', exact: true })
          .click()
        await row.getByRole('textbox', { name: ar ? 'اسم المحطة' : 'Station name' }).fill(name)
        await row.getByRole('button', { name: ar ? 'حفظ الاسم' : 'Save name', exact: true }).click()
      }
      await add.click()
      await expect(rows).toHaveCount(1)
      await rename(rows.first(), firstName)
      const firstRow = panel.getByRole('listitem', { name: firstName, exact: true })
      await add.click()
      await expect(rows).toHaveCount(2)
      await rename(rows.filter({ hasNotText: firstName }), secondName)
      const secondRow = panel.getByRole('listitem', { name: secondName, exact: true })
      const deleteLabel = ar ? 'حذف المحطة' : 'Delete station'
      const deleteStation = secondRow.getByRole('button', { name: deleteLabel, exact: true })
      const linkLabel = ar ? 'رابط المحطة' : 'Station link'
      const linkButton = firstRow.getByRole('button', { name: linkLabel, exact: true })
      const activityLabel = ar ? 'نشاط المحطة' : 'Station activity'
      const activityButton = firstRow.getByRole('button', { name: activityLabel, exact: true })
      const autoApproveLabel = ar ? 'اعتماد المسح تلقائيًا' : 'Auto-approve scans'
      const autoApprove = (row: Locator) =>
        row.getByRole('switch', { name: autoApproveLabel, exact: true })
      for (const [control, name] of [
        [deleteStation, deleteLabel],
        [linkButton, linkLabel],
        [activityButton, activityLabel],
        [autoApprove(firstRow), autoApproveLabel],
      ] as const) {
        await expect(control).toHaveAttribute('title', name)
        const bounds = await control.boundingBox()
        expect(bounds?.width).toBeGreaterThanOrEqual(44)
        expect(bounds?.height).toBeGreaterThanOrEqual(44)
      }
      await testInfo.attach(`station-controls-${language}`, {
        body: await firstRow.screenshot({ scale: 'css', animations: 'disabled' }),
        contentType: 'image/png',
      })
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
        await page.evaluate(() => window.innerWidth),
      )

      const stationUrl = new URL('/attendance-station', page.url())
      const [first, second] = mounted.stations
      const originalMagicCode = first.magicCode
      const magicLink = `${stationUrl.href}#station=${originalMagicCode}`
      const stationLinkQr = page.getByRole('img', {
        name: ar ? 'رمز QR لرابط المحطة' : 'Station link QR',
        exact: true,
      })
      const copyLink = page.getByRole('button', {
        name: ar ? 'نسخ رابط المحطة' : 'Copy station link',
        exact: true,
      })
      await linkButton.click()
      expect(await decodeDisplayedQr(page, stationLinkQr)).toBe(magicLink)
      await copyLink.click()
      await expect(page.locator('body')).toHaveAttribute('data-clipboard', magicLink)
      await page.keyboard.press('Escape')
      await expect(stationLinkQr).toBeHidden()

      await secondRow
        .getByRole('button', { name: ar ? 'رمز إعداد جديد' : 'New setup QR', exact: true })
        .click()
      const legacyQr = secondRow.getByRole('img', {
        name: ar ? 'رمز QR لإعداد المحطة' : 'Station setup QR',
        exact: true,
      })
      const legacyLink = await decodeDisplayedQr(page, legacyQr)
      expect(legacyLink).toBe(`${stationUrl.href}#code=${second.pairingCode}`)

      const deviceOptions = {
        viewport: page.viewportSize() ?? undefined,
        isMobile: mobile,
        hasTouch: mobile,
        timezoneId: 'UTC',
      }
      const stationContext = await browser.newContext(deviceOptions)
      const secondContext = await browser.newContext(deviceOptions)
      const replacementContext = await browser.newContext(deviceOptions)
      try {
        const station = await stationContext.newPage()
        const secondStation = await secondContext.newPage()
        const replacement = await replacementContext.newPage()
        for (const device of [station, secondStation, replacement]) {
          await device.addInitScript(setTestLanguage, language)
          await device.clock.install({ time: stationTime })
        }
        await installSyntheticCamera(station, 'record')
        const attempts = await mounted.installDevice(station, stationUrl)
        const secondAttempts = await mounted.installDevice(secondStation, stationUrl)
        const replacementAttempts = await mounted.installDevice(replacement, stationUrl)

        const input = (device: Page) =>
          device.getByRole('textbox', { name: ar ? 'رمز الإعداد' : 'Setup code' })
        const pair = (device: Page) =>
          device.getByRole('button', { name: ar ? 'ربط الجهاز' : 'Pair device', exact: true })
        const cameraOptions = (device: Page) =>
          device.getByRole('group', { name: ar ? 'الكاميرا' : 'Camera', exact: true })
        const scanInstruction = station.getByRole('heading', {
          name: ar ? 'اعرض رمز البطاقة أمام الكاميرا' : 'Show your QR code',
          exact: true,
        })
        const startCamera = station.getByRole('button', {
          name: ar ? 'تشغيل الكاميرا' : 'Start camera',
          exact: true,
        })
        const stopCamera = station.getByRole('button', { name: ar ? 'إيقاف' : 'Stop', exact: true })
        const captureStation = async (device: Page, state: string) => {
          expect(
            await device.evaluate(() => document.documentElement.scrollWidth),
          ).toBeLessThanOrEqual(device.viewportSize()?.width ?? 0)
          await testInfo.attach(`mounted-station-${state}-${language}`, {
            body: await device.screenshot({ scale: 'css', animations: 'disabled' }),
            contentType: 'image/png',
          })
        }
        const connectStation = (device: Page) =>
          device.getByRole('button', { name: ar ? 'توصيل المحطة' : 'Connect station', exact: true })
        const connect = async (
          device: Page,
          link: string,
          { name, magicCode }: MountedStation,
          posts: string[],
        ) => {
          const previous = [...posts]
          await device.bringToFront()
          await device.goto(link)
          await expect(device).toHaveURL(stationUrl.href)
          await expect(connectStation(device)).toBeInViewport({ ratio: 1 })
          await expect(cameraOptions(device)).toHaveCount(0)
          expect(posts).toEqual(previous)
          await connectStation(device).click()
          await expect(device.getByText(name, { exact: true })).toBeVisible()
          await expect(device.getByText(stationStatus.courseName)).toBeVisible()
          await expect(device.getByText(stationDate, { exact: true })).toBeVisible()
          await expect(input(device)).toHaveCount(0)
          await expect(device.locator('video')).toHaveCount(0)
          expect(posts).toEqual([...previous, magicCode])
        }

        await secondStation.bringToFront()
        await secondStation.goto(stationUrl.href)
        await expect(input(secondStation)).toBeEmpty()
        await expect(
          secondStation.getByRole('heading', { name: ar ? 'الكاميرا متوقفة' : 'Camera off' }),
        ).toBeVisible()
        await expect(cameraOptions(secondStation)).toHaveCount(0)
        await expect(pair(secondStation)).toBeInViewport({ ratio: 1 })
        await captureStation(secondStation, 'setup')
        await input(secondStation).fill('WRONGCODE9')
        await pair(secondStation).click()
        await expect(
          secondStation.getByText(
            ar ? 'تعذر الاقتران. تحقق من الرمز.' : 'Pairing failed. Check the code.',
          ),
        ).toBeVisible()
        expect(secondAttempts).toEqual(['WRONGCODE9'])

        if (!legacyLink) throw new Error('Expected the legacy setup QR to decode')
        await secondStation.goto(legacyLink)
        await expect(secondStation).toHaveURL(stationUrl.href)
        await expect(input(secondStation)).toHaveValue(second.pairingCode)
        await pair(secondStation).click()
        await expect(secondStation.getByText(secondName, { exact: true })).toBeVisible()
        expect(secondAttempts).toEqual(['WRONGCODE9', second.pairingCode])

        await connect(station, magicLink, first, attempts)
        const rear = cameraOptions(station).getByRole('button', { name: ar ? 'خلفية' : 'Rear' })
        const front = cameraOptions(station).getByRole('button', { name: ar ? 'أمامية' : 'Front' })
        await expect(front).toHaveAttribute('aria-pressed', 'true')
        await expect(scanInstruction).toHaveCount(0)
        await expect(rear).toBeInViewport({ ratio: 0.99 })
        await expect(startCamera).toBeInViewport({ ratio: 0.99 })
        await rear.click()
        await expect(rear).toHaveAttribute('aria-pressed', 'true')
        await captureStation(station, 'paired')
        await removeCard(station, station.getByRole('status'))
        await startCamera.click()
        const video = station.locator('.qr-camera video')
        await expect(video).toBeVisible()
        await expect(video).not.toHaveClass('qr-camera-mirrored')
        await expect(scanInstruction).toBeInViewport({ ratio: 0.99 })
        await expect(stopCamera).toBeInViewport({ ratio: 0.99 })
        await captureStation(station, 'scanning')
        await showCard(station)
        await expect(
          station
            .locator('.qr-camera-feedback')
            .getByText(ar ? 'أُرسل للمراجعة' : 'Submitted for review'),
        ).toBeVisible()
        await expect(station.getByText(ar ? 'تم تسجيل الحضور' : 'Present saved')).toHaveCount(0)
        await expect(station.getByText('Omar')).toHaveCount(0)
        const feedback = station.locator('.qr-camera-feedback')
        await expect(feedback).toHaveClass(/accepted/)
        await expect(feedback.locator('.lucide-check')).toBeVisible()
        await expect(station.locator('body')).toHaveAttribute(
          'data-qr-pulses',
          '400-100-400-100-300',
        )
        await expect(station.locator('body')).toHaveAttribute('data-qr-sounds', '1')
        await captureStation(station, 'accepted')
        await station.clock.fastForward(1600)
        await expect(scanInstruction).toBeVisible()
        await expect(feedback).toHaveCount(0)
        mounted.setScanOutcome('already_present')
        await station.locator('body').evaluate((body) => {
          body.dataset.qrFrame = 'alternate'
        })
        await expect(feedback).toHaveClass(/accepted/)
        await expect(station.getByRole('status')).toContainText(
          ar ? 'الحضور مسجل مسبقاً' : 'Already present',
        )
        await expect(station.locator('body')).toHaveAttribute('data-qr-sounds', '2')
        mounted.setScanOutcome('ask_staff')
        await showCard(station)
        await expect(feedback).toHaveClass(/problem/)
        await expect(feedback.locator('.lucide-x')).toBeVisible()
        await expect(station.locator('body')).toHaveAttribute('data-qr-sounds', '2')
        await captureStation(station, 'problem')
        await stopCamera.click()
        await expect(video).toHaveCount(0)
        await front.click()
        await removeCard(station, station.getByRole('status'))
        await startCamera.click()
        await expect(video).toHaveClass('qr-camera-mirrored')
        await stopCamera.click()

        await page.bringToFront()
        await expect(autoApprove(firstRow)).not.toBeChecked()
        await autoApprove(firstRow).click()
        await expect(autoApprove(firstRow)).toBeChecked()
        await expect(autoApprove(secondRow)).not.toBeChecked()
        mounted.setScanOutcome('submitted')
        await station.bringToFront()
        await station.locator('body').evaluate((body) => {
          body.dataset.qrFrame = 'auto'
        })
        const saved = station.waitForResponse('**/attendance-station/scan')
        await startCamera.click()
        expect(await (await saved).json()).toEqual({ outcome: 'saved' })
        await expect(feedback).toHaveClass(/accepted/)
        await expect(feedback.locator('.lucide-check')).toBeVisible()
        await expect(station.getByRole('status')).toContainText(
          ar ? 'تم تسجيل الحضور' : 'Present saved',
        )
        await expect(station.getByText('Bilal', { exact: true })).toHaveCount(0)
        await expect(station.locator('body')).toHaveAttribute('data-qr-sounds', '3')
        await captureStation(station, 'auto-approved')
        await stopCamera.click()

        const enabled = (row: Locator) =>
          row.getByRole('switch', { name: ar ? 'تشغيل المحطة' : 'Station enabled', exact: true })
        const paused = (device: Page) =>
          device.getByText(ar ? 'المحطة متوقفة مؤقتًا' : 'Station paused', { exact: true })
        await page.bringToFront()
        await openStations()
        await expect(autoApprove(firstRow)).toBeChecked()
        await linkButton.click()
        expect(await decodeDisplayedQr(page, stationLinkQr)).toBe(magicLink)
        await page.locator('body').evaluate((body) => {
          body.dataset.clipboard = 'denied'
        })
        await copyLink.click()
        await expect(
          page.getByRole('textbox', {
            name: ar ? 'عنوان رابط المحطة' : 'Station link address',
          }),
        ).toHaveValue(magicLink)
        await page.keyboard.press('Escape')

        await expect(enabled(firstRow)).toBeChecked()
        await expect(enabled(secondRow)).toBeChecked()
        await enabled(firstRow).click()
        await expect(enabled(firstRow)).not.toBeChecked()
        await expect(autoApprove(firstRow)).toBeChecked()
        await expect(enabled(secondRow)).toBeChecked()
        await expect.poll(() => first.enabled).toBe(false)

        await station.bringToFront()
        await station.clock.fastForward(15000)
        await expect(paused(station)).toBeVisible()
        await secondStation.bringToFront()
        await secondStation.clock.fastForward(15000)
        await expect(paused(secondStation)).toHaveCount(0)
        expect(second.enabled).toBe(true)

        await connect(replacement, magicLink, first, replacementAttempts)
        await expect(paused(replacement)).toBeVisible()
        await station.bringToFront()
        await station.clock.fastForward(15000)
        await expect(input(station)).toBeVisible()

        await page.bringToFront()
        await enabled(firstRow).click()
        await expect(enabled(firstRow)).toBeChecked()
        await expect(autoApprove(firstRow)).toBeChecked()
        await expect.poll(() => first.enabled).toBe(true)
        await replacement.bringToFront()
        await replacement.clock.fastForward(15000)
        await expect(paused(replacement)).toHaveCount(0)
        await expect(input(replacement)).toHaveCount(0)

        await page.bringToFront()
        const reviewLabel = ar ? 'مراجعة الحضور' : 'Review attendance'
        await firstRow.getByRole('button', { name: reviewLabel, exact: true }).click()
        const review = page.getByRole('dialog', { name: reviewLabel })
        const pending = review.getByRole('listitem').filter({ hasText: 'Omar' })
        await expect(pending).toBeVisible()
        await expect(review.getByText('Bilal', { exact: true })).toHaveCount(0)
        await pending.getByRole('button', { name: ar ? 'موافقة' : 'Approve', exact: true }).click()
        await expect(review.getByRole('listitem')).toHaveCount(0)
        expect(first.pending).toEqual([])
        await page.keyboard.press('Escape')
        await activityButton.click()
        const activity = page.getByRole('dialog')
        await expect(activity.getByText('Omar', { exact: true })).toBeVisible()
        const older = activity.getByRole('button', {
          name: ar ? 'نشاط أقدم' : 'Older activity',
          exact: true,
        })
        for (let shown = 2; shown < first.activity.length; shown += 2) await older.click()
        const automaticActivity = activity.getByRole('listitem').filter({
          hasText: ar ? 'تم اعتماد الحضور تلقائيًا' : 'Attendance auto-approved',
        })
        await expect(automaticActivity.getByText('Bilal', { exact: true })).toBeVisible()
        const activityTimes = activity.locator('time')
        await expect(activityTimes).toHaveCount(first.activity.length)
        const timestamps = await activityTimes.evaluateAll((times) =>
          times.map((time) => time.getAttribute('datetime')),
        )
        expect(timestamps).toEqual(first.activity.map(({ at }) => at))
        const closeActivity = activity.getByRole('button', { name: ar ? 'إغلاق' : 'Close' })
        await expect(closeActivity).toBeInViewport()
        await testInfo.attach(`station-activity-${language}`, {
          body: await page.screenshot({ scale: 'css', animations: 'disabled' }),
          contentType: 'image/png',
        })
        await closeActivity.click()
        await expect(activity).toBeHidden()

        await linkButton.click()
        await page
          .getByRole('button', {
            name: ar ? 'إعادة تعيين رابط المحطة' : 'Reset station link',
            exact: true,
          })
          .click()
        await page
          .getByRole('button', {
            name: ar ? 'إعادة تعيين الرابط' : 'Reset link',
            exact: true,
          })
          .click()
        await expect.poll(() => first.magicCode).not.toBe(originalMagicCode)
        const newLink = `${stationUrl.href}#station=${first.magicCode}`
        expect(newLink).not.toBe(magicLink)
        await expect.poll(() => decodeDisplayedQr(page, stationLinkQr)).toBe(newLink)
        await page.keyboard.press('Escape')
        await replacement.bringToFront()
        await replacement.clock.fastForward(15000)
        await expect(input(replacement)).toBeVisible()
        await replacement.goto(magicLink)
        await expect(replacement).toHaveURL(stationUrl.href)
        await connectStation(replacement).click()
        await expect(replacement.getByText(firstName, { exact: true })).toHaveCount(0)
        await expect.poll(() => replacementAttempts).toEqual([originalMagicCode, originalMagicCode])
        await connect(replacement, newLink, first, replacementAttempts)

        await page.bringToFront()
        await expect(autoApprove(firstRow)).toBeChecked()
        await autoApprove(firstRow).click()
        await expect(autoApprove(firstRow)).not.toBeChecked()
        await openStations()
        await expect(autoApprove(firstRow)).not.toBeChecked()
        await deleteStation.click()
        await expect(secondRow).toBeHidden()
        await expect(enabled(firstRow)).toBeChecked()
        await page.getByText(ar ? 'المحطات المحذوفة' : 'Archived stations', { exact: true }).click()
        await expect(autoApprove(secondRow)).toHaveCount(0)
        await secondRow.getByRole('button', { name: activityLabel, exact: true }).click()
        await expect(page.getByRole('dialog').getByText(secondName, { exact: true })).toBeVisible()
        await expect(
          page
            .getByRole('dialog')
            .getByText(ar ? 'تم حذف المحطة' : 'Station deleted', { exact: true }),
        ).toBeVisible()
        await secondStation.bringToFront()
        await secondStation.clock.fastForward(15000)
        await expect(input(secondStation)).toBeVisible()
      } finally {
        await Promise.all([
          stationContext.close(),
          secondContext.close(),
          replacementContext.close(),
        ])
      }
    },
  )
}

for (const language of ['en', 'ar']) {
  mountedTest(
    `approves and rejects individual and bulk station attendance in ${language}`,
    { tag: '@landscape' },
    async ({ page }, testInfo) => {
      test.setTimeout(60_000)
      const ar = language === 'ar'
      const mounted = mockMountedStations()
      await mockSyntheticNotebook(page, { role: 'administrator' })
      await mounted.installStaff(page)
      if (testInfo.project.name === 'mobile')
        await page.setViewportSize({ width: 320, height: 720 })
      await page.addInitScript(
        (locale) => localStorage.setItem('halaqa-language-preference', locale),
        language,
      )
      await page.goto(stationAttendancePath)
      await page.getByRole('link', { name: 'QR', exact: true }).click()
      await page
        .getByRole('button', { name: ar ? 'إضافة محطة' : 'Add station', exact: true })
        .click()
      await expect(page.getByRole('listitem', { name: 'Station 1', exact: true })).toBeVisible()
      const [station] = mounted.stations
      if (!station) throw new Error('Station creation must complete before queuing scans')
      const huda = mounted.submit(station, 'Huda')
      const rana = mounted.submit(station, 'Rana')
      const amal = mounted.submit(station, 'Amal')
      const bilal = mounted.submit(station, 'Bilal')
      const reviewLabel = ar ? 'مراجعة الحضور' : 'Review attendance'
      const row = page.getByRole('listitem', { name: station.name, exact: true })
      const reviewButton = row.getByRole('button', { name: reviewLabel, exact: true })
      await reviewButton.click()
      const review = page.getByRole('dialog', { name: reviewLabel })
      const entry = (studentName: string) =>
        review.getByRole('listitem').filter({ hasText: studentName })
      const decide = (studentName: string, approve: boolean) =>
        entry(studentName).getByRole('button', {
          name: approve ? (ar ? 'موافقة' : 'Approve') : ar ? 'رفض' : 'Reject',
          exact: true,
        })
      const approveAll = review.getByRole('button', {
        name: ar ? 'الموافقة على الكل' : 'Approve all',
        exact: true,
      })
      const rejectAll = review.getByRole('button', {
        name: ar ? 'رفض الكل' : 'Reject all',
        exact: true,
      })
      const noPending = review.getByText(
        ar ? 'لا توجد سجلات حضور قيد المراجعة.' : 'No pending attendance.',
        { exact: true },
      )
      await expect(entry('Bilal')).toBeVisible()
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
        await page.evaluate(() => window.innerWidth),
      )
      await testInfo.attach(`station-pending-attendance-${language}`, {
        body: await page.screenshot({ scale: 'css', animations: 'disabled' }),
        contentType: 'image/png',
      })
      await expect(entry('Rana')).toHaveCount(0)
      await review
        .getByRole('button', {
          name: ar ? 'سجلات معلقة أقدم' : 'Older pending records',
          exact: true,
        })
        .click()
      await expect(entry('Huda')).toBeVisible()

      await decide('Bilal', true).click()
      await expect(entry('Bilal')).toHaveCount(0)
      await decide('Amal', false).click()
      await expect(entry('Amal')).toHaveCount(0)
      await expect(entry('Rana')).toBeVisible()
      expect(mounted.reviewDecisions).toEqual([
        { decision: 'approve', target: { kind: 'record', id: bilal.id } },
        { decision: 'reject', target: { kind: 'record', id: amal.id } },
      ])

      const confirmApproval = page.getByRole('button', {
        name: ar ? 'تأكيد الموافقة' : 'Confirm approval',
        exact: true,
      })
      await approveAll.click()
      await expect(confirmApproval).toBeVisible()
      await page.getByRole('button', { name: ar ? 'إلغاء' : 'Cancel', exact: true }).click()
      await expect(confirmApproval).toBeHidden()
      expect(station.pending).toEqual([rana, huda])
      await approveAll.click()
      await expect(confirmApproval).toBeVisible()
      const late = mounted.submit(station, 'Late scan')
      await confirmApproval.click()
      await expect(entry('Late scan')).toBeVisible()
      expect(mounted.reviewDecisions.at(-1)).toEqual({
        decision: 'approve',
        target: { kind: 'all', through: rana.id },
      })
      expect(station.pending).toEqual([late])

      await review.getByRole('button', { name: ar ? 'إغلاق' : 'Close', exact: true }).click()
      const nour = mounted.submit(station, 'Nour')
      await row
        .getByRole('button', { name: ar ? 'حذف المحطة' : 'Delete station', exact: true })
        .click()
      await expect(row).toBeHidden()
      await page.getByText(ar ? 'المحطات المحذوفة' : 'Archived stations', { exact: true }).click()
      await reviewButton.click()
      await expect(entry('Nour')).toBeVisible()
      await expect(entry('Late scan')).toBeVisible()
      await rejectAll.click()
      const confirmRejection = page.getByRole('button', {
        name: ar ? 'تأكيد الرفض' : 'Confirm rejection',
        exact: true,
      })
      await expect(confirmRejection).toBeVisible()
      expect(mounted.reviewDecisions).toHaveLength(3)
      await confirmRejection.click()
      await expect(noPending).toBeVisible()
      expect(station.pending).toEqual([])
      expect(mounted.reviewDecisions.at(-1)).toEqual({
        decision: 'reject',
        target: { kind: 'all', through: nour.id },
      })
    },
  )
}

for (const { language, theme } of [
  { language: 'en', theme: 'light' },
  { language: 'ar', theme: 'light' },
  { language: 'en', theme: 'dark' },
  { language: 'ar', theme: 'dark' },
]) {
  const title = `switches cameras during handheld QR attendance in ${language} ${theme}`
  test(title, { tag: '@landscape' }, async ({ page }, testInfo) => {
    const ar = language === 'ar'
    await mockSyntheticNotebook(page, { role: 'teacher' })
    if (testInfo.project.name === 'mobile') await page.setViewportSize({ width: 320, height: 720 })
    await page.addInitScript(
      ({ language, theme }) => {
        localStorage.setItem('halaqa-language-preference', language)
        localStorage.setItem('halaqa-theme', theme)
        let previous: MediaStreamTrack | undefined
        let opening = false
        Object.defineProperty(navigator.mediaDevices, 'getUserMedia', {
          value: async ({ video }: MediaStreamConstraints) => {
            if (opening || previous?.readyState === 'live')
              throw new DOMException('Camera busy', 'NotReadableError')
            const preference = typeof video === 'object' && video.facingMode
            const facingMode =
              typeof preference === 'object' && 'ideal' in preference ? preference.ideal : undefined
            if (document.body.dataset.cameraTest === 'hold') {
              opening = true
              document.body.dataset.cameraTest = 'opening'
              await new Promise<void>((resolve) => {
                window.addEventListener('release-test-camera', () => resolve(), { once: true })
              })
              opening = false
            }
            const canvas = document.createElement('canvas')
            canvas.width = 300
            canvas.height = 400
            const context = canvas.getContext('2d')
            const stream = canvas.captureStream()
            const [track] = stream.getVideoTracks()
            Object.defineProperties(track, {
              label: {
                value: facingMode === 'user' ? 'Synthetic front camera' : 'Synthetic rear camera',
              },
              getSettings: { value: () => ({ facingMode }) },
            })
            previous = track
            context?.fillRect(0, 0, canvas.width, canvas.height)
            return stream
          },
        })
      },
      { language, theme },
    )

    let sessions = 0
    let ended = 0
    const sessionId = 'synthetic-qr-session'
    const expiresAt = '2099-01-01T00:00:00.000Z'
    await page.route('**/api/attendance/qr/sessions', (route) => {
      sessions += 1
      return route.fulfill({ json: { sessionId, expiresAt } })
    })
    await page.route(`**/api/attendance/qr/sessions/${sessionId}`, (route) =>
      route.fulfill({
        json: { courseName: 'Synthetic course', date: '2026-12-01', expiresAt, nextSequence: 1 },
      }),
    )
    await page.route(`**/api/attendance/qr/sessions/${sessionId}/end`, (route) => {
      ended += 1
      return route.fulfill({ json: {} })
    })
    await page.goto(`/?page=app&tab=attendance&course=${courseId}`)
    await page.getByRole('link', { name: 'QR', exact: true }).click()
    await expect(page.locator('.workspace-context')).toHaveCount(0)
    await expect(page.getByRole('region', { name: ar ? 'المحطات' : 'Stations' })).toHaveCount(0)
    await expect(
      page.getByRole('button', { name: ar ? 'إعداد التسجيل الذاتي' : 'Set up self-checkout' }),
    ).toHaveCount(0)
    const frontLabel = ar ? 'التبديل إلى الكاميرا الأمامية' : 'Switch to front camera'
    const front = page.getByRole('button', { name: frontLabel, exact: true })
    const rear = page.getByRole('button', {
      name: ar ? 'التبديل إلى الكاميرا الخلفية' : 'Switch to rear camera',
      exact: true,
    })
    await expect(front).toHaveAttribute('title', frontLabel)
    await front.click()
    await rear.click()
    await page.getByRole('button', { name: ar ? 'بدء المسح' : 'Start scanning' }).click()

    const camera = page.locator('.qr-camera')
    await expect(camera).toHaveCSS('border', '5px solid rgb(74, 222, 128)')
    const guide = camera.locator('.qr-camera-guide')
    await expect(guide).toHaveCSS('border-color', 'rgb(74, 222, 128)')
    const video = camera.locator('video')
    const cameraLabel = () =>
      video.evaluate((element) => {
        if (element instanceof HTMLVideoElement && element.srcObject instanceof MediaStream) {
          return element.srcObject.getVideoTracks()[0]?.label
        }
      })
    const stop = page.getByRole('button', { name: ar ? 'إيقاف' : 'Stop', exact: true })
    const end = page.getByRole('button', { name: ar ? 'إنهاء الجلسة' : 'End session' })
    await expect.poll(cameraLabel).toBe('Synthetic rear camera')
    const rearCameraLabel = camera.getByText('Synthetic rear camera')
    await expect(rearCameraLabel).toBeVisible()
    if (testInfo.project.name === 'mobile-landscape') {
      const guideBounds = await guide.boundingBox()
      const labelBounds = await rearCameraLabel.boundingBox()
      if (!guideBounds || !labelBounds) throw new Error('Missing viewfinder guide or camera label')
      expect(guideBounds.y + guideBounds.height).toBeLessThan(labelBounds.y)
    }
    await expect(video).toHaveCSS('object-fit', 'contain')
    await expect(page.locator('.qr-scanner [role="status"]')).toBeEmpty()
    await expect(stop).toBeEmpty()
    await expect(end).toBeEmpty()
    await expect(stop).toBeInViewport({ ratio: 1 })
    await expect(end).toBeInViewport({ ratio: 1 })
    if (testInfo.project.name === 'mobile') {
      expect(await page.evaluate(() => window.scrollY)).toBe(0)
    }
    if (testInfo.project.name !== 'chromium') await expect(camera).toBeInViewport({ ratio: 1 })
    await expect(front.locator('svg')).toBeVisible()
    await front.click()
    await expect.poll(cameraLabel).toBe('Synthetic front camera')
    await expect(video).toHaveClass('qr-camera-mirrored')
    await expect(rear).toBeInViewport({ ratio: 1 })
    const bounds = await rear.boundingBox()
    expect(bounds?.width).toBeGreaterThanOrEqual(44)
    expect(bounds?.height).toBeGreaterThanOrEqual(44)
    if (testInfo.project.name !== 'mobile-landscape') expect(bounds?.height).toBe(bounds?.width)
    await expect
      .poll(() => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth))
      .toBe(true)
    await testInfo.attach('QR camera frame', {
      body: await page.screenshot({ scale: 'css' }),
      contentType: 'image/png',
    })

    if (testInfo.project.name === 'chromium') {
      await rear.press('Space')
    } else {
      await rear.tap()
    }
    await expect.poll(cameraLabel).toBe('Synthetic rear camera')
    if (testInfo.project.name === 'chromium') await expect(front).toBeFocused()
    await expect(video).not.toHaveClass('qr-camera-mirrored')

    await page.locator('body').evaluate((body) => body.setAttribute('data-camera-test', 'hold'))
    await front.click()
    await expect(page.locator('body')).toHaveAttribute('data-camera-test', 'opening')
    await rear.click()
    await page.evaluate(() => window.dispatchEvent(new Event('release-test-camera')))
    await expect.poll(cameraLabel).toBe('Synthetic rear camera')
    await stop.click()
    await expect(camera).toHaveCount(0)
    expect(ended).toBe(0)
    await page.getByRole('button', { name: ar ? 'تشغيل الكاميرا' : 'Start camera' }).click()
    await expect.poll(cameraLabel).toBe('Synthetic rear camera')
    expect(sessions).toBe(1)
    expect(ended).toBe(0)
    await end.click()
    await expect(camera).toHaveCount(0)
    expect(ended).toBe(1)
  })
}

test('pulses once when a QR scan saves Present', async ({ page }) => {
  const errors: string[] = []
  page.on('pageerror', (error) => errors.push(error.message))
  await mockSyntheticNotebook(page, { role: 'teacher' })
  await installSyntheticCamera(page, 'record')
  const session = mockQrSession(page)
  await session.install()
  const status = await startHandheldScan(page)
  const accepted = page.locator('.qr-camera-feedback.accepted')

  await expect(status).toHaveText('Present saved · Omar', { timeout: 10000 })
  await expect(accepted.locator('.lucide-check')).toBeVisible()
  const body = page.locator('body')
  await expect(body).toHaveAttribute('data-qr-pulses', '500')
  expect(session.scans).toEqual([{ sequence: 1, qr: qrPayload }])

  session.setOutcome('already_present')
  await removeCard(page, status)
  await showCard(page)
  await expect(status).toHaveText('Already present · Omar', { timeout: 10000 })
  await expect(accepted.getByText('Already present', { exact: true })).toBeVisible()
  await expect(status.locator('.qr-scan-student-name')).toHaveCount(0)
  expect(session.scans.map((scan) => scan.sequence)).toEqual([1, 2])
  await expect(body).toHaveAttribute('data-qr-pulses', '500')

  session.setOutcome('ask_staff')
  await removeCard(page, status)
  await showCard(page)
  await expect(status).toHaveText('Ask staff for help', { timeout: 10000 })
  await expect(accepted).toHaveCount(0)

  session.setOutcome('fail')
  await removeCard(page, status)
  await showCard(page)
  await expect(status).toHaveText('Connection lost. Ask staff or retry.', { timeout: 10000 })
  expect(session.scans.map((scan) => scan.sequence)).toEqual([1, 2, 3, 4, 4])
  await expect(body).toHaveAttribute('data-qr-pulses', '500')
  await expect(page.locator('.qr-camera')).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Retry' })).toBeVisible()
  expect(errors).toEqual([])
})

for (const language of ['en', 'ar']) {
  test(
    `administrators open stations first and release the camera on navigation in ${language}`,
    { tag: '@landscape' },
    async ({ page }, testInfo) => {
      const ar = language === 'ar'
      const stationName = ar ? 'محطة المدخل' : 'Entrance station'
      if (testInfo.project.name === 'mobile')
        await page.setViewportSize({ width: 320, height: 720 })
      await page.addInitScript(
        (value) => localStorage.setItem('halaqa-language-preference', value),
        language,
      )
      await page.clock.setFixedTime(stationTime)
      await mockSyntheticNotebook(page, { role: 'administrator', sessionDate: stationDate })
      await installSyntheticCamera(page, 'missing')
      const qr = mockQrSession(page)
      await qr.install()
      await page.route('**/api/attendance/qr/sessions?*', (route) =>
        route.fulfill({
          json: {
            stations: [
              {
                sessionId: '4d184490-978f-47dd-ac83-07433ec313f0',
                name: stationName,
                enabled: true,
                autoApprove: false,
                paired: true,
                expiresAt: stationStatus.expiresAt,
              },
            ],
          },
        }),
      )

      await page.goto(stationAttendancePath)
      const qrTab = page.getByRole('link', { name: 'QR', exact: true })
      const sessionTab = page.getByRole('button', { name: ar ? 'الجلسة' : 'Session', exact: true })
      await qrTab.click()
      await page.locator('body').evaluate((body) => {
        body.dataset.qrFrame = 'clear'
      })
      const stations = page.getByRole('button', {
        name: ar ? 'محطات الحضور' : 'Attendance stations',
        exact: true,
      })
      const scanner = page.getByRole('button', { name: ar ? 'الماسح' : 'Scanner', exact: true })
      const row = page.getByRole('listitem', { name: stationName, exact: true })
      const video = page.locator('.qr-camera video')
      await expect(stations).toHaveAttribute('aria-current', 'page')
      await expect(row).toBeVisible()
      await expect(video).toHaveCount(0)
      expect(qr.starts).toHaveLength(0)
      await testInfo.attach(`qr-attendance-stations-${language}`, {
        body: await page.screenshot({ scale: 'css', animations: 'disabled' }),
        contentType: 'image/png',
      })

      async function openCamera() {
        await scanner.click()
        await expect(scanner).toHaveAttribute('aria-current', 'page')
        await expect(row).toHaveCount(0)
        await expect(
          page.getByRole('button', { name: ar ? 'بدء المسح' : 'Start scanning', exact: true }),
        ).toHaveCount(0)
        await expect(page.getByText('Synthetic rear camera', { exact: true })).toBeVisible()
        await expect(video).toBeInViewport({ ratio: 0.99 })
        return video.evaluateHandle((element) => {
          if (element instanceof HTMLVideoElement && element.srcObject instanceof MediaStream)
            return element.srcObject.getVideoTracks()[0]
          throw new Error('Missing synthetic camera track')
        })
      }

      const track = await openCamera()
      expect(await track.evaluate((cameraTrack) => cameraTrack.readyState)).toBe('live')
      await testInfo.attach(`qr-attendance-scanner-${language}`, {
        body: await page.screenshot({ scale: 'css', animations: 'disabled' }),
        contentType: 'image/png',
      })
      await stations.click()
      await expect(stations).toHaveAttribute('aria-current', 'page')
      await expect(row).toBeVisible()
      await expect(video).toHaveCount(0)
      expect(await track.evaluate((cameraTrack) => cameraTrack.readyState)).toBe('ended')
      await track.dispose()
      await expect.poll(() => qr.ends).toHaveLength(1)

      const reopenedTrack = await openCamera()
      await sessionTab.click()
      await expect(video).toHaveCount(0)
      expect(await reopenedTrack.evaluate((cameraTrack) => cameraTrack.readyState)).toBe('ended')
      await reopenedTrack.dispose()
      await expect.poll(() => qr.ends).toHaveLength(2)
      await qrTab.click()
      await expect(stations).toHaveAttribute('aria-current', 'page')
      await expect(row).toBeVisible()
      await expect(video).toHaveCount(0)
      expect(qr.starts).toEqual([
        { mode: 'handheld', date: stationDate, courseId },
        { mode: 'handheld', date: stationDate, courseId },
      ])
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth - innerWidth),
      ).toBeLessThanOrEqual(1)
    },
  )

  test(
    `shows the station check and a large student name after saving Present in ${language}`,
    { tag: '@landscape' },
    async ({ page }, testInfo) => {
      const ar = language === 'ar'
      const studentName = ar ? 'عمر عبد الرحمن محمد الخطيب' : 'Omar Abdul Rahman Mohammed Al-Khatib'
      const errors: string[] = []
      page.on('pageerror', (error) => errors.push(error.message))
      await page.addInitScript(
        (value) => localStorage.setItem('halaqa-language-preference', value),
        language,
      )
      if (testInfo.project.name === 'mobile')
        await page.setViewportSize({ width: 320, height: 720 })
      await mockSyntheticNotebook(page, { role: 'administrator' })
      await page.clock.install()
      await installSyntheticCamera(page, 'missing')
      const session = mockQrSession(page, studentName)
      await session.install()
      const status = await startHandheldScan(page, true, ar)
      const preview = page.locator('.qr-camera-preview')
      const accepted = preview.locator('.qr-camera-feedback.accepted')
      const confirmation = ar ? 'تم تسجيل الحضور' : 'Present saved'

      await expect(accepted.getByText(confirmation, { exact: true })).toBeVisible({
        timeout: 10000,
      })
      await expect(accepted.locator('.lucide-check')).toBeVisible()
      await expect(accepted).toHaveCSS('background-color', 'rgb(6, 112, 68)')
      await expect(status).toHaveText(`${confirmation} · ${studentName}`)
      await expect(status.getByText(studentName, { exact: true })).toHaveCSS('font-size', '24px')
      await expect(preview).toBeInViewport({ ratio: 0.99 })
      await expect(status).toBeInViewport({ ratio: 0.99 })
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth - innerWidth),
      ).toBeLessThanOrEqual(1)
      await testInfo.attach(`qr-confirmation-${language}`, {
        body: await page.screenshot({ scale: 'css', animations: 'disabled' }),
        contentType: 'image/png',
      })
      await page.clock.fastForward(1600)
      await expect(accepted).toHaveCount(0)
      await expect(preview.locator('video')).toBeVisible()
      await expect(status).toHaveText(`${confirmation} · ${studentName}`)
      expect(session.scans).toEqual([{ sequence: 1, qr: qrPayload }])
      expect(errors).toEqual([])
    },
  )
}

for (const language of ['en', 'ar']) {
  mountedTest(
    `station competition in self-checkout in ${language}`,
    { tag: '@landscape' },
    async ({ page }, testInfo) => {
      const ar = language === 'ar'
      const mounted = mockMountedStations()
      await mockSyntheticNotebook(page, { role: 'administrator' })
      await mounted.installStaff(page)
      await page.route('**/api/attendance/qr/competition?*', (route) =>
        route.fulfill({
          json: {
            today: '2026-12-08',
            yesterday: '2026-12-07',
            stations: [
              {
                sessionId: 'one',
                name: 'Alpha',
                active: true,
                today: 2,
                yesterday: 1,
                total: 3,
                todayRank: 1,
                yesterdayRank: 1,
                totalRank: 1,
              },
              {
                sessionId: 'two',
                name: 'Beta',
                active: true,
                today: 2,
                yesterday: 0,
                total: 2,
                todayRank: 1,
                yesterdayRank: null,
                totalRank: 2,
              },
              {
                sessionId: 'old',
                name: 'Old',
                active: false,
                today: 0,
                yesterday: 1,
                total: 1,
                todayRank: null,
                yesterdayRank: 1,
                totalRank: 3,
              },
            ],
          },
        }),
      )
      await page.addInitScript(
        (value) => localStorage.setItem('halaqa-language-preference', value),
        language,
      )
      if (testInfo.project.name === 'mobile')
        await page.setViewportSize({ width: 320, height: 720 })
      await page.goto(stationAttendancePath)
      await page.getByRole('link', { name: 'QR', exact: true }).click()
      const chart = page.getByRole('region', {
        name: ar ? 'منافسة المحطات' : 'Station competition',
      })
      await expect(chart).toBeVisible()
      await expect(chart.getByRole('button', { name: ar ? 'اليوم' : 'Today' })).toHaveAttribute(
        'aria-pressed',
        'true',
      )
      await expect(chart.locator('[data-leader="true"]')).toHaveCount(2)
      await chart.getByRole('button', { name: ar ? 'أمس' : 'Yesterday' }).click()
      await expect(chart.getByText(ar ? 'محذوفة' : 'Archived')).toBeVisible()
      await chart.getByRole('button', { name: ar ? 'الكل' : 'All', exact: true }).click()
      await expect(chart.getByText('Alpha')).toBeVisible()
      await testInfo.attach(`station-competition-${language}`, {
        body: await chart.screenshot({ scale: 'css', animations: 'disabled' }),
        contentType: 'image/png',
      })
      expect(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= document.documentElement.clientWidth,
        ),
      ).toBe(true)
    },
  )
}
