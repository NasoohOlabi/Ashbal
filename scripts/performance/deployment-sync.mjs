import { createHash } from 'node:crypto'
import { readdir, readFile, stat } from 'node:fs/promises'
import { resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { parseArgs } from 'node:util'
import { chromium, errors } from '@playwright/test'
import { z } from 'zod'
import { startDeploymentFixture } from '../../e2e/deploymentFixture.ts'

const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: {
    samples: { type: 'string', default: '3' },
    'idle-ms': { type: 'string', default: '35000' },
    'recovery-ms': { type: 'string', default: '15000' },
  },
})
if (positionals.length !== 2) {
  throw new Error('Provide baseline and candidate Vite build directories, in that order')
}
const sampleCount = z.coerce.number().int().positive().parse(values.samples)
const idleMs = z.coerce.number().int().nonnegative().parse(values['idle-ms'])
const recoveryMs = z.coerce.number().int().positive().parse(values['recovery-ms'])
// Chromium can check the service worker shortly after the controlled navigation.
const warmSettleMs = 3000
const setupTimeoutMs = 30_000

const [baseline, candidate] = await Promise.all(
  positionals.map(async (directory) => {
    const path = resolve(directory)
    const assetsPath = resolve(path, 'assets')
    const [index, worker, assetNames] = await Promise.all([
      readFile(resolve(path, 'index.html')),
      readFile(resolve(path, 'sw.js')),
      readdir(assetsPath),
    ])
    const assetSizes = await Promise.all(
      assetNames.map(async (name) => [name, (await stat(resolve(assetsPath, name))).size]),
    )
    return {
      directory: path,
      indexSha256: createHash('sha256').update(index).digest('hex'),
      workerSha256: createHash('sha256').update(worker).digest('hex'),
      workerBytes: worker.length,
      assetBytes: Object.fromEntries(assetSizes),
    }
  }),
)

function signedInHome(page, revision) {
  return page
    .locator(`html[data-deployment-asset-version="${revision}"]`)
    .getByRole('button', { name: 'Go to app', exact: true })
}

async function sample(browser, build) {
  const fixture = await startDeploymentFixture(build.directory)
  try {
    const context = await browser.newContext()
    try {
      await context.addInitScript((origin) => {
        if (window.location.origin === origin)
          localStorage.setItem('halaqa-language-preference', 'en')
      }, new URL(fixture.origin).origin)
      const page = await context.newPage()
      const phases = {}
      let requestCursor = 0
      let sent = 0
      let received = 0
      page.on('websocket', (socket) => {
        socket.on('framesent', () => sent++)
        socket.on('framereceived', () => received++)
      })

      function recordTraffic(phase) {
        const requests = fixture.requests.slice(requestCursor)
        requestCursor = fixture.requests.length
        const byRoute = {}
        let websocketUpgrades = 0
        for (const { method, path } of requests) {
          const route = `${method} ${path}`
          byRoute[route] = (byRoute[route] ?? 0) + 1
          if (method === 'UPGRADE') websocketUpgrades++
        }
        phases[phase] = {
          httpRequests: requests.length - websocketUpgrades,
          websocketUpgrades,
          byRoute,
          websocketFrames: { sent, received },
        }
        sent = 0
        received = 0
      }

      const oldHome = signedInHome(page, 'one')
      const newHome = signedInHome(page, 'two')
      const coldStarted = performance.now()
      await page.goto(fixture.origin, { waitUntil: 'commit', timeout: setupTimeoutMs })
      await oldHome.waitFor({ timeout: setupTimeoutMs })
      const coldReadyMs = Math.round(performance.now() - coldStarted)
      await page.waitForFunction(
        async () =>
          (await navigator.serviceWorker.getRegistration())?.active?.state === 'activated',
        null,
        { timeout: setupTimeoutMs },
      )
      recordTraffic('cold')

      const warmStarted = performance.now()
      await page.reload({ waitUntil: 'commit', timeout: setupTimeoutMs })
      await oldHome.waitFor({ timeout: setupTimeoutMs })
      const warmReadyMs = Math.round(performance.now() - warmStarted)
      await page.waitForFunction(() => Boolean(navigator.serviceWorker.controller), null, {
        timeout: setupTimeoutMs,
      })
      await delay(warmSettleMs)
      recordTraffic('warm')

      await delay(idleMs)
      recordTraffic('idle')

      fixture.deploy()
      const navigationStarted = performance.now()
      let recovery
      try {
        await page.reload({ waitUntil: 'commit', timeout: recoveryMs })
        await newHome.waitFor({
          timeout: Math.max(1, recoveryMs - (performance.now() - navigationStarted)),
        })
        recovery = { outcome: 'refreshed', ms: Math.round(performance.now() - navigationStarted) }
      } catch (error) {
        if (!(error instanceof errors.TimeoutError)) throw error
        recovery = {
          outcome: (await oldHome.isVisible()) ? 'old-home' : 'unavailable',
          ms: null,
        }
      }
      recordTraffic('recovery')
      return { coldReadyMs, warmReadyMs, recovery, phases }
    } finally {
      await context.close()
    }
  } finally {
    await fixture.close()
  }
}

