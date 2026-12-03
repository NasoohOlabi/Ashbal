import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFile, writeFile } from 'node:fs/promises'
import { availableParallelism, platform, release } from 'node:os'
import { setTimeout as pause } from 'node:timers/promises'
import { chromium, devices, expect } from '@playwright/test'
import { create } from 'qrcode'
import { z } from 'zod'
import { startMeter } from './meter.mjs'
import { sampleResources } from './resources.mjs'

const [label, proxyPort, appPort, database] = process.argv.slice(2)
const {
  ASHBAL_PERF_DB: container,
  ASHBAL_PERF_WEB: web,
  ASHBAL_PERF_PASSWORD: password,
} = process.env
assert.match(label ?? '', /^[a-z0-9-]+$/)
assert.match(container ?? '', /^ashbal-perf(?:-[a-z0-9-]+)?-run-db$/)
assert.match(web ?? '', /^ashbal-perf(?:-[a-z0-9-]+)?-web$/)
assert.match(database ?? '', /^ashbal_run_[a-f0-9]{32}$/)
assert.ok(password, 'Run via run.ps1 -Mode qr-stations')
const origin = 'http://127.0.0.1:' + Number(proxyPort)
const sessions = '/api/attendance/qr/sessions'
const stationPath = '/attendance-station'
const today = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Damascus' })
const courseHash = createHash('md5').update('course-1').digest('hex')
const courseId = (
  courseHash.slice(0, 12) +
  '4' +
  courseHash.slice(13, 16) +
  '8' +
  courseHash.slice(17)
).replace(/^(........)(....)(....)(....)(............)$/, '$1-$2-$3-$4-$5')
const hplus = { offline: false, latency: 600, downloadThroughput: 50_000, uploadThroughput: 12_500 }
const severe = { offline: false, latency: 2000, downloadThroughput: 6000, uploadThroughput: 1500 }
const models = ['Pixel 7', 'iPhone 13', 'iPhone SE', 'iPad Mini']
const cpuSlowdown = 2
const feedbackBudgetMs = 1450
const offlineRounds = 8
const distinctCards = models.length * (offlineRounds + 1) + 1
const checks = []
const captures = []
const transitions = []
const startedAt = performance.now()
const elapsed = () => Math.round(performance.now() - startedAt)
const report = {
  label,
  date: today,
  protocol: 'ashbal-qr-stations-v2',
  profiles: models,
  cpuSlowdown,
  feedbackBudgetMs,
  network: { hplus, severe },
  distinctCards,
  checks,
  captures,
  transitions,
  delivery: { submissions: null, attendance: null },
}

function sql(query) {
  return execFileSync(
    'docker',
    [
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
    ],
    { encoding: 'utf8' },
  ).trim()
}

function dockerValue(args) {
  return execFileSync('docker', args, { encoding: 'utf8' }).trim()
}

function containerProfile(name) {
  const [imageId, nanoCpus, memory] = dockerValue([
    'inspect',
    '--format',
    '{{.Image}} {{.HostConfig.NanoCpus}} {{.HostConfig.Memory}}',
    name,
  ]).split(' ')
  return { imageId, cpus: Number(nanoCpus) / 1e9, memoryBytes: Number(memory) }
}

function diskFootprint() {
  return JSON.parse(
    sql(`SELECT json_build_object(
      'databaseBytes', pg_database_size(current_database()),
      'walBytes', (SELECT coalesce(sum(size), 0) FROM pg_ls_waldir()),
      'stationRelationBytes', pg_total_relation_size('qr_scan_sessions')
        + pg_total_relation_size('qr_station_activity')
    )`),
  )
}

function resourceUsage(samples) {
  const first = samples[0]
  const last = samples.at(-1)
  function usage(role) {
    const delta = (key) => {
      const start = first[role]?.[key]
      const end = last[role]?.[key]
      return Number.isFinite(start) && Number.isFinite(end) ? end - start : null
    }
    const cpuUsec = delta('usage_usec')
    return {
      cpuSeconds: cpuUsec === null ? null : cpuUsec / 1e6,
      ioReadBytes: delta('io_read_bytes'),
      ioWriteBytes: delta('io_write_bytes'),
    }
  }
  return {
    durationMs: last.time - first.time,
    web: usage('web'),
    database: usage('database'),
    samples,
  }
}

