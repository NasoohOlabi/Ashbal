import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { setTimeout as pause } from 'node:timers/promises'
import { promisify } from 'node:util'
import { chromium, devices, expect } from '@playwright/test'
import { create } from 'qrcode'
import { z } from 'zod'
import { startMeter } from './meter.mjs'

const [label, proxyArg, appArg, database, variant, profile] = process.argv.slice(2)
const {
  ASHBAL_PERF_DB: container,
  ASHBAL_PERF_WEB: web,
  ASHBAL_PERF_PASSWORD: password,
} = process.env
const proxyPort = Number(proxyArg)
const appPort = Number(appArg)
const origin = `http://127.0.0.1:${proxyPort}`
const stationPath = '/attendance-station'
const sessions = '/api/attendance/qr/sessions'
const models = ['Pixel 7', 'iPhone 13', 'iPhone SE', 'Pixel 7']
const stationCount = models.length - 1
const hasPeers = variant === 'peers'
const full = profile === 'full'
const activeRounds = full ? 8 : 1
const outageRounds = full ? 2 : 1
const windowMs = full ? 32_000 : 18_000
// The service worker continues precaching after controls first appear.
// Charge that traffic to startup in both arms. Leave room for a 15s scan retry.
const startupMs = 45_000
const recoveryMs = 32_000
const cardCount = stationCount * (activeRounds + outageRounds)
const today = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Damascus' })
const courseHash = createHash('md5').update('course-1').digest('hex')
const courseId = [
  courseHash.slice(0, 8),
  courseHash.slice(8, 12),
  '4' + courseHash.slice(13, 16),
  '8' + courseHash.slice(17, 20),
  courseHash.slice(20),
].join('-')
const network = {
  forwardedFor: '192.0.2.1',
  latencyMs: 80,
  downloadBps: 1_000_000,
  uploadBps: 250_000,
}
const output = '.artifacts/performance'
const run = promisify(execFile)
const uuid = z.uuid()
const count = z.int().nonnegative()
const status = z.object({ enabled: z.literal(true), date: z.iso.date() })
const stationLink = z.object({ sessionId: uuid, magicCode: z.base64url().length(43) })
const provisionedCard = z.object({
  id: uuid,
  qr: z.string().regex(/^ABQ1\.[A-Za-z0-9_-]{21}[AQgw]$/),
})
const dbState = z.object({
  submissions: z.array(z.tuple([uuid, uuid.nullable(), z.string(), z.boolean()])),
  attendance: z.array(z.tuple([uuid, z.string()])),
})
const report = {
  protocol: 'ashbal-hotspot-v2',
  label,
  variant: ['cloud', 'peers'].includes(variant) ? variant : null,
  profile: ['smoke', 'full'].includes(profile) ? profile : null,
  passed: false,
  devices: { admin: models[0], stations: models.slice(1) },
  network,
  workload: {
    startupMs,
    recoveryMs,
    windowMs,
    activeCards: activeRounds * stationCount,
    outageCards: outageRounds * stationCount,
  },
  phases: {},
  checks: {},
  captures: [],
}

class BenchmarkError extends Error {}

function require(condition, message) {
  if (!condition) throw new BenchmarkError(message)
}

if (!/^[a-z0-9-]+$/.test(label ?? '')) throw new BenchmarkError('Use a lowercase report label')

let meter
let browser
let pages
let cards
let stationIds
let checkpoint = 'configuration'

async function docker(...args) {
  return (await run('docker', args, { timeout: 10_000 })).stdout.trim()
}

async function sql(query) {
  const result = await docker(
    'exec',
    container,
    'psql',
    '-XAtq',
    '-v',
    'ON_ERROR_STOP=1',
    '-U',
    'postgres',
    '-d',
    database,
    '-c',
    query,
  )
  return JSON.parse(result)
}

async function post(context, path, data, userId) {
  const response = await context.request.post(path, {
    data,
    headers: { origin, ...(userId && { 'x-user-id': userId }) },
    timeout: 10_000,
  })
  require(response.ok(), `Fixture API returned HTTP ${response.status()}`)
  return response.json()
}

