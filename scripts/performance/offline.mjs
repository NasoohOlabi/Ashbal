import { execFileSync } from 'node:child_process'
import { mkdir, writeFile, readFile, rename } from 'node:fs/promises'
import { setTimeout as delay } from 'node:timers/promises'
import { stripVTControlCharacters } from 'node:util'
import { chromium, firefox, webkit, devices, expect } from '@playwright/test'
import { startMeter } from './meter.mjs'
import { scenarios } from './offline-scenarios.mjs'
import { finishOfflineWorker, partitionCases, readShard } from './offline-matrix.ts'

const [label, proxyArg, appArg, fixture] = process.argv.slice(2)
const proxyPort = Number(proxyArg)
const appPort = Number(appArg)
const password = process.env.ASHBAL_PERF_PASSWORD
const web = process.env.ASHBAL_PERF_WEB ?? ''
const database = process.env.ASHBAL_PERF_DB ?? ''
const device = process.env.ASHBAL_PERF_OFFLINE_DEVICE ?? 'phone'
const filter = new RegExp(process.env.ASHBAL_PERF_OFFLINE_FILTER ?? '.')
if (
  !/^[a-z0-9-]+$/.test(label ?? '') ||
  ![proxyPort, appPort].every((port) => Number.isInteger(port) && port > 0 && port <= 65535) ||
  proxyPort === appPort ||
  !password ||
  !/^ashbal-perf-(?:[a-z0-9-]+-)?web$/.test(web) ||
  !/^ashbal-perf-(?:[a-z0-9-]+-)?run-db$/.test(database) ||
  !['small', 'large'].includes(fixture) ||
  !['phone', 'desktop'].includes(device)
)
  throw new Error('Use run.ps1 -Mode offline with an isolated synthetic database')
if (
  execFileSync('docker', ['port', web, '3000/tcp'], { encoding: 'utf8' }).trim() !==
  `127.0.0.1:${appPort}`
)
  throw new Error('The app port must belong to the isolated benchmark container')
const imageId = execFileSync('docker', ['inspect', '--format', '{{.Image}}', web], {
  encoding: 'utf8',
}).trim()

const engine = process.env.ASHBAL_PERF_BROWSER ?? 'chromium'
if (!['chromium', 'firefox', 'webkit'].includes(engine))
  throw new Error('Unsupported offline browser')
const launcher = { chromium, firefox, webkit }[engine]
const shard = process.env.ASHBAL_PERF_SHARD ?? '0'
const count = Number(process.env.ASHBAL_PERF_WORKERS ?? 1)
const { isolated, parallel } = partitionCases(scenarios, count, filter)
const selected = shard === 'isolated' ? isolated : parallel[Number(shard)]
if (!selected?.length) throw new Error('The offline worker selected no cases')

const actionMs = 1000
const restartMs = 6000
const syncMs = 12000
const setupMs = 12000
const budget = { actionMs, restartMs, syncMs }
const check = expect.configure({ timeout: setupMs })
const output = '.artifacts/performance/'
const origin = `http://127.0.0.1:${proxyPort}`
const results = []
const logins = new Map()
let network = 'online'
const suspended = new Set()
const meter = await startMeter(proxyPort, appPort, (record, response) => {
  if (network === 'online') return false
  if (network === 'stalled' && !record.path.startsWith('/api/')) return false
  record.fault = network
  if (network === 'offline') response.destroy()
  else {
    suspended.add(response)
    response.on('close', () => suspended.delete(response))
  }
  return true
})
let browser

function errorText(error) {
  return stripVTControlCharacters(String(error))
    .replaceAll(password, '[fixture password]')
    .slice(0, 900)
}

