import { readFileSync, writeFileSync, realpathSync } from 'node:fs'
import { dirname, join, resolve, relative, isAbsolute } from 'node:path'
import { z } from 'zod'
import { renderReport, reportVersion } from './benchmark-report.mjs'

const [label, baseline, ...extra] = process.argv.slice(2)
if (
  extra.length ||
  !/^[a-z0-9-]+$/.test(label ?? '') ||
  (baseline && !/^[a-z0-9-]+$/.test(baseline))
)
  throw new Error('Usage: node scripts/performance/benchmark-card.mjs LABEL [BASELINE]')
const directory = resolve('.artifacts/performance')
const read = (file) => JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, ''))
const manifestPath = (name) => join(directory, name + '-benchmark.json')
const percentile = (values) => {
  const sorted = [...values].sort((a, b) => a - b)
  return sorted.length ? sorted[Math.ceil(sorted.length * 0.95) - 1] : null
}
const stable = (value) => {
  if (Array.isArray(value)) return value.map(stable)
  if (value && typeof value === 'object')
    return Object.fromEntries(
      Object.keys(value)
        .sort()
        .map((key) => [key, stable(value[key])]),
    )
  return value
}
const number = z.number().finite().nonnegative()
const staffTabSummary = z.array(
  z.object({
    transition: z.string(),
    attempted: number,
    timed: number,
    p50Ms: number.nullable(),
    p95Ms: number.nullable(),
    maxMovementPx: number,
    skeletonFlashes: number,
    loadingFlashes: number,
    blankFlashes: number,
    reads: number,
    pointsSlotChanges: number,
  }),
)
const staffTabsSchema = z.object({
  protocol: z.literal('staff-tabs-v1'),
  activeStudents: z.number().int().positive(),
  browser: z.string().optional(),
  role: z.string(),
  settings: z.object({
    timeoutMs: number,
    settleMs: number,
    repeats: number,
    positionTolerancePx: number,
  }),
  summary: staffTabSummary,
  configurations: z.array(
    z.object({
      device: z.string(),
      language: z.string(),
      viewport: z.object({ width: number, height: number }),
      summary: staffTabSummary,
      error: z.string().optional(),
    }),
  ),
  screenshots: z.array(
    z.object({
      device: z.string(),
      language: z.string(),
      screen: z.string(),
      file: z.string().regex(/^[a-z0-9-]+\.png$/),
    }),
  ),
})
const reportSchema = z
  .object({
    steps: z
      .array(
        z
          .object({
            label: z.string(),
            ms: number,
            passed: z.boolean(),
            error: z.string().optional(),
          })
          .passthrough(),
      )
      .optional(),
    requests: z
      .array(
        z
          .object({
            phase: z.string(),
            status: z.number().nullable(),
            sent: number,
            received: number,
          })
          .passthrough(),
      )
      .optional(),
    resources: z
      .array(
        z
          .object({
            time: z.number(),
            web: z.record(z.string(), z.number()).nullable().optional(),
            database: z.record(z.string(), z.number()).nullable().optional(),
          })
          .passthrough(),
      )
      .optional(),
    navigation: z
      .array(
        z
          .object({
            label: z.string(),
            firstPaintMs: number.nullable().optional(),
            firstContentfulPaintMs: number.nullable().optional(),
            uiReadyMs: number.nullable().optional(),
          })
          .passthrough(),
      )
      .optional(),
    operations: z
      .array(
        z
          .object({ ms: number, path: z.string().optional(), status: z.number().int().optional() })
          .passthrough(),
      )
      .optional(),
  })
  .passthrough()