function transfer(samples) {
  return {
    requests: samples.length,
    completed: samples.filter(({ finished }) => finished).length,
    blackholed: samples.filter(({ blackholed }) => blackholed).length,
    droppedResponses: samples.filter(({ responseDropped }) => responseDropped).length,
    uploadBytes: samples.reduce((sum, { sent }) => sum + sent, 0),
    downloadBytes: samples.reduce(
      (sum, { received, responseDropped }) => sum + (responseDropped ? 0 : received),
      0,
    ),
  }
}

async function json(api, path, body) {
  const res = body === undefined ? await api.get(path) : await api.post(path, { data: body })
  assert.ok(res.ok(), `${res.status()} for ${path.replace(/\?.*/, '')}`)
  return res.json()
}

async function check(name, run, { diagnostic = false } = {}) {
  console.log(name)
  const start = performance.now()
  try {
    await run()
    checks.push({ name, passed: true, ms: Math.round(performance.now() - start) })
  } catch (error) {
    checks.push({
      name,
      passed: false,
      ms: Math.round(performance.now() - start),
      diagnostic,
      error: String(error).slice(0, 900),
    })
    if (!diagnostic) throw error
  }
}

let blackhole = false
let loseReply = false
let meter
let browser

async function owner() {
  const context = await browser.newContext({ baseURL: origin, extraHTTPHeaders: { origin } })
  const identity = z
    .object({ user: z.object({ id: z.uuid() }) })
    .parse(
      await json(context.request, '/api/auth/sign-in/phone', { phone: '+12025551000', password }),
    )
  return { context, id: identity.user.id }
}

async function station(index, magicCode, patterns) {
  const context = await browser.newContext({
    ...devices[models[index]],
    baseURL: origin,
    locale: 'en-US',
    extraHTTPHeaders: { 'x-ashbal-benchmark': String(index + 1) },
  })
  await context.addInitScript((patterns) => {
    localStorage.setItem('halaqa-language-preference', 'en')
    const observations = new Map(patterns.map(({ token }) => [token, {}]))
    function observe(token, field) {
      const observation = observations.get(token)
      if (observation && observation[field] === undefined) observation[field] = performance.now()
    }
    // Attribute queue commits and legacy online replies to the exact card payload.
    const put = IDBObjectStore.prototype.put
    IDBObjectStore.prototype.put = function (value, ...key) {
      const request = put.call(this, value, ...key)
      if (
        this.transaction.db.name === 'ashbal-qr-station' &&
        this.name === 'station' &&
        Array.isArray(value?.scans)
      ) {
        this.transaction.addEventListener(
          'complete',
          () => {
            for (const { qr } of value.scans) observe(qr, 'durableAt')
          },
          { once: true },
        )
      }
      return request
    }
    const fetch = window.fetch.bind(window)
    window.fetch = async (input, init) => {
      const response = await fetch(input, init)
      if (input === '/attendance-station/scan' && response.ok && typeof init?.body === 'string') {
        const { qr } = JSON.parse(init.body)
        const json = response.json.bind(response)
        response.json = async () => {
          const result = await json()
          if (result?.outcome === 'submitted') observe(qr, 'acknowledgedAt')
          return result
        }
      }
      return response
    }
    window.measureBenchmarkCard = (card, budgetMs) =>
      new Promise((resolve) => {
        const observation = observations.get(patterns[card].token)
        const startedAt = performance.now()
        const sinceStart = (at) => (at >= startedAt ? at - startedAt : null)
        document.body.dataset.benchmarkCard = String(card)
        function sample() {
          const { paintedAt, durableAt, acknowledgedAt } = observation
          const text = document.querySelector('.qr-station [role="status"]')?.textContent?.trim()
          const elapsedMs = performance.now() - startedAt
          const feedback =
            (durableAt >= startedAt && text === 'Saved on this device. Waiting to send.') ||
            (acknowledgedAt >= startedAt && text === 'Submitted for review')
          if (!feedback && elapsedMs < budgetMs) {
            setTimeout(sample, Math.min(100, budgetMs - elapsedMs))
            return
          }
          resolve({
            paintedMs: sinceStart(paintedAt),
            durableMs: sinceStart(durableAt),
            acknowledgedMs: sinceStart(acknowledgedAt),
            feedbackMs: feedback ? elapsedMs : null,
          })
        }
        sample()
      })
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
          const pattern = patterns[document.body.dataset.benchmarkCard]
          if (pattern) {
            ctx.fillStyle = '#000'
            const scale = Math.floor(canvas.width / (pattern.size + 8))
            for (let y = 0; y < pattern.size; y += 1) {
              for (let x = 0; x < pattern.size; x += 1) {
                if (pattern.modules[y * pattern.size + x])
                  ctx.fillRect((4 + x) * scale, (4 + y) * scale, scale, scale)
              }
            }
            observe(pattern.token, 'paintedAt')
          }
          requestAnimationFrame(paint)
        }
        paint()
        return stream
      },
    })
  }, patterns)
  const page = await context.newPage()
  const cdp = await context.newCDPSession(page)
  await cdp.send('Network.enable')
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: cpuSlowdown })
  async function network(mode) {
    await context.setOffline(mode === 'offline')
    await cdp.send('Network.emulateNetworkConditions', {
      ...(mode === 'severe' ? severe : hplus),
      offline: mode === 'offline',
    })
    transitions.push({ station: index + 1, mode, atMs: elapsed() })
  }
  await network('hplus')
  await page.goto(`${stationPath}#station=${magicCode}`, { waitUntil: 'domcontentloaded' })
  await page.getByRole('button', { name: 'Connect station' }).click({ timeout: 45_000 })
  const start = page.getByRole('button', { name: 'Start camera' })
  await start.click({ timeout: 45_000 })
  await expect
    .poll(() => page.locator('video').evaluate((video) => video.readyState), { timeout: 25_000 })
    .toBeGreaterThan(1)
  await page.waitForFunction(
    async () => (await navigator.serviceWorker.getRegistration())?.active?.state === 'activated',
    undefined,
    { timeout: 75_000 },
  )
  return {
    page,
    index,
    network,
    async present(card) {
      return page.evaluate(({ card, budgetMs }) => window.measureBenchmarkCard(card, budgetMs), {
        card,
        budgetMs: feedbackBudgetMs,
      })
    },
    async clear() {
      await page.evaluate(() => delete document.body.dataset.benchmarkCard)
    },
  }
}