async function newContext(storageState) {
  const options =
    device === 'phone' ? devices['iPhone 13'] : { viewport: { width: 1440, height: 900 } }
  const context = await browser.newContext({
    ...options,
    ...(engine === 'firefox' ? { isMobile: false } : {}),
    baseURL: origin,
    locale: 'en-US',
    timezoneId: 'Asia/Damascus',
    storageState,
  })
  context.setDefaultTimeout(setupMs)
  context.setDefaultNavigationTimeout(setupMs)
  await context.addInitScript(() => {
    if (!localStorage.getItem('halaqa-language-preference'))
      localStorage.setItem('halaqa-language-preference', 'en')
  })
  return context
}

async function open(page, url) {
  await page.goto(url, { waitUntil: 'domcontentloaded' })
}

async function signIn(page, role) {
  await open(page, '/?page=app')
  await page
    .getByLabel('Phone number', { exact: true })
    .fill({ teacher: '+12025551001', administrator: '+12025551000', student: '+12025552001' }[role])
  await page.getByLabel('Password', { exact: true }).fill(password)
  await page.getByRole('button', { name: 'Sign in', exact: true }).click()
  await check(
    role === 'student'
      ? page.getByRole('heading', { name: 'My attendance' })
      : page.getByRole('navigation', { name: 'Main navigation' }),
  ).toBeVisible()
}

async function storageState(role) {
  if (role === 'visitor') return undefined
  if (!logins.has(role)) {
    const context = await newContext()
    try {
      await signIn(await context.newPage(), role)
      const { cookies } = await context.storageState()
      logins.set(role, { cookies, origins: [] })
    } finally {
      await context.close()
    }
  }
  return logins.get(role)
}

async function prepare(page, role) {
  await open(page, role === 'visitor' ? '/' : '/?page=app')
  await check
    .poll(() =>
      page.evaluate(async () => (await navigator.serviceWorker.getRegistration())?.active?.state),
    )
    .toBe('activated')
  if (role === 'student') {
    await check(page.getByRole('heading', { name: 'My attendance' })).toBeVisible()
    await check(page.getByText('2026-10-31', { exact: true }).first()).toBeVisible()
  } else if (role !== 'visitor') {
    await check
      .poll(() => page.evaluate(() => Boolean(localStorage.getItem('halaqa-offline-access'))))
      .toBe(true)
  }
}