function load(name) {
  const path = manifestPath(name)
  const manifest = z
    .object({
      stages: z.array(
        z
          .object({
            name: z.string().min(1),
            status: z.string(),
            report: z.string().optional(),
            seconds: z.number().finite().nonnegative().optional(),
          })
          .passthrough(),
      ),
    })
    .passthrough()
    .parse(read(path))
  if (new Set(manifest.stages.map(({ name }) => name)).size !== manifest.stages.length)
    throw new Error('Duplicate stage names')
  const reports = Object.fromEntries(
    (manifest.stages ?? []).flatMap((stage) => {
      if (!stage.report) return []
      try {
        const reportPath = resolve(dirname(path), stage.report)
        const localPath = relative(dirname(path), reportPath)
        if (!localPath || localPath.startsWith('..') || isAbsolute(localPath))
          throw new Error('Report path must remain inside the performance directory')
        const realPath = realpathSync(reportPath)
        const realLocalPath = relative(realpathSync(dirname(path)), realPath)
        if (!realLocalPath || realLocalPath.startsWith('..') || isAbsolute(realLocalPath))
          throw new Error('Report path must remain inside the performance directory')
        const schema = stage.name === 'staff-tabs' ? staffTabsSchema : reportSchema
        return [[stage.name, schema.parse(read(realPath))]]
      } catch (error) {
        if (error.code === 'ENOENT') return []
        throw error
      }
    }),
  )
  return { manifest, reports }
}
const valid = (value) => typeof value === 'number' && Number.isFinite(value)
function measurements({ manifest, reports }) {
  const journey = reports.hplus
  const stress = reports.stress
  const step = (name) => journey?.steps?.find((item) => item.label === name)
  const phaseBytes = (phases) => {
    if (!journey?.requests || !phases.every((phase) => step(phase)?.passed)) return null
    return journey.requests
      .filter((request) => phases.includes(request.phase) && request.status !== 101)
      .reduce(
        ({ sent, received }, request) => ({
          sent: sent + request.sent,
          received: received + request.received,
        }),
        { sent: 0, received: 0 },
      )
  }
  const coldTransfer = phaseBytes(['cold-teacher', 'teacher-offline-preparation'])
  const warmTransfer = phaseBytes(['warm-reload'])
  const socketBytes = journey?.requests
    ?.filter((request) => request.status === 101)
    .reduce((sum, request) => sum + request.sent + request.received, 0)
  const resourceTotals = Object.values(reports).flatMap((report) => {
    const samples = report.resources
    if (!Array.isArray(samples) || samples.length < 2) return []
    return [samples]
  })
  const counterDelta = (name, counter) => {
    const values = resourceTotals.flatMap((samples) => {
      const first = samples[0]?.[name]?.[counter]
      const last = samples.at(-1)?.[name]?.[counter]
      return valid(first) && valid(last) && last >= first ? [last - first] : []
    })
    return values.length ? values.reduce((sum, value) => sum + value, 0) : null
  }
  const seconds = (value) => (value === null ? null : value / 1e6)
  const peaks = resourceTotals
    .flatMap((samples) =>
      samples.flatMap((sample) => {
        if (!sample.web || !sample.database) return []
        return [
          Math.max(0, sample.web.memory_bytes - (sample.web.inactive_file ?? 0)) +
            Math.max(0, sample.database.memory_bytes - (sample.database.inactive_file ?? 0)),
        ]
      }),
    )
    .filter(valid)
  const stressCpu = (name) => {
    const samples = stress?.resources ?? []
    return samples.slice(1).flatMap((sample, index) => {
      const previous = samples[index]
      const elapsedMs = sample.time - previous.time
      const usedUsec = sample[name]?.usage_usec - previous[name]?.usage_usec
      return elapsedMs > 0 && valid(usedUsec) && usedUsec >= 0
        ? [(usedUsec / (elapsedMs * 1000)) * 100]
        : []
    })
  }
  const webStressCpu = stressCpu('web')
  const dbStressCpu = stressCpu('database')
  const cold = journey?.navigation?.find((item) => item.label === 'cold-teacher')
  const warm = journey?.navigation?.find((item) => item.label === 'warm-reload')
  const operations = stress?.operations?.map(({ ms }) => ms).filter(valid) ?? []
  const journeys = Object.fromEntries(
    Object.entries(reports)
      .filter(([, report]) => Array.isArray(report.steps))
      .map(([name, report]) => [
        name,
        report.steps.map(({ label, ms, passed, error }) => ({
          label,
          ms,
          passed,
          ...(error ? { error } : {}),
        })),
      ]),
  )
  return {
    journeys,
    staffTabs: reports['staff-tabs'] ?? null,
    navigation: Object.fromEntries(
      Object.entries(reports)
        .filter(([, report]) => Array.isArray(report.navigation))
        .map(([name, report]) => [name, report.navigation]),
    ),
    loadTimingSamplesMs: operations,
    webCpuSeconds: seconds(counterDelta('web', 'usage_usec')),
    dbCpuSeconds: seconds(counterDelta('database', 'usage_usec')),
    sampledPeakWorkingSetBytes: peaks.length ? Math.max(...peaks) : null,
    stressPeakWebCpuPercent: webStressCpu.length ? Math.max(...webStressCpu) : null,
    stressPeakDbCpuPercent: dbStressCpu.length ? Math.max(...dbStressCpu) : null,
    dbBytes: manifest.disk?.dbBytes ?? null,
    walBytes: manifest.disk?.walBytes ?? null,
    imageBytes: manifest.disk?.imageBytes ?? null,
    dbReadBytes: counterDelta('database', 'io_read_bytes'),
    dbWriteBytes: counterDelta('database', 'io_write_bytes'),
    coldUploadBytes: coldTransfer?.sent ?? null,
    coldDownloadBytes: coldTransfer?.received ?? null,
    warmUploadBytes: warmTransfer?.sent ?? null,
    warmDownloadBytes: warmTransfer?.received ?? null,
    scenarioWebSocketBytes: socketBytes ?? null,
    coldFirstPaintMs: cold?.firstPaintMs ?? null,
    coldFirstContentfulPaintMs: cold?.firstContentfulPaintMs ?? null,
    coldUiReadyMs: cold?.uiReadyMs ?? null,
    warmFirstPaintMs: warm?.firstPaintMs ?? null,
    warmFirstContentfulPaintMs: warm?.firstContentfulPaintMs ?? null,
    warmUiReadyMs: warm?.uiReadyMs ?? null,
    onlinePropagationMs: step('online-mark-propagation')?.passed
      ? step('online-mark-propagation').ms
      : null,
    reconnectPropagationMs: step('reconnect-and-delivery')?.passed
      ? step('reconnect-and-delivery').ms
      : null,
    loadP95Ms: percentile(operations),
    loadSamples: operations.length,
  }
}
function compare(a, b) {
  const fields = ['profile', 'protocol', 'host', 'fixtureFingerprint']
  fields.push('workloadFingerprint', 'schemaFingerprint')
  const reasons = fields.filter(
    (key) =>
      a[key] == null ||
      b[key] == null ||
      JSON.stringify(stable(a[key])) !== JSON.stringify(stable(b[key])),
  )
  const stages = (m) =>
    (m.stages ?? []).map(({ name, status, report }) => ({
      name,
      status,
      hasReport: Boolean(report),
    }))
  if (
    JSON.stringify(stages(a)) !== JSON.stringify(stages(b)) ||
    !a.stages?.length ||
    a.stages.some(({ status }) => status !== 'passed')
  )
    reasons.push('stages')
  return reasons
}
const current = load(label)
const metrics = measurements(current)
const previous = baseline ? load(baseline) : null
const reasons = previous ? compare(current.manifest, previous.manifest) : []
const requiredReports = (current.manifest.stages ?? [])
  .filter(({ report }) => report)
  .map(({ name }) => name)