async function context(index, patterns) {
  const phone = await browser.newContext({
    ...devices[models[index]],
    baseURL: origin,
    locale: 'en-US',
    timezoneId: 'Asia/Damascus',
  })
  await phone.addInitScript((patterns) => {
    localStorage.setItem('halaqa-language-preference', 'en')
    const encoder = new TextEncoder()
    let lanBytes = 0
    const send = RTCDataChannel.prototype.send
    RTCDataChannel.prototype.send = function (data) {
      send.call(this, data)
      if (this.label !== 'ashbal-peers-1') return
      lanBytes +=
        typeof data === 'string' ? encoder.encode(data).length : (data.byteLength ?? data.size)
    }

    window.hotspotProbe = { lanBytes: () => lanBytes }
    if (!patterns.length) return

    const observations = new Map(patterns.map(({ token }) => [token, {}]))
    let currentCard
    const put = IDBObjectStore.prototype.put
    IDBObjectStore.prototype.put = function (value, ...keys) {
      const request = put.call(this, value, ...keys)
      if (
        this.transaction.db.name === 'ashbal-qr-station' &&
        this.name === 'station' &&
        Array.isArray(value?.scans)
      ) {
        this.transaction.addEventListener(
          'complete',
          () => {
            for (const { qr } of value.scans) {
              const observation = observations.get(qr)
              if (observation?.start !== undefined) observation.durableAt ??= performance.now()
            }
          },
          { once: true },
        )
      }
      return request
    }

    const fetch = window.fetch
    window.fetch = async (...args) => {
      const [input, init] = args
      const response = await fetch(...args)
      if (input === '/attendance-station/scan' && response.ok && typeof init?.body === 'string') {
        const observation = observations.get(JSON.parse(init.body).qr)
        const json = response.json.bind(response)
        response.json = async () => {
          const result = await json()
          if (observation?.start !== undefined && result?.outcome === 'saved') {
            observation.acknowledgedAt ??= performance.now()
          }
          return result
        }
      }
      return response
    }

    const timings = (observation) => {
      const ms = (at) => (at === undefined ? null : Math.round(at - observation.start))
      return {
        paintedMs: ms(observation.paintedAt),
        durableMs: ms(observation.durableAt),
        feedbackMs: ms(observation.feedbackAt),
        acknowledgedMs: ms(observation.acknowledgedAt),
      }
    }
    window.hotspotProbe.observe = (card) => timings(observations.get(patterns[card].token))
    window.hotspotProbe.present = async (card) => {
      const observation = observations.get(patterns[card].token)
      observation.start = performance.now()
      currentCard = card
      try {
        while (performance.now() - observation.start < 2000) {
          const text = document.querySelector('.qr-station-status')?.textContent?.trim()
          if (
            observation.durableAt !== undefined &&
            (text === 'Saved on this device. Waiting to send.' ||
              (observation.acknowledgedAt !== undefined && text === 'Present saved'))
          ) {
            observation.feedbackAt = performance.now()
            break
          }
          await new Promise((resolve) => setTimeout(resolve, 25))
        }
        return timings(observation)
      } finally {
        currentCard = undefined
      }
    }
    window.hotspotProbe.queueLength = () =>
      new Promise((resolve, reject) => {
        const open = indexedDB.open('ashbal-qr-station', 1)
        open.onerror = () => reject(open.error)
        open.onsuccess = () => {
          const db = open.result
          const tx = db.transaction('station')
          const entry = tx.objectStore('station').get('queue')
          tx.oncomplete = () => {
            db.close()
            resolve(entry.result?.scans.length ?? null)
          }
          tx.onabort = () => {
            db.close()
            reject(tx.error)
          }
        }
      })

    // Keep the production decoder and camera lifecycle on the normal scanner path.
    Object.defineProperty(navigator.mediaDevices, 'getUserMedia', {
      value: async () => {
        const canvas = document.createElement('canvas')
        canvas.width = canvas.height = 328
        const ctx = canvas.getContext('2d')
        const stream = canvas.captureStream(20)
        const [track] = stream.getVideoTracks()
        const paint = () => {
          if (track.readyState !== 'live') return
          ctx.fillStyle = '#fff'
          ctx.fillRect(0, 0, canvas.width, canvas.height)
          const pattern = patterns[currentCard]
          if (pattern) {
            ctx.fillStyle = '#000'
            const scale = Math.floor(canvas.width / (pattern.size + 8))
            for (let y = 0; y < pattern.size; y += 1) {
              for (let x = 0; x < pattern.size; x += 1) {
                if (pattern.modules[y * pattern.size + x])
                  ctx.fillRect((4 + x) * scale, (4 + y) * scale, scale, scale)
              }
            }
            observations.get(pattern.token).paintedAt ??= performance.now()
          }
          requestAnimationFrame(paint)
        }
        paint()
        return stream
      },
    })
  }, patterns)
  return phone
}