async function showCard(device, card, phase) {
  const capture = { station: device.index + 1, card, phase }
  captures.push(capture)
  try {
    Object.assign(capture, await device.present(card))
    if (capture.paintedMs === null)
      capture.probeError = 'The synthetic camera did not paint the card'
  } catch (error) {
    capture.probeError = String(error).slice(0, 900)
  } finally {
    try {
      await device.clear()
    } catch (error) {
      capture.probeError ??= String(error).slice(0, 900)
    }
    await pause(900)
  }
}

let failure
let stopResources
let stationIds
let cardIds

const attendance = () =>
  JSON.parse(
    sql(`
    SELECT coalesce(json_agg(json_build_array(student_id, payload->>'status') ORDER BY student_id),'[]')
    FROM events WHERE payload->>'kind'='attendance' AND payload->>'date'='${today}'
      AND enrollment_id IN (SELECT id FROM course_enrollments WHERE course_id='${courseId}')
  `),
  )

function reviewSubmissions() {
  const byStation = JSON.parse(
    sql(`
      SELECT coalesce(json_object_agg(station_id, students), '{}') FROM (
        SELECT station_id, json_agg(student_id ORDER BY student_id) AS students
        FROM qr_station_activity WHERE kind='pending' GROUP BY station_id
      ) submissions
    `),
  )
  const sharedCard = cardIds.length - 1
  const expected = models.length * (offlineRounds + 2)
  const observed = Object.values(byStation).reduce((sum, students) => sum + students.length, 0)
  const missing = stationIds.flatMap((id, index) => {
    const first = models.length + index * offlineRounds
    return [
      index,
      ...Array.from({ length: offlineRounds }, (_, offset) => first + offset),
      sharedCard,
    ]
      .filter((card) => !byStation[id]?.includes(cardIds[card].id))
      .map((card) => ({ station: index + 1, card }))
  })
  return { expected, observed, missing, unexpected: observed - expected + missing.length }
}