if (previous && requiredReports.some((name) => !current.reports[name] || !previous.reports[name]))
  reasons.push('missing workload reports')
const old = previous ? measurements(previous) : null
function staffTabCoverage(report) {
  if (!report) return null
  const { protocol, browser, role, activeStudents, settings, configurations } = report
  return {
    protocol,
    browser,
    role,
    activeStudents,
    settings,
    configurations: configurations.map(({ device, language, viewport, summary, error }) => ({
      device,
      language,
      viewport,
      passed: !error,
      transitions: summary.map(({ transition, timed, attempted }) => ({
        transition,
        timed,
        attempted,
      })),
    })),
  }
}
if (
  old &&
  JSON.stringify(stable(staffTabCoverage(metrics.staffTabs))) !==
    JSON.stringify(stable(staffTabCoverage(old.staffTabs)))
)
  reasons.push('staff tab coverage')
const readsByResponse = new Map()
for (const { path, status, ms } of current.reports.stress?.operations ?? []) {
  if (path === undefined || status === undefined) continue
  const key = `${path} ${status}`
  const group = readsByResponse.get(key) ?? { path, status, timings: [] }
  group.timings.push(ms)
  readsByResponse.set(key, group)
}
const loadByResponse = [...readsByResponse.values()]
  .sort((a, b) => a.path.localeCompare(b.path) || a.status - b.status)
  .map(({ path, status, timings }) => ({
    path,
    status,
    samples: timings.length,
    p95Ms: percentile(timings),
  }))
if (
  old &&
  [metrics, old].some((item) =>
    Object.values(item.journeys).some((steps) => steps.some((step) => !step.passed)),
  )
)
  reasons.push('failed journey steps')
if (old && Object.keys(metrics).some((key) => valid(metrics[key]) !== valid(old[key])))
  reasons.push('metric coverage')
