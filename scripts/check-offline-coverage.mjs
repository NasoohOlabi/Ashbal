import { execFileSync } from 'node:child_process'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { z } from 'zod'
import { scenarios } from './performance/offline-scenarios.mjs'

const root = new URL('../', import.meta.url)
const spec = z.object({ file: z.string(), title: z.string() })
const suite = z.object({
  specs: z.array(spec).default([]),
  get suites() {
    return z.array(suite).default([])
  },
})
const report = z.object({ suites: z.array(suite) })
const coverage = z.array(
  z.object({
    reason: z.string().min(1),
    tests: z.array(z.string()).min(1),
    benchmark: z.array(z.string()).default([]),
    cases: z.array(z.string()).min(1),
  }),
)

function list(config) {
  const json = execFileSync(
    process.execPath,
    [
      'node_modules/@playwright/test/cli.js',
      'test',
      '--config',
      config,
      '--project=chromium',
      '--list',
      '--reporter=json',
    ],
    { cwd: fileURLToPath(root), encoding: 'utf8', maxBuffer: 8 * 1024 * 1024 },
  )
  function collect(group) {
    return [...group.specs, ...group.suites.flatMap(collect)]
  }
  const titles = report
    .parse(JSON.parse(json))
    .suites.flatMap(collect)
    .map(({ file, title }) => `${file} :: ${title}`)
  if (new Set(titles).size !== titles.length)
    throw new Error(`Duplicate browser case title in ${config}`)
  return new Set(titles)
}

const online = list('playwright.config.ts')
const offline = list('playwright.offline.config.ts')
const groups = coverage.parse(
  JSON.parse(await readFile(new URL('docs/offline-coverage.json', root), 'utf8')),
)
const benchmark = new Set(scenarios.map(({ id }) => id))
const counterparts = new Map()
for (const group of groups) {
  for (const test of group.tests)
    if (!offline.has(test)) throw new Error(`Missing offline counterpart: ${test}`)
  for (const id of group.benchmark)
    if (!benchmark.has(id)) throw new Error(`Missing offline benchmark scenario: ${id}`)
  for (const id of group.cases) {
    if (!online.has(id) || offline.has(id) || counterparts.has(id))
      throw new Error(`Stale or duplicate offline coverage entry: ${id}`)
    counterparts.set(id, group)
  }
}

const missing = [...online].filter((id) => !offline.has(id) && !counterparts.has(id))
if (missing.length) throw new Error(`Audit the offline coverage of:\n${missing.join('\n')}`)

const shared = [...online].filter((id) => offline.has(id)).length
const artifact = new URL('.artifacts/', root)
await mkdir(artifact, { recursive: true })
await writeFile(
  new URL('offline-coverage.md', artifact),
  [
    '# Offline browser test coverage',
    '',
    `${online.size} original browser use cases audited. ${shared} run in both configurations, and ${counterparts.size} have a related offline check for their cached behavior or connection requirement.`,
    '',
    '| Original case | Offline check | Production benchmark scenarios | Reason |',
    '| --- | --- | --- | --- |',
    ...[...online].sort().map((id) => {
      const entry = counterparts.get(id)
      return entry
        ? `| ${id} | ${entry.tests.join('<br>')} | ${entry.benchmark.join(', ')} | ${entry.reason} |`
        : `| ${id} | Same test | | Shared Playwright case |`
    }),
    '',
  ].join('\n'),
)
console.log(
  `${online.size} browser cases audited, ${shared} shared, ${counterparts.size} mapped. See .artifacts/offline-coverage.md.`,
)