async function run({ scenario, mode, index, id }) {
  const result = { id, role: scenario.role, requirement: scenario.requirement, steps: [], held: [] }
  meter.phase(id)
  const context = await newContext(
    scenario.freshSession ? undefined : await storageState(scenario.role),
  )
  results.push(result)
  const data = {
    index,
    value: `Offline ${label} ${index}`,
    open,
    fixturePassword: password,
  }
  const flow = scenario.flow(data)
  let page = await context.newPage()
  let closed = false

  async function step(name, ms, action) {
    meter.phase(`${id} ${name}`)
    const start = performance.now()
    page.setDefaultTimeout(ms)
    page.setDefaultNavigationTimeout(ms)
    try {
      await action(expect.configure({ timeout: ms }))
      const elapsedMs = Math.round(performance.now() - start)
      result.steps.push({ name, elapsedMs, budgetMs: ms, passed: elapsedMs <= ms })
      return elapsedMs <= ms
    } catch (error) {
      result.steps.push({
        name,
        elapsedMs: Math.round(performance.now() - start),
        budgetMs: ms,
        passed: false,
        error: errorText(error),
      })
      return false
    }
  }

  try {
    const prepared = await step('online preparation', setupMs, async (verify) => {
      if (scenario.freshSession) await signIn(page, scenario.role)
      await prepare(page, scenario.role)
      await flow.prepare?.(page, verify)
    })
    if (!prepared) return

    const requestsBeforeCut = meter.samples.length
    network = mode === 'stalled' ? 'stalled' : 'offline'
    if (mode !== 'stalled') {
      // Blocking new requests alone still lets an outstanding account refresh
      // or a connected socket deliver data during the measured outage.
      meter.disconnect()
      await context.setOffline(true)
    }
    const startedNetwork = await step('network condition', actionMs, async (verify) => {
      await verify.poll(() => page.evaluate(() => navigator.onLine)).toBe(mode === 'stalled')
      if (mode === 'reconnect') await flow.disconnected?.(page, verify)
    })
    if (!startedNetwork) return
    function checkNoApiEscaped(verify) {
      verify(
        meter.samples
          .slice(requestsBeforeCut)
          .filter(({ path, fault }) => path.startsWith('/api/') && !fault),
        'private API requests reaching the server during the outage',
      ).toEqual([])
    }

    if (mode === 'offline') {
      await page.close()
      closed = true
      page = await context.newPage()
      await step('cold offline open and use', restartMs, async (verify) => {
        await (flow.cold?.(page, verify) ?? flow.offline(page, verify))
        verify(await page.evaluate(() => navigator.onLine)).toBe(false)
        checkNoApiEscaped(verify)
      })
    } else if (mode === 'stalled') {
      await step('usable before network response', actionMs, async (verify) => {
        await (flow.stalled?.(page, verify) ?? flow.offline(page, verify))
        checkNoApiEscaped(verify)
      })
      result.held = meter.samples
        .slice(requestsBeforeCut)
        .filter(({ fault }) => fault === 'stalled')
        .map(({ path, method }) => ({ path, method }))
    } else {
      const savedLocally = await step('usable while disconnected', actionMs, (verify) =>
        flow.offline(page, verify),
      )
      if (flow.persist && !savedLocally && !flow.disconnected) return
      if (flow.persist) {
        await page.close()
        closed = true
        page = await context.newPage()
        await step('saved effect after offline page restart', restartMs, async (verify) => {
          await flow.persist(page, verify)
          verify(await page.evaluate(() => navigator.onLine)).toBe(false)
          checkNoApiEscaped(verify)
        })
      }
      if (flow.replayPath) {
        result.replay = { attempts: 0, samePayload: true, firstStatus: null }
        let payload
        await context.route(`**${flow.replayPath}`, async (route) => {
          if (route.request().method() !== 'POST') return route.continue()
          result.replay.attempts++
          const current = route.request().postData()
          if (result.replay.attempts !== 1) {
            result.replay.samePayload &&= current === payload
            return route.continue()
          }
          payload = current
          try {
            const response = await route.fetch({ timeout: syncMs })
            result.replay.firstStatus = response.status()
            await response.dispose()
          } catch (error) {
            result.replay.error = errorText(error)
          } finally {
            await route.abort('connectionreset').catch(() => {})
          }
        })
      }
      network = 'online'
      await context.setOffline(false)
      if (result.replay) {
        await step(
          'retry after the server commits and the response is lost',
          syncMs,
          async (verify) => {
            await verify.poll(() => result.replay.firstStatus).toBe(200)
            await page.reload({ waitUntil: 'domcontentloaded' })
            await verify.poll(() => result.replay.attempts).toBeGreaterThanOrEqual(2)
            verify(result.replay.samePayload).toBe(true)
            await open(page, '/?page=app&view=changes')
            await verify(
              page.getByText('No changes waiting to sync.', { exact: true }),
            ).toBeVisible()
          },
        )
      }
      await step('recovery after reconnect', syncMs, async (verify) => {
        if (flow.server) {
          const reader = await newContext(await storageState(scenario.role))
          try {
            await flow.server(await reader.newPage(), verify)
          } finally {
            await reader.close()
          }
          verify(
            meter.samples
              .slice(requestsBeforeCut)
              .some(
                ({ method, path, status }) =>
                  method === 'POST' &&
                  path.startsWith('/api/') &&
                  !path.startsWith('/api/auth/') &&
                  status >= 200 &&
                  status < 300,
              ),
            'successful write after the network returned',
          ).toBe(true)
        } else {
          await flow.reconnect(page, verify)
        }
      })
    }
  } finally {
    try {
      await context.close()
    } finally {
      network = 'online'
      for (const response of suspended) response.destroy()
      suspended.clear()
    }
    result.reopened = closed
    result.passed = result.steps.length > 1 && result.steps.every((item) => item.passed)
    const failure = result.steps.find((item) => !item.passed)
    console.log(`${result.passed ? 'PASS' : 'FAIL'} ${id}${failure ? ` (${failure.name})` : ''}`)
    if (failure?.error) console.log(failure.error.split('\n').slice(0, 3).join('\n'))
  }
}