if (
  old &&
  JSON.stringify(
    stable(
      Object.fromEntries(
        Object.entries(metrics.journeys).map(([name, steps]) => [
          name,
          steps.map(({ label, passed }) => ({ label, passed })),
        ]),
      ),
    ),
  ) !==
    JSON.stringify(
      stable(
        Object.fromEntries(
          Object.entries(old.journeys).map(([name, steps]) => [
            name,
            steps.map(({ label, passed }) => ({ label, passed })),
          ]),
        ),
      ),
    )
)
  reasons.push('journey coverage')
const navigationCoverage = (item) =>
  Object.fromEntries(
    Object.entries(item.navigation).map(([name, entries]) => [
      name,
      entries.map(({ label, firstPaintMs, firstContentfulPaintMs, uiReadyMs }) => ({
        label,
        firstPaint: valid(firstPaintMs),
        contentfulPaint: valid(firstContentfulPaintMs),
        ready: valid(uiReadyMs),
      })),
    ]),
  )
if (
  old &&
  JSON.stringify(stable(navigationCoverage(metrics))) !==
    JSON.stringify(stable(navigationCoverage(old)))
)
  reasons.push('navigation coverage')
const deltas =
  old && !reasons.length
    ? Object.fromEntries(
        Object.entries(metrics).flatMap(([key, value]) =>
          valid(value) && valid(old[key]) ? [[key, value - old[key]]] : [],
        ),
      )
    : null
const card = {
  reportVersion,
  label,
  manifest: current.manifest,
  metrics,
  loadByResponse,
  comparison: previous
    ? {
        baseline,
        baselineCommit: previous.manifest.commit ?? null,
        comparable: !reasons.length,
        reasons,
        schemaChanged: current.manifest.schemaFingerprint !== previous.manifest.schemaFingerprint,
        deltas,
      }
    : null,
}
const reportFile = `${label}-report-v${reportVersion}.html`
const format = (value) =>
  valid(value) ? Number(value.toFixed(2)).toLocaleString('en-US') : 'unavailable'
const size = (bytes) => {
  if (!valid(bytes)) return 'unavailable'
  if (Math.abs(bytes) >= 1024 ** 2) return `${format(bytes / 1024 ** 2)} MiB`
  if (Math.abs(bytes) >= 1024) return `${format(bytes / 1024)} KiB`
  return `${format(bytes)} B`
}
const notes =
  'Transfer estimates count HTTP headers and encoded bodies and report WebSocket connection bytes separately. They exclude TCP and TLS. A warm interval can include activity from another browser context. RAM is a sampled working set. UI-ready spans navigation to the saved-state assertion, including sign-in on cold start. Propagation includes browser interaction and polling.'
