import { readdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { z } from 'zod'

// Docker attaches each worker's database and web container to the host network.
// Finish those changes before Chromium starts its first sign-in navigation.
export async function awaitOfflineWorkers(
  directory: string,
  shard: string,
  active: number,
  timeoutMs = 120_000,
) {
  const marker = z.string().regex(/^\d+$/).parse(shard)
  await writeFile(join(directory, marker), '', { flag: 'wx' })
  const deadline = performance.now() + timeoutMs
  while ((await readdir(directory)).length < active) {
    if (performance.now() >= deadline) throw Error('Timed out waiting for offline worker setup')
    await delay(100)
  }
}

const modes = ['offline', 'stalled', 'reconnect'] as const
// These one-second actions missed their budgets under parallel browser load.
// Measure them before the worker pool starts, with the original fixture size.
const runAlone = new Set([
  'dashboard',
  'attendance-filters',
  'roster-search',
  'attendance-chart-download',
  'local-language-theme',
  'account-settings',
])

// Keep the catalogue index stable. It determines the fixture value and date
// used by a write, even on a filtered run or after a restart.
export function partitionCases<T extends { id: string }>(
  scenarios: T[],
  workers: number,
  filter: RegExp,
) {
  if (!Number.isInteger(workers) || workers < 1 || workers > 12)
    throw new Error('Choose between 1 and 12 offline workers')
  if (new Set(scenarios.map(({ id }) => id)).size !== scenarios.length)
    throw new Error('Duplicate offline scenario ID')
  const selected = scenarios
    .map((scenario, i) =>
      modes
        .map((mode, offset) => ({
          id: `${scenario.id}/${mode}`,
          scenario,
          mode,
          index: i * modes.length + offset,
        }))
        .filter(({ id }) => filter.test(id)),
    )
    .filter((cases) => cases.length)
  if (!selected.length) throw new Error('The offline filter selected no cases')
  const { isolated = [], shared = [] } = Object.groupBy(selected, ([{ scenario }]) =>
    workers > 1 && runAlone.has(scenario.id) ? 'isolated' : 'shared',
  )
  const parallel = Array.from({ length: workers }, (_, shard) =>
    shared.filter((_, i) => i % workers === shard).flat(),
  )
  return { isolated: isolated.flat(), parallel }
}

// Assign whole scenarios so all three modes share the same worker. Spread
// the timing-sensitive group separately to keep the serial work balanced.
export function gateShard(
  scenarios: { id: string }[],
  shard: string,
  baseline: Record<string, string>,
) {
  const match = /^([1-9]\d*)\/([1-9]\d*)$/.exec(shard)
  const part = Number(match?.[1])
  const total = Number(match?.[2])
  if (!match || part > total || total > scenarios.length) throw Error('Invalid offline gate shard')

  const all = partitionCases(scenarios, 1, /./).parallel[0]
  const ids = new Set(all.map(({ id }) => id))
  for (const id of Object.keys(baseline)) {
    if (!ids.has(id)) throw Error('Unknown offline baseline case: ' + id)
  }
  const groups = Object.groupBy(scenarios, ({ id }) => (runAlone.has(id) ? 'isolated' : 'shared'))
  const assigned = new Set(
    Object.values(groups).flatMap((group) => group.filter((_, i) => i % total === part - 1)),
  )
  const selected = all.filter(({ scenario }) => assigned.has(scenario)).map(({ id }) => id)
  if (!selected.length) throw Error('Empty offline gate shard')
  return {
    selected,
    baseline: Object.fromEntries(Object.entries(baseline).filter(([id]) => selected.includes(id))),
  }
}

const resultSchema = z.looseObject({
  id: z.string(),
  passed: z.boolean(),
  steps: z.array(z.looseObject({ name: z.string(), passed: z.boolean() })).min(1),
})
type Result = z.infer<typeof resultSchema>

const reportSchema = z.object({
  identity: z.string(),
  browser: z.string(),
  results: z.array(resultSchema),
  requests: z.array(z.unknown()),
})

export function readShard(
  input: unknown,
  cases: { id: string }[],
  resume?: { identity: string; browser: string },
) {
  const report = reportSchema.parse(input)
  if (resume && (report.identity !== resume.identity || report.browser !== resume.browser))
    return undefined
  if (!resume && report.results.length !== cases.length) throw new Error('Incomplete offline shard')
  for (const [i, result] of report.results.entries()) {
    if (result.id !== cases[i]?.id || result.passed !== result.steps.every((step) => step.passed))
      throw new Error(`Invalid offline result at position ${i}: ${result.id}`)
  }
  return report
}

export function compareFailures(results: Result[], baseline: Record<string, string>) {
  const failures = Object.fromEntries(
    results
      .filter((result) => !result.passed)
      .map(({ id, steps }) => [
        id,
        steps
          .filter((step) => !step.passed)
          .map((step) => step.name)
          .join(' / '),
      ]),
  )
  const changes = [...new Set([...Object.keys(baseline), ...Object.keys(failures)])].filter(
    (id) => baseline[id] !== failures[id],
  )
  return { failures, changes }
}

export function gateSummary(
  total: number,
  baseline: Record<string, string>,
  { failures, changes }: ReturnType<typeof compareFailures>,
) {
  const failed = Object.keys(failures).length
  const known = Object.keys(baseline).length
  return [
    '### Offline capability audit',
    '',
    `**${total - failed} of ${total} cases passed.** ${failed} failed. The baseline lists ${known} known failures.`,
    '',
    ...(changes.length
      ? [
          '| Case | Expected | Observed |',
          '| --- | --- | --- |',
          ...changes.map(
            (id) =>
              `| \`${id}\` | ${baseline[id] ?? 'Pass'} | ${failures[id] ?? 'No failure recorded'} |`,
          ),
        ]
      : ['All outcomes match the baseline.']),
    '',
  ].join('\n')
}

// Only arm this after browser and proxy shutdown and both reports are written.
// A stray handle can otherwise keep PowerShell waiting forever to free the ports.
export function finishOfflineWorker(label: string, graceMs = 2_000) {
  setTimeout(() => {
    const resources = process.getActiveResourcesInfo().join(', ')
    console.warn(`Offline worker ${label} finished with active resources (${resources})`)
    process.exit() // Preserve the worker's exit code, including strict failures.
  }, graceMs).unref()
}