async function prepare() {
  require((await docker('port', web, '3000/tcp')) ===
    `127.0.0.1:${appPort}`, 'App port must belong to the isolated benchmark container')
  report.image = await docker('inspect', '--format', '{{.Image}}', web)
  report.harnessSha256 = createHash('sha256')
    .update(await readFile(new URL(import.meta.url)))
    .update(await readFile(new URL('./meter.mjs', import.meta.url)))
    .digest('hex')
  report.fixture = z.object({ students: count, events: count, courseEnrollments: count }).parse(
    await sql(`
    SELECT json_build_object(
      'students', (SELECT count(*) FROM students),
      'events', (SELECT count(*) FROM events),
      'courseEnrollments', (SELECT count(*) FROM course_enrollments WHERE course_id='${courseId}')
    )
  `),
  )
  require(!full || report.fixture.students >= 480, 'Full profile requires the large fixture')
  cards = z
    .array(provisionedCard)
    .length(cardCount)
    .parse(
      await sql(`
    WITH sample AS (
      SELECT s.id FROM students s JOIN course_enrollments e ON e.student_id=s.id
      WHERE s.active AND e.active AND e.course_id='${courseId}' ORDER BY s.id LIMIT ${cardCount}
    ), cards AS (
      UPDATE students SET qr_token='ABQ1.' || translate(rtrim(encode(uuid_send(students.id), 'base64'), '='), '+/', '-_')
      FROM sample WHERE students.id=sample.id RETURNING students.id, qr_token
    )
    SELECT coalesce(json_agg(json_build_object('id', id, 'qr', qr_token) ORDER BY id),'[]') FROM cards
  `),
    )
  const patterns = cards.map(({ qr }) => {
    const { modules } = create(qr, { errorCorrectionLevel: 'M' })
    return { token: qr, size: modules.size, modules: Array.from(modules.data) }
  })
  meter = await startMeter(proxyPort, appPort, undefined, undefined, {
    ...network,
    disablePeers: !hasPeers,
  })
  require(['snapshot', 'delta', 'offline'].every(
    (name) => typeof meter[name] === 'function',
  ), 'Meter must support hotspot options')
  browser = await chromium.launch()
  report.chromium = browser.version()
  const phones = await Promise.all(models.map((_, index) => context(index, index ? patterns : [])))
  checkpoint = 'sign in administrator'
  const { user } = z
    .object({ user: z.object({ id: uuid }) })
    .parse(await post(phones[0], '/api/auth/sign-in/phone', { phone: '+12025551000', password }))
  checkpoint = 'provision and pair three auto-approving stations'
  stationIds = await Promise.all(
    phones.slice(1).map(async (phone) => {
      const { sessionId, magicCode } = stationLink.parse(
        await post(phones[0], sessions, { courseId, date: today, mode: 'mounted' }, user.id),
      )
      await post(
        phones[0],
        `${sessions}/${sessionId}/station`,
        {
          action: 'set_auto_approve',
          autoApprove: true,
        },
        user.id,
      )
      const paired = status.parse(await post(phone, `${stationPath}/pair`, { code: magicCode }))
      require(paired.date === today, 'Expected a station paired for the benchmark date')
      return sessionId
    }),
  )
  require(new Set(stationIds).size === stationCount, 'Expected three distinct stations')
  pages = await Promise.all(phones.map((phone) => phone.newPage()))
  await assertPersisted('setup', 0)
}