function median(values) {
  const ordered = values.toSorted((a, b) => a - b)
  if (ordered.length === 0) return null
  const middle = Math.floor(ordered.length / 2)
  return ordered.length % 2 ? ordered[middle] : (ordered[middle - 1] + ordered[middle]) / 2
}

function summarize(samples) {
  const recovered = samples.filter(({ recovery }) => recovery.outcome === 'refreshed')
  return {
    coldReadyMedianMs: median(samples.map(({ coldReadyMs }) => coldReadyMs)),
    warmReadyMedianMs: median(samples.map(({ warmReadyMs }) => warmReadyMs)),
    recoveryMedianMs: median(recovered.map(({ recovery }) => recovery.ms)),
    refreshed: recovered.length,
    timedOut: samples.length - recovered.length,
    idleHttpBudgetExceeded: samples.filter(({ phases }) => phases.idle.httpRequests > 0).length,
    traffic: Object.fromEntries(
      ['cold', 'warm', 'idle', 'recovery'].map((name) => {
        const phases = samples.map(({ phases }) => phases[name])
        return [
          name,
          {
            httpRequestsMedian: median(phases.map(({ httpRequests }) => httpRequests)),
            websocketUpgradesMedian: median(
              phases.map(({ websocketUpgrades }) => websocketUpgrades),
            ),
            websocketFramesSentMedian: median(
              phases.map(({ websocketFrames }) => websocketFrames.sent),
            ),
            websocketFramesReceivedMedian: median(
              phases.map(({ websocketFrames }) => websocketFrames.received),
            ),
          },
        ]
      }),
    ),
  }
}

const browser = await chromium.launch()
const browserVersion = browser.version()
const builds = { baseline, candidate }
const results = { baseline: [], candidate: [] }
try {
  for (let index = 0; index < sampleCount; index++) {
    const order = index % 2 ? ['candidate', 'baseline'] : ['baseline', 'candidate']
    for (const name of order) {
      process.stderr.write(`Deployment sample ${index + 1}/${sampleCount} ${name}\n`)
      results[name].push(await sample(browser, builds[name]))
    }
  }
} finally {
  await browser.close()
}

process.stdout.write(
  JSON.stringify(
    {
      protocol: 2,
      browserVersion,
      nodeVersion: process.version,
      platform: process.platform,
      sampleCount,
      idleMs,
      recoveryMs,
      warmSettleMs,
      builds,
      summary: { baseline: summarize(results.baseline), candidate: summarize(results.candidate) },
      samples: results,
    },
    null,
    2,
  ) + '\n',
)
if (
  results.candidate.some(
    ({ recovery, phases }) => recovery.outcome !== 'refreshed' || phases.idle.httpRequests > 0,
  ) ||
  results.baseline.some(({ recovery }) => recovery.outcome === 'unavailable')
) {
  process.exitCode = 1
}