const staffTabsStage = current.manifest.stages.find(({ name }) => name === 'staff-tabs')
const lines = [
  `# Benchmark ${label}`,
  '',
  `[Charts and report v${reportVersion}](${reportFile})`,
  '',
  `Checkout ${current.manifest.branch || '(detached)'} at ${current.manifest.commit ?? 'unavailable'}${current.manifest.dirty ? ' with local edits' : ''}. Profile ${current.manifest.profile ?? 'unavailable'}, protocol ${current.manifest.protocol ?? 'unavailable'}.`,
  '',
  `Coverage: ${(current.manifest.stages ?? []).map(({ name, status }) => `${name} ${status}`).join(', ') || 'unavailable'}.`,
  '',
  `CPU across measured workloads was ${format(metrics.webCpuSeconds)} s for web and ${format(metrics.dbCpuSeconds)} s for Postgres. Combined peak working set was ${size(metrics.sampledPeakWorkingSetBytes)}.`,
  ...(valid(metrics.stressPeakWebCpuPercent) && valid(metrics.stressPeakDbCpuPercent)
    ? [
        `Sampled load CPU peaks were ${format(metrics.stressPeakWebCpuPercent)}% for web and ${format(metrics.stressPeakDbCpuPercent)}% for Postgres, relative to one vCPU each.`,
      ]
    : []),
  `Disk usage was ${size(metrics.dbBytes)} for the database, ${size(metrics.walBytes)} for WAL, and ${size(metrics.imageBytes)} for the app image.`,
  `Measured Postgres cgroup I/O was ${size(metrics.dbReadBytes)} read and ${size(metrics.dbWriteBytes)} written.`,
  `Mobile HTTP upload / download: cold sign-in and offline preparation ${size(metrics.coldUploadBytes)} / ${size(metrics.coldDownloadBytes)}, warm reload ${size(metrics.warmUploadBytes)} / ${size(metrics.warmDownloadBytes)}.`,
  `Mobile WebSocket transfer across both device contexts: ${size(metrics.scenarioWebSocketBytes)}.`,
  `Mobile cold first paint / contentful paint / signed-in UI ready: ${format(metrics.coldFirstPaintMs)} / ${format(metrics.coldFirstContentfulPaintMs)} / ${format(metrics.coldUiReadyMs)} ms. Warm reload: ${format(metrics.warmFirstPaintMs)} / ${format(metrics.warmFirstContentfulPaintMs)} / ${format(metrics.warmUiReadyMs)} ms.`,
  `Sync propagation took ${format(metrics.onlinePropagationMs)} ms online and ${format(metrics.reconnectPropagationMs)} ms after reconnect, with one observation each when measured.`,
  ...(metrics.loadSamples
    ? [`Read latency p95 was ${format(metrics.loadP95Ms)} ms (n=${metrics.loadSamples}).`]
    : []),
  ...loadByResponse.map(
    ({ path, status, samples, p95Ms }) =>
      `- ${path} returned HTTP ${status} in ${format(p95Ms)} ms at p95 (n=${samples}).`,
  ),
  '',
  notes,
  ...(metrics.staffTabs
    ? [
        '',
        '## Staff tab switching',
        '',
        `Administrator, ${metrics.staffTabs.activeStudents} active students, desktop and Android portrait and landscape in English and Arabic. [Raw observations](${staffTabsStage.report}).`,
        '',
        '| Transition | Timed / attempted | p50 / p95 (ms) | Max nav movement (px) | Skeleton / loading / blank flashes | API reads | Points slot changes |',
        '| --- | ---: | ---: | ---: | ---: | ---: | ---: |',
        ...metrics.staffTabs.summary.map(
          (row) =>
            `| ${row.transition} | ${row.timed} / ${row.attempted} | ${format(row.p50Ms)} / ${format(row.p95Ms)} | ${format(row.maxMovementPx)} | ${row.skeletonFlashes} / ${row.loadingFlashes} / ${row.blankFlashes} | ${row.reads} | ${row.pointsSlotChanges} |`,
        ),
        ...metrics.staffTabs.configurations.flatMap(({ device, language, error }) =>
          error ? [``, `- ${device} ${language} failed. See the raw report.`] : [],
        ),
      ]
    : []),
  '',
  'Journey steps:',
  ...Object.entries(metrics.journeys).flatMap(([name, steps]) =>
    steps.map(
      (step) =>
        `- ${name}: ${step.label} ${step.passed ? 'passed' : 'failed'} (${format(step.ms)} ms)${step.error ? `: ${step.error}` : ''}`,
    ),
  ),
]
if (previous) {
  lines.push('', `## Compared with ${baseline}`, '')
  if (reasons.length)
    lines.push(`Comparison unavailable because ${reasons.join(', ')} differ or are missing.`)
  if (card.comparison.schemaChanged) lines.push('The database migrations differ between runs.')
  if (deltas) {
    const highlights = [
      ['Web CPU', 'webCpuSeconds', 's'],
      ['Postgres CPU', 'dbCpuSeconds', 's'],
      ['Peak working set', 'sampledPeakWorkingSetBytes'],
      ['Database size', 'dbBytes'],
      ['Cold download', 'coldDownloadBytes'],
      ['Warm download', 'warmDownloadBytes'],
      ['Cold UI ready', 'coldUiReadyMs', 'ms'],
      ['Online sync', 'onlinePropagationMs', 'ms'],
      ['Reconnect sync', 'reconnectPropagationMs', 'ms'],
      ['Load p95', 'loadP95Ms', 'ms'],
    ]
    lines.push('')
    for (const [name, key, unit] of highlights) {
      const value = deltas[key]
      if (valid(value))
        lines.push(
          `- ${name} ${value > 0 ? '+' : ''}${unit ? `${format(value)} ${unit}` : size(value)}`,
        )
    }
  }
}
writeFileSync(join(directory, label + '-card.json'), JSON.stringify(card, null, 2) + '\n')
writeFileSync(join(directory, label + '-card.md'), lines.join('\n') + '\n')
writeFileSync(join(directory, reportFile), renderReport(card, old, notes))
console.log(join(directory, label + '-card.md'))
console.log(join(directory, reportFile))