try {
  assert.equal(
    dockerValue(['port', web, '3000/tcp']),
    `127.0.0.1:${Number(appPort)}`,
    'The app port must belong to the isolated benchmark container',
  )
  report.environment = {
    os: `${platform()} ${release()}`,
    hostParallelism: availableParallelism(),
    node: process.version,
    docker: dockerValue(['version', '--format', '{{.Server.Version}}']),
    dockerResources: dockerValue(['info', '--format', '{{.NCPU}} CPUs; {{.MemTotal}} bytes']),
    web: containerProfile(web),
    database: containerProfile(container),
  }
  report.harnessSha256 = createHash('sha256')
    .update(await readFile(new URL(import.meta.url)))
    .update(await readFile(new URL('./meter.mjs', import.meta.url)))
    .update(await readFile(new URL('./resources.mjs', import.meta.url)))
    .digest('hex')
  report.fixture = {
    profile: 'large',
    generatorSha256: createHash('sha256')
      .update(await readFile(new URL('./fixture.sql', import.meta.url)))
      .digest('hex'),
    ...JSON.parse(
      sql(`SELECT json_build_object(
        'students', (SELECT count(*) FROM students),
        'events', (SELECT count(*) FROM events),
        'courseEnrollments', (SELECT count(*) FROM course_enrollments WHERE course_id='${courseId}')
      )`),
    ),
  }
  report.disk = {
    appImageBytes: Number(
      dockerValue(['image', 'inspect', '--format', '{{.Size}}', report.environment.web.imageId]),
    ),
    before: diskFootprint(),
    after: null,
  }
  stopResources = await sampleResources()
  meter = await startMeter(
    Number(proxyPort),
    Number(appPort),
    (request, reply, headers) => {
      const station = Number(headers?.['x-ashbal-benchmark'])
      if (Number.isInteger(station) && station >= 1 && station <= models.length)
        request.station = station
      if (
        !blackhole ||
        station !== 4 ||
        ![`${stationPath}/scan`, `${stationPath}/status`].includes(request.path)
      )
        return false
      request.blackholed = true
      reply.req.on('data', (chunk) => (request.sent += chunk.length))
      return true
    },
    (response) => {
      if (!loseReply || response.status !== 200 || response.path !== `${stationPath}/scan`)
        return false
      loseReply = false
      return true
    },
  )
  browser = await chromium.launch()
  report.environment.chromium = browser.version()
  let control
  let reviewer
  let stations
  await check(
    'Two sign-ins for one owner, four station links, four H+ camera sessions',
    async () => {
      const [first, second] = await Promise.all([owner(), owner()])
      assert.equal(first.id, second.id)
      const headers = { origin, 'X-User-Id': first.id }
      const createApi = (owner) => ({
        get: (path) => owner.context.request.get(path, { headers }),
        post: (path, options) => owner.context.request.post(path, { ...options, headers }),
      })
      control = createApi(first)
      reviewer = createApi(second)
      const [firstSession, secondSession] = await Promise.all(
        [first, second].map(
          async (owner) =>
            (await owner.context.cookies()).find(({ name }) => name.endsWith('session_token'))
              ?.value,
        ),
      )
      assert.ok(
        firstSession && secondSession && firstSession !== secondSession,
        'Expected separate auth sessions',
      )
      cardIds = z
        .array(z.object({ id: z.uuid(), qr: z.string().regex(/^ABQ1\.[A-Za-z0-9_-]{22}$/) }))
        .parse(
          JSON.parse(
            sql(`
      WITH sample AS (
        SELECT s.id FROM students s JOIN course_enrollments e ON e.student_id=s.id
        WHERE s.active AND e.active AND e.course_id='${courseId}' ORDER BY s.id LIMIT ${distinctCards}
      ), cards AS (
        UPDATE students SET qr_token='ABQ1.' || translate(rtrim(encode(uuid_send(students.id), 'base64'), '='), '+/', '-_')
        FROM sample WHERE students.id=sample.id RETURNING students.id, qr_token
      )
      SELECT json_agg(json_build_object('id', id, 'qr', qr_token) ORDER BY id) FROM cards
    `),
          ),
        )
      assert.equal(cardIds.length, distinctCards)
      const patterns = cardIds.map(({ qr }) => {
        const { modules } = create(qr, { errorCorrectionLevel: 'M' })
        return { token: qr, size: modules.size, modules: Array.from(modules.data) }
      })
      const created = await Promise.all(
        models.map((_, index) =>
          json(index % 2 ? reviewer : control, sessions, {
            courseId,
            date: today,
            mode: 'mounted',
          }).then((result) =>
            z.object({ sessionId: z.uuid(), magicCode: z.base64url().length(43) }).parse(result),
          ),
        ),
      )
      stationIds = created.map(({ sessionId }) => sessionId)
      assert.equal(new Set(stationIds).size, models.length)
      stations = await Promise.all(
        created.map(({ magicCode }, index) => station(index, magicCode, patterns)),
      )
    },
  )

  const reviews = () =>
    Promise.all(
      stationIds.map((id) =>
        json(reviewer, `${sessions}/${id}/review`).then((result) =>
          z
            .object({ pendingCount: z.number().int(), through: z.string().nullable() })
            .parse(result),
        ),
      ),
    )
  const counts = async () => (await reviews()).map(({ pendingCount }) => pendingCount)
  const allStations = (action) => Promise.all(stations.map(action))
  const queuesDrained = () =>
    allStations(({ page }) =>
      expect(page.getByText(/scans? waiting to send$/i)).toHaveCount(0, { timeout: 20_000 }),
    )

  await check('All stations submit one card on H+', async () => {
    meter.phase('hplus')
    await allStations((device) => showCard(device, device.index, 'hplus'))
    await expect.poll(counts, { timeout: 15_000 }).toEqual([1, 1, 1, 1])
  })
  await pause(1400)

  await check(
    'Scan through disconnection, repeated link changes, and blackholed HTTP',
    async () => {
      meter.phase('flaky')
      blackhole = true
      await allStations((device) => device.network(device.index < 2 ? 'offline' : 'severe'))
      const faultStarted = performance.now()
      await allStations(async (device) => {
        for (let round = 0; round < offlineRounds; round += 1) {
          if (device.index === 1 && round === 2) await device.network('hplus')
          if (device.index === 1 && round === 4) await device.network('offline')
          if (device.index === 2 && round === 3) await device.network('offline')
          if (device.index === 2 && round === 6) await device.network('severe')
          await showCard(device, 4 + device.index * offlineRounds + round, 'flaky')
        }
      })
      await pause(Math.max(0, 18_000 - (performance.now() - faultStarted)))
      await expect.poll(() => counts().then(([isolated]) => isolated)).toBe(1)
      await expect.poll(() => counts().then((items) => items[3])).toBe(1)
      assert.equal(
        captures.filter(
          ({ phase, feedbackMs, probeError }) =>
            phase === 'flaky' &&
            !probeError &&
            feedbackMs !== null &&
            feedbackMs <= feedbackBudgetMs,
        ).length,
        models.length * offlineRounds,
        `Every damaged-link scan must show feedback within ${feedbackBudgetMs} ms`,
      )
    },
    { diagnostic: true },
  )

  await check(
    'Reload one offline station and recover its local queue',
    async () => {
      const { page } = stations[0]
      await page.reload({ waitUntil: 'domcontentloaded', timeout: 8000 })
      await expect(page.getByText(/8 scans waiting to send/i)).toBeVisible({ timeout: 5000 })
      await page.getByRole('button', { name: 'Start camera' }).click({ timeout: 5000 })
      await expect
        .poll(() => page.locator('video').evaluate((video) => video.readyState))
        .toBeGreaterThan(1)
    },
    { diagnostic: true },
  )

  await check(
    'All queued cards reach review automatically after reconnect',
    async () => {
      meter.phase('reconnect')
      blackhole = false
      await allStations((device) => device.network('hplus'))
      await expect.poll(counts, { timeout: 75_000 }).toEqual([9, 9, 9, 9])
      await queuesDrained()
    },
    { diagnostic: true },
  )

  await check(
    'One committed acknowledgement lost, same card scanned at all four stations',
    async () => {
      meter.phase('lost-ack')
      loseReply = true
      await allStations((device) => showCard(device, distinctCards - 1, 'lost-ack'))
      await expect.poll(counts, { timeout: 35_000 }).toEqual([10, 10, 10, 10])
      await queuesDrained()
      assert.equal(meter.samples.filter(({ responseDropped }) => responseDropped).length, 1)
      assert.equal(
        meter.samples.filter(
          ({ phase, path, finished, status }) =>
            phase === 'lost-ack' && path === `${stationPath}/scan` && finished && status === 200,
        ).length,
        4,
      )
      assert.deepEqual(attendance(), [], 'A station may only submit review records')
      report.delivery.submissions = reviewSubmissions()
      assert.deepEqual(report.delivery.submissions.missing, [])
      assert.equal(report.delivery.submissions.unexpected, 0)
    },
    { diagnostic: true },
  )

  await check(
    'Concurrent approvals yield one Present event per card',
    async () => {
      const queue = await reviews()
      const decision = async (id, { through }) =>
        through &&
        json(control, `${sessions}/${id}/review`, {
          decision: 'approve',
          target: { kind: 'all', through },
        })
      const decisions = await Promise.allSettled(
        stationIds.map((id, index) => decision(id, queue[index])),
      )
      report.approvalFailures = decisions.filter(({ status }) => status === 'rejected').length
      const persisted = attendance()
      report.persistedEvents = persisted.length
      const present = new Set(persisted.filter(([, mark]) => mark === 'present').map(([id]) => id))
      const missing = cardIds.flatMap(({ id }, index) => (present.has(id) ? [] : [index]))
      report.delivery.attendance = {
        expected: cardIds.length,
        observed: persisted.length,
        missing,
        unexpected: persisted.length - cardIds.length + missing.length,
      }
      assert.deepEqual(await counts(), [0, 0, 0, 0])
      assert.deepEqual(
        persisted,
        cardIds.map(({ id }) => [id, 'present']),
      )
    },
    { diagnostic: true },
  )
} catch (error) {
  failure = error
} finally {
  const measurementErrors = []
  async function finish(name, measure) {
    try {
      await measure()
    } catch (error) {
      measurementErrors.push({ name, error: String(error).slice(0, 900) })
    }
  }
  if (stopResources)
    await finish('resource usage', async () => {
      report.resources = resourceUsage(await stopResources())
    })
  await finish('close browser', () => browser?.close())
  await finish('close meter', () => meter?.close())
  if (report.disk)
    await finish('disk footprint', () => {
      report.disk.after = diskFootprint()
    })
  if (stationIds && cardIds && !report.delivery.submissions)
    await finish('review submissions', () => {
      report.delivery.submissions = reviewSubmissions()
    })
  const samples = meter?.samples ?? []
  report.scanRequests = samples.filter(({ path }) => path === `${stationPath}/scan`)
  const phases = [...new Set(samples.map(({ phase }) => phase))]
  const fromStation = ({ station, path }) => station || path.startsWith(stationPath)
  report.transfer = {
    station: transfer(samples.filter(fromStation)),
    other: transfer(samples.filter((sample) => !fromStation(sample))),
    byPhase: Object.fromEntries(
      phases.map((name) => [name, transfer(samples.filter(({ phase }) => phase === name))]),
    ),
  }
  const misses = captures
    .filter(
      ({ feedbackMs, probeError }) =>
        !probeError && (feedbackMs === null || feedbackMs > feedbackBudgetMs),
    )
    .map(({ station, card, phase }) => ({ station, card, phase }))
  const submissions = report.delivery.submissions
  report.timing = {
    expectedPresentations: models.length * (offlineRounds + 2),
    attempted: captures.length,
    probeErrors: captures.filter(({ probeError }) => probeError).length,
    misses,
    missesDelivered:
      submissions &&
      misses.filter(
        ({ station, card }) =>
          !submissions.missing.some(
            (missing) => missing.station === station && missing.card === card,
          ),
      ).length,
  }
  if (failure) report.error = String(failure).slice(0, 900)
  if (measurementErrors.length) report.measurementErrors = measurementErrors
  await writeFile(
    `.artifacts/performance/${label}-qr-stations.json`,
    JSON.stringify(report, null, 2) + '\n',
  )
}
if (failure) throw failure
assert.equal(report.measurementErrors?.length ?? 0, 0, 'See the saved QR measurement errors')
assert.equal(
  report.timing.attempted,
  report.timing.expectedPresentations,
  'Missing card presentations',
)
assert.equal(report.timing.probeErrors, 0, 'See the saved QR presentation probe errors')
assert.equal(checks.filter(({ passed }) => !passed).length, 0, 'See the saved QR stations report')