const report = output + label + '-offline.json'
const identity = JSON.stringify([
  imageId,
  engine,
  device,
  fixture,
  filter.source,
  shard,
  count,
  budget,
  process.env.ASHBAL_PERF_BLACKHOLE_WS === '1',
  process.env.ASHBAL_PERF_RUN,
])
let previousRequests = []
async function checkpoint() {
  const passed = results.filter((result) => result.passed).length
  await writeFile(
    report + '.tmp',
    JSON.stringify(
      {
        protocol: 'ashbal-offline-v6',
        label,
        device,
        fixture,
        imageId,
        engine,
        identity,
        browser: browser?.version(),
        budget,
        selected: selected.length,
        passed,
        results,
        requests: [...previousRequests, ...meter.samples],
      },
      null,
      2,
    ) + '\n',
  )
  await rename(report + '.tmp', report)
}
try {
  await mkdir(output, { recursive: true })
  browser = await launcher.launch()
  if (process.env.ASHBAL_PERF_RUN) {
    const old = await readFile(report, 'utf8')
      .then(JSON.parse)
      .catch((error) => {
        if (error.code !== 'ENOENT') throw error
      })
    if (old?.identity === identity) {
      const saved = readShard(old, selected, { identity, browser: browser.version() })
      if (saved) {
        results.push(...saved.results)
        previousRequests = saved.requests
        console.log(`Resuming ${label} with ${results.length}/${selected.length} completed cases`)
      }
    }
  }
  let previous
  for (const testCase of selected.slice(results.length)) {
    // The sign-out cases create three independent sessions. Respect the
    // production server's ten-second sign-in window between fixture groups.
    if (
      previous &&
      previous !== testCase.scenario &&
      (previous.freshSession || testCase.scenario.freshSession)
    )
      await delay(10_000)
    previous = testCase.scenario
    try {
      await run(testCase)
    } catch (error) {
      const { id } = testCase
      const entry = results.find((result) => result.id === id) ?? { id, steps: [] }
      entry.steps.push({ name: 'runner', passed: false, error: errorText(error) })
      entry.passed = false
      if (!results.includes(entry)) results.push(entry)
    }
    await checkpoint()
  }
} finally {
  await browser?.close()
  await meter.close()
}

async function writeSummary() {
  const passed = results.filter((result) => result.passed).length
  const rows = results.map(({ id, passed, steps, held }) => {
    const measured = steps.filter(
      ({ name }) => name !== 'online preparation' && name !== 'network condition',
    )
    const timings = measured.map(
      ({ name, elapsedMs, passed }) => `${name} ${elapsedMs ?? '—'} ms${passed ? '' : ' (failed)'}`,
    )
    const failed = steps.find((step) => !step.passed)
    return `| ${id} | ${passed ? 'Pass' : (failed?.name ?? 'Failed')} | ${timings.join('<br>')} | ${held?.length ?? 0} |`
  })
  await writeFile(
    output + label + '-offline.md',
    [
      `# Ashbal offline benchmark · ${label}`,
      '',
      `${passed}/${selected.length} passed on ${device} ${engine} ${browser?.version() ?? 'unavailable'} with the ${fixture} synthetic database.`,
      '',
      'A failed online preparation means the offline assertion was never reached. See the JSON for the failed assertion and withheld request paths.',
      '',
      '| Case | Result or first failed step | Measured steps | API requests held |',
      '| ---- | --------------------------- | -------------- | ----------------- |',
      ...rows,
      '',
    ].join('\n'),
  )
  console.log(`${passed}/${selected.length} passed. Report ${output}${label}-offline.json`)
  if (!process.env.ASHBAL_PERF_RUN && passed !== selected.length) process.exitCode = 1
}

await writeSummary()
finishOfflineWorker(label)
