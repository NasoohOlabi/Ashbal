import { spawn, execFileSync } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { readFile, writeFile, rm } from 'node:fs/promises'
import { scenarios } from './offline-scenarios.mjs'
import baseline from './offline-baseline.json' with { type: 'json' }

const [image, label, workers = '3', prefix = 'ashbal-perf', port = '48617', policy = 'strict'] =
  process.argv.slice(2)
const count = Number(workers)
const filter = new RegExp(process.env.ASHBAL_PERF_OFFLINE_FILTER ?? '.')
const gate = policy === 'gate'
if (
  !image ||
  !/^[a-z0-9-]+$/.test(label ?? '') ||
  !Number.isInteger(count) ||
  count < 1 ||
  count > 12 ||
  !['strict', 'gate'].includes(policy)
)
  throw Error('Expected IMAGE LABEL [WORKERS PREFIX PORT strict|gate]')
if (
  gate &&
  (filter.source !== '.' ||
    (process.env.ASHBAL_PERF_BROWSER ?? 'chromium') !== 'chromium' ||
    (process.env.ASHBAL_PERF_OFFLINE_DEVICE ?? 'phone') !== 'phone')
)
  throw Error('Gate requires the complete phone Chromium matrix')
const root = '.artifacts/performance/' + label
const marker = root + '.pending'
const hash = createHash('sha256')
for (const file of [
  'offline.mjs',
  'offline-scenarios.mjs',
  'offline-parallel.mjs',
  'meter.mjs',
  'fixture.sql',
  'run.ps1',
])
  hash.update(await readFile(new URL(file, import.meta.url)))
hash.update(execFileSync('docker', ['inspect', '--format', '{{.Id}}', prefix + '-db']))
let token
try {
  token = await readFile(marker, 'utf8')
} catch (error) {
  if (error.code !== 'ENOENT') throw error
  token = randomUUID()
  await writeFile(marker, token, { flag: 'wx' })
}
const run = hash.update(token).digest('hex')
const groups = Array.from({ length: count }, () => [])
for (const [i, scenario] of scenarios.entries())
  for (const mode of ['offline', 'stalled', 'reconnect']) {
    const id = scenario.id + '/' + mode
    if (filter.test(id)) groups[i % count].push(id)
  }
if (!groups.flat().length) throw Error('Empty selection')
const shards = await Promise.all(
  groups.map(async (ids, index) => {
    if (!ids.length) return []
    const worker = label + '-' + index
    const base = Number(port) + 2 * index
    await new Promise((resolve, reject) => {
      const child = spawn(
        process.platform === 'win32' ? 'powershell.exe' : 'pwsh',
        [
          '-NoProfile',
          '-File',
          'scripts/performance/run.ps1',
          '-Mode',
          'offline',
          '-Fixture',
          'large',
          '-Image',
          image,
          '-Label',
          worker,
          '-Worker',
          worker,
          '-ResourcePrefix',
          prefix,
          '-AppPort',
          String(base),
          '-ProxyPort',
          String(base + 1),
        ],
        {
          stdio: 'inherit',
          windowsHide: true,
          env: {
            ...process.env,
            ASHBAL_PERF_RUN: run,
            ASHBAL_PERF_SHARD: String(index),
            ASHBAL_PERF_WORKERS: workers,
          },
        },
      )
      child.on('error', reject)
      child.on('exit', (code) => (code === 0 ? resolve() : reject(Error(worker + ' failed'))))
    })
    const report = JSON.parse(
      await readFile('.artifacts/performance/' + worker + '-offline.json', 'utf8'),
    )
    if (JSON.stringify(report.results.map((r) => r.id)) !== JSON.stringify(ids))
      throw Error('Incomplete shard ' + worker)
    return report.results
  }),
)
const results = shards.flat()
const failures = Object.fromEntries(
  results
    .filter((r) => !r.passed)
    .map((r) => [r.id, r.steps.find((s) => !s.passed)?.name ?? 'runner']),
)
const expected = gate ? baseline : {}
const changes = [...new Set([...Object.keys(expected), ...Object.keys(failures)])].filter(
  (id) => expected[id] !== failures[id],
)
await writeFile(root + '-summary.json', JSON.stringify({ failures, changes, results }, null, 2))
await rm(marker)
console.log(results.length + ' checked, ' + Object.keys(failures).length + ' failed')
for (const id of changes) console.error(id, failures[id] ?? 'passed, remove from baseline')
if (changes.length) process.exitCode = 1
