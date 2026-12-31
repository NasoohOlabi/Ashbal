import { spawn, execFileSync } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { appendFile, mkdtemp, readFile, writeFile, rm } from 'node:fs/promises'
import { resolve } from 'node:path'
import { scenarios } from './offline-scenarios.mjs'
import {
  compareFailures,
  gateShard,
  gateSummary,
  partitionCases,
  readShard,
} from './offline-matrix.ts'
import baseline from './offline-baseline.json' with { type: 'json' }

const [
  image,
  label,
  workers = '3',
  prefix = 'ashbal-perf',
  port = '48617',
  policy = 'strict',
  shard,
] = process.argv.slice(2)
const count = Number(workers)
const filter = new RegExp(process.env.ASHBAL_PERF_OFFLINE_FILTER ?? '.')
const gate = policy === 'gate' || policy === 'gate-shard'
if (
  !image ||
  !/^[a-z0-9-]+$/.test(label ?? '') ||
  !/^ashbal-perf(?:-[a-z0-9-]+)?$/.test(prefix) ||
  !Number.isInteger(Number(port)) ||
  Number(port) < 1024 ||
  Number(port) + count * 2 > 65536 ||
  !['strict', 'gate', 'gate-shard'].includes(policy) ||
  (policy === 'gate-shard') !== (shard !== undefined)
)
  throw Error('Expected IMAGE LABEL [WORKERS PREFIX PORT strict|gate|gate-shard PART/TOTAL]')
if (
  gate &&
  (filter.source !== '.' ||
    (process.env.ASHBAL_PERF_BROWSER ?? 'chromium') !== 'chromium' ||
    (process.env.ASHBAL_PERF_OFFLINE_DEVICE ?? 'phone') !== 'phone')
)
  throw Error('Gate requires the complete phone Chromium matrix')
const pool = policy === 'gate-shard' ? gateShard(scenarios, shard, baseline) : undefined
const expected = pool?.baseline ?? (gate ? baseline : {})
const selection = pool
  ? new RegExp('^(?:' + pool.selected.map((id) => RegExp.escape(id)).join('|') + ')$')
  : filter
const { isolated, parallel } = partitionCases(scenarios, count, selection)
const root = '.artifacts/performance/' + label
const marker = root + '.pending'
const hash = createHash('sha256')
for (const file of [
  'offline.mjs',
  'offline-scenarios.mjs',
  'offline-parallel.mjs',
  'offline-matrix.ts',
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
async function runWorker(cases, index, readyDirectory) {
  if (!cases.length) return []
  const worker = label + '-' + index
  const base = Number(port) + 2 * (index === 'isolated' ? 0 : index)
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
        ...(process.env.ASHBAL_PERF_PASSWORD_PATH
          ? ['-PasswordPath', process.env.ASHBAL_PERF_PASSWORD_PATH]
          : []),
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
          ASHBAL_PERF_OFFLINE_FILTER: selection.source,
          ASHBAL_PERF_SHARD: String(index),
          ASHBAL_PERF_WORKERS: workers,
          ASHBAL_PERF_READY_DIR: readyDirectory,
        },
      },
    )
    child.on('error', reject)
    child.on('exit', (code) => (code === 0 ? resolve() : reject(Error(worker + ' failed'))))
  })
  const report = JSON.parse(
    await readFile('.artifacts/performance/' + worker + '-offline.json', 'utf8'),
  )
  return readShard(report, cases).results
}

// Keep all cases and the original budgets. Reuse the first port pair only
// after PowerShell has removed the isolated worker's app and database.
const first = await runWorker(isolated, 'isolated')
const readyDirectory = await mkdtemp(resolve(root + '-ready-'))
const shards = await Promise.allSettled(
  parallel.map((cases, index) => runWorker(cases, index, readyDirectory)),
).finally(() => rm(readyDirectory, { recursive: true, force: true }))
const errors = shards.filter((shard) => shard.status === 'rejected')
if (errors.length)
  throw new AggregateError(
    errors.map((error) => error.reason),
    'Offline workers failed',
  )
const results = first.concat(shards.flatMap((shard) => shard.value))
const comparison = compareFailures(results, expected)
const { failures, changes } = comparison
await writeFile(root + '-summary.json', JSON.stringify({ ...comparison, results }, null, 2))
if (gate && process.env.GITHUB_STEP_SUMMARY)
  await appendFile(
    process.env.GITHUB_STEP_SUMMARY,
    gateSummary(results.length, expected, comparison),
  )
await rm(marker)
console.log(results.length + ' checked, ' + Object.keys(failures).length + ' failed')
for (const id of changes) console.error(id, failures[id] ?? 'passed, remove from baseline')
if (changes.length) process.exitCode = 1
