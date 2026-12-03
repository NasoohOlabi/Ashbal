import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { writeFile } from 'node:fs/promises'
import { setTimeout as pause } from 'node:timers/promises'
import { chromium, devices, expect } from '@playwright/test'
import { create } from 'qrcode'
import { z } from 'zod'
import { startMeter } from './meter.mjs'

const [label, proxyPort, appPort, database] = process.argv.slice(2)
const { ASHBAL_PERF_DB: container, ASHBAL_PERF_PASSWORD: password } = process.env
assert.match(label ?? '', /^[a-z0-9-]+$/)
assert.match(container ?? '', /^ashbal-perf(?:-[a-z0-9-]+)?-run-db$/)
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
  profiles: models,
  cpuSlowdown: 2,
  network: { hplus, severe },
  distinctCards,
  checks,
  captures,
  transitions,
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
const meter = await startMeter(
  Number(proxyPort),
  Number(appPort),
  (request, _reply, headers) =>
    blackhole &&
    headers['x-ashbal-benchmark'] === '4' &&
    [`${stationPath}/scan`, `${stationPath}/status`].includes(request.path),
  (response) => {
    if (!loseReply || response.status !== 200 || response.path !== `${stationPath}/scan`)
      return false
    loseReply = false
    return true
  },
)
const browser = await chromium.launch()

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
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: 2 })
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
      await page.evaluate((card) => {
        document.body.dataset.benchmarkCard = String(card)
      }, card)
    },
    async clear() {
      await page.evaluate(() => delete document.body.dataset.benchmarkCard)
    },
  }
}

async function showCard(device, card, phase) {
  const { page, index } = device
  const feedback = () =>
    page.evaluate(async () => {
      const text = document.body.innerText
      // Uploads can drain the previous card while the next is being captured.
      // The durable next sequence tracks captures even if the waiting count stays fixed.
      let nextSequence = 0
      if ((await indexedDB.databases()).some(({ name }) => name === 'ashbal-qr-station')) {
        nextSequence = await new Promise((resolve, reject) => {
          const opening = indexedDB.open('ashbal-qr-station')
          opening.onerror = () => reject(opening.error)
          opening.onsuccess = () => {
            const db = opening.result
            const transaction = db.transaction('station')
            const read = transaction.objectStore('station').get('queue')
            transaction.oncomplete = () => {
              db.close()
              resolve(read.result?.station?.nextSequence ?? 0)
            }
            transaction.onabort = () => {
              db.close()
              reject(transaction.error)
            }
          }
        })
      }
      return {
        nextSequence,
        saved: text.includes('Saved on this device. Waiting to send.'),
        submitted: text.includes('Submitted for review'),
      }
    })
  const before = await feedback()
  const from = performance.now()
  await device.present(card)
  let feedbackMs = null
  try {
    await expect
      .poll(
        async () => {
          const after = await feedback()
          return (
            (after.nextSequence > before.nextSequence && (after.saved || after.submitted)) ||
            (!before.nextSequence && !before.submitted && after.submitted)
          )
        },
        { timeout: 1450, intervals: [100] },
      )
      .toBe(true)
    feedbackMs = Math.round(performance.now() - from)
  } catch (error) {
    if (error.name !== 'Error') throw error
  } finally {
    captures.push({ station: index + 1, card, phase, feedbackMs })
    await device.clear()
    await pause(900)
  }
}

let failure
try {
  let control
  let reviewer
  let stationIds
  let stations
  let cardIds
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
        return { size: modules.size, modules: Array.from(modules.data) }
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
  const attendance = () =>
    JSON.parse(
      sql(`
    SELECT coalesce(json_agg(json_build_array(student_id, payload->>'status') ORDER BY student_id),'[]')
    FROM events WHERE payload->>'kind'='attendance' AND payload->>'date'='${today}'
      AND enrollment_id IN (SELECT id FROM course_enrollments WHERE course_id='${courseId}')
  `),
    )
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
      assert.ok(
        captures.filter(({ phase, feedbackMs }) => phase === 'flaky' && feedbackMs !== null)
          .length === 32,
        'Every damaged-link scan must show feedback within 1.45 seconds',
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
      const byStation = JSON.parse(
        sql(`
        SELECT json_object_agg(station_id, students) FROM (
          SELECT station_id, json_agg(student_id ORDER BY student_id) AS students
          FROM qr_station_activity WHERE kind='pending' GROUP BY station_id
        ) submissions
      `),
      )
      const duplicate = cardIds.at(-1).id
      for (const [index, id] of stationIds.entries()) {
        const cards = cardIds.slice(4 + index * offlineRounds, 4 + (index + 1) * offlineRounds)
        assert.deepEqual(
          byStation[id],
          [cardIds[index].id, ...cards.map(({ id }) => id), duplicate].sort(),
        )
      }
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
      report.persistedEvents = attendance().length
      assert.deepEqual(await counts(), [0, 0, 0, 0])
      assert.deepEqual(
        attendance(),
        cardIds.map(({ id }) => [id, 'present']),
      )
    },
    { diagnostic: true },
  )
} catch (error) {
  failure = error
} finally {
  await browser.close()
  await meter.close()
  report.scanRequests = meter.samples.filter(({ path }) => path === `${stationPath}/scan`)
  await writeFile(
    `.artifacts/performance/${label}-qr-stations.json`,
    JSON.stringify(report, null, 2) + '\n',
  )
}
if (failure) throw failure
assert.equal(checks.filter(({ passed }) => !passed).length, 0, 'See the saved QR stations report')