async function lanBytes() {
  const totals = await Promise.all(
    pages.map((page) => page.evaluate(() => window.hotspotProbe?.lanBytes() ?? 0)),
  )
  return totals.reduce((sum, total) => sum + total, 0)
}

function sanitizeRoutes(routes) {
  const sanitized = {}
  for (const [path, counters] of Object.entries(routes)) {
    const name = path
      .split(/[?#]/, 1)[0]
      .replace(
        /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|[A-Za-z0-9_-]{43,}/gi,
        ':id',
      )
    const totals = (sanitized[name] ??= { upload: 0, download: 0, requests: 0 })
    for (const key of Object.keys(totals)) totals[key] += counters[key]
  }
  return sanitized
}

async function measure(name, action) {
  checkpoint = name
  const previousLan = await lanBytes()
  const previous = meter.snapshot()
  const start = performance.now()
  const targetMs = name === 'startup' ? startupMs : name === 'recovery' ? recoveryMs : windowMs
  console.log(variant, name, targetMs)
  meter.phase(name)
  try {
    await action(start)
    const remaining = start + targetMs - performance.now()
    require(remaining >= 0, 'Work exceeded its fixed measurement window')
    await pause(remaining)
  } finally {
    const durationMs = Math.round(performance.now() - start)
    const { upload, download, requests, routes } = meter.delta(previous)
    report.phases[name] = {
      durationMs,
      targetMs,
      upload,
      download,
      requests,
      routes: sanitizeRoutes(routes),
      lanBytes: null,
    }
    try {
      report.phases[name].lanBytes = (await lanBytes()) - previousLan
    } finally {
      meter.phase('between-windows')
    }
  }
}

function withStations(action) {
  return Promise.all(pages.slice(1).map(action))
}

async function pwaReady(page) {
  await page.waitForFunction(
    async () => (await navigator.serviceWorker.getRegistration())?.active?.state === 'activated',
    undefined,
    { timeout: 45_000 },
  )
}

function stationIndicator(page) {
  return page.getByRole('status', { name: 'Connected devices · 1', exact: true })
}

async function assertLinks(timeout) {
  await expect(
    pages[0].getByRole('button', { name: 'Local network', exact: true }),
  ).toHaveAttribute('aria-description', hasPeers ? 'Connected devices · 3' : 'Local network', {
    timeout,
  })
  await withStations((page) =>
    expect(stationIndicator(page)).toHaveCount(hasPeers ? 1 : 0, { timeout }),
  )
}

async function assertPeerTotals(phase, expected) {
  if (hasPeers)
    await withStations((page) =>
      expect(stationIndicator(page)).toHaveText(`Unique ${expected}`, { timeout: 4500 }),
    )
  else await assertLinks(1500)
  report.checks[phase + 'PeerUnique'] = hasPeers ? expected : null
}

async function assertStillOnline() {
  const online = await Promise.all(pages.map((page) => page.evaluate(() => navigator.onLine)))
  report.checks.outageBrowserOnline = online.filter(Boolean).length
  require(online.every(Boolean), 'All four browsers must stay logically online')
}

async function queuesAre(expected, timeout) {
  await expect
    .poll(() => withStations((page) => page.evaluate(() => window.hotspotProbe.queueLength())), {
      timeout,
      intervals: [100, 250, 500],
    })
    .toEqual(Array(stationCount).fill(expected))
  await withStations((page) => {
    const waiting = page.getByText(/scans? waiting to send$/i)
    return expected
      ? expect(waiting).toHaveText(
          `${expected} ${expected === 1 ? 'scan waiting' : 'scans waiting'} to send`,
          { timeout },
        )
      : expect(waiting).toHaveCount(0, { timeout })
  })
}

async function scanRounds(phase, start, firstCard, rounds) {
  for (let round = 0; round < rounds; round += 1) {
    await pause(Math.max(0, start + 750 + round * 2500 - performance.now()))
    await withStations(async (page, index) => {
      const card = firstCard + round * stationCount + index
      const capture = { phase, station: index + 1, card }
      report.captures.push(capture)
      Object.assign(capture, await page.evaluate((card) => window.hotspotProbe.present(card), card))
      require(capture.paintedMs !== null &&
        capture.durableMs !== null &&
        capture.feedbackMs !==
          null, `Missing local capture feedback at station ${index + 1}, round ${round + 1}`)
    })
  }
}

async function readAcknowledgements(phase) {
  await withStations(async (page, index) => {
    const captures = report.captures.filter(
      (item) => item.station === index + 1 && item.phase === phase,
    )
    const timings = await page.evaluate(
      (cards) => cards.map((card) => window.hotspotProbe.observe(card)),
      captures.map(({ card }) => card),
    )
    captures.forEach((capture, offset) => Object.assign(capture, timings[offset]))
  })
  return report.captures.filter((item) => item.phase === phase && item.acknowledgedMs !== null)
    .length
}

async function assertPersisted(phase, expected) {
  const actual = dbState.parse(
    await sql(`
    SELECT json_build_object(
      'submissions', (SELECT coalesce(json_agg(json_build_array(station_id, student_id, kind, auto_approved) ORDER BY station_id, student_id),'[]')
        FROM qr_station_activity WHERE kind NOT IN ('enabled', 'connected')),
      'attendance', (SELECT coalesce(json_agg(json_build_array(student_id, payload->>'status') ORDER BY student_id),'[]')
        FROM events WHERE payload->>'kind'='attendance' AND payload->>'date'='${today}'
          AND enrollment_id IN (SELECT id FROM course_enrollments WHERE course_id='${courseId}'))
    )
  `),
  )
  const selected = cards.slice(0, expected)
  const submissions = selected.map(({ id }, index) => [
    stationIds[index % stationCount],
    id,
    'saved',
    true,
  ])
  const attendance = selected.map(({ id }) => [id, 'present'])
  const exact = (a, b) =>
    a
      .map((row) => JSON.stringify(row))
      .sort()
      .join('\n') ===
    b
      .map((row) => JSON.stringify(row))
      .sort()
      .join('\n')
  const result = {
    expected,
    submissions: actual.submissions.length,
    attendance: actual.attendance.length,
    exact: exact(actual.submissions, submissions) && exact(actual.attendance, attendance),
  }
  report.checks[phase + 'Persistence'] = result
  require(result.exact, 'PostgreSQL must contain exactly the expected station submissions and Present events')
}

try {
  require(report.variant &&
    report.profile &&
    process.argv.length === 8 &&
    [proxyPort, appPort].every((port) => Number.isInteger(port) && port > 0 && port < 65536) &&
    proxyPort !== appPort, 'Use LABEL PROXY_PORT APP_PORT DATABASE cloud|peers smoke|full')
  require(/^ashbal-perf(?:-[a-z0-9-]+)?-run-db$/.test(container ?? '') &&
    /^ashbal-perf(?:-[a-z0-9-]+)?-web$/.test(web ?? '') &&
    /^ashbal_run_[a-f0-9]{32}$/.test(database ?? '') &&
    password, 'Run against an isolated synthetic Docker fixture using run.ps1')
  await prepare()

  await measure('startup', async (start) => {
    checkpoint = 'startup workspace and paired station cameras'
    const admin = pages[0]
    await Promise.all([
      (async () => {
        await admin.goto(`/?page=app&tab=attendance&course=${courseId}&date=${today}`, {
          waitUntil: 'domcontentloaded',
        })
        await expect(admin.getByRole('button', { name: 'Local network', exact: true })).toBeVisible(
          { timeout: 45_000 },
        )
        await pwaReady(admin)
      })(),
      withStations(async (page) => {
        await page.goto(stationPath, { waitUntil: 'domcontentloaded' })
        await page
          .getByRole('button', { name: 'Start camera', exact: true })
          .click({ timeout: 45_000 })
        await page.waitForFunction(
          () => document.querySelector('video')?.readyState >= 2,
          undefined,
          { timeout: 25_000 },
        )
        await pwaReady(page)
      }),
    ])
    report.checks.startupUiReadyMs = Math.round(performance.now() - start)
    checkpoint = 'startup automatic network indicators'
    await assertLinks(90_000)
    report.checks.networkReadyMs = Math.round(performance.now() - start)
    report.checks.connectedStations = hasPeers ? stationCount : 0
  })

  const activeCards = activeRounds * stationCount
  const checkQueuesDrained = async (phase, capturePhase, expected, timeout) => {
    await queuesAre(0, timeout)
    const acknowledged = await readAcknowledgements(capturePhase)
    report.checks[phase + 'CloudAcknowledgements'] = acknowledged
    require(acknowledged === expected, 'Every card must receive a successful cloud acknowledgement')
    report.checks[phase + 'QueuesDrained'] = true
  }

  await measure('idle', async () => {})
  await measure('active', async (start) => {
    checkpoint = 'active captures and cloud delivery'
    await scanRounds('active', start, 0, activeRounds)
    await checkQueuesDrained('active', 'active', activeCards, 6000)
    await assertPeerTotals('active', activeCards)
    await assertPersisted('active', activeCards)
  })
  await measure('outage', async (start) => {
    await meter.offline(true)
    checkpoint = 'outage captures and pending cloud queues'
    await assertStillOnline()
    await scanRounds('outage', start, activeCards, outageRounds)
    await queuesAre(outageRounds, 2500)
    report.checks.outageQueuedPerStation = outageRounds
    checkpoint = 'outage peer totals and cloud persistence'
    await assertPeerTotals('outage', cardCount)
    await pause(Math.max(0, start + windowMs - 2500 - performance.now()))
    const acknowledged = await readAcknowledgements('outage')
    report.checks.outageCloudAcknowledgements = acknowledged
    require(acknowledged === 0, 'Outage cards must wait for the cloud')
    await assertPersisted('outage', activeCards)
  })
  await measure('recovery', async () => {
    await meter.offline(false)
    checkpoint = 'recovery automatic cloud delivery'
    await checkQueuesDrained('recovery', 'outage', outageRounds * stationCount, recoveryMs - 3000)
  })

  checkpoint = 'final persistence and traffic checks'
  await assertPersisted('recovery', cardCount)
  await assertLinks(2000)
  const peerRoutes = [
    '/api/peers/authorize',
    '/api/peers/rendezvous',
    `${stationPath}/peers/authorize`,
    `${stationPath}/peers/rendezvous`,
  ]
  if (hasPeers) {
    require(peerRoutes.every(
      (path) => report.phases.startup.routes[path]?.requests > 0,
    ), 'Startup must exercise real peer authorization and rendezvous')
    require(report.phases.outage.lanBytes >
      0, 'Connected stations must send LAN payload during the outage')
  } else {
    require(Object.values(report.phases).every(
      ({ routes, lanBytes }) =>
        lanBytes === 0 && peerRoutes.every((path) => !routes[path]?.requests),
    ), 'The cloud arm must stay free of automatic peer requests and LAN payload')
  }
  report.passed = true
} catch (error) {
  // Avoid persisting locator dumps, browser URLs, credentials or card values.
  report.error = {
    checkpoint,
    message:
      error instanceof BenchmarkError
        ? error.message
        : `${error?.name ?? 'UnknownError'} during benchmark check`,
  }
} finally {
  const cleanup = await Promise.allSettled([browser?.close(), meter?.close()])
  if (cleanup.some(({ status }) => status === 'rejected')) {
    report.cleanupFailed = true
    report.passed = false
  }
  report.captures.sort((a, b) => a.card - b.card)
  await mkdir(output, { recursive: true })
  await writeFile(`${output}/${label}-hotspot.json`, JSON.stringify(report, null, 2) + '\n')
}
if (!report.passed) {
  console.error(
    report.error
      ? `${report.error.checkpoint}: ${report.error.message}`
      : 'Hotspot benchmark cleanup failed',
  )
  process.exitCode = 1
}
