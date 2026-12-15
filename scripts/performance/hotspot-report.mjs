import { readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { z } from 'zod'

const protocol = 'ashbal-hotspot-v2'
const reportVersion = 1
const warmPhases = ['idle', 'active', 'outage', 'recovery']
const phaseNames = ['startup', ...warmPhases]
const scopes = {
  startup: 'Cold startup',
  idle: 'Idle',
  active: 'Active',
  outage: 'Outage',
  recovery: 'Recovery',
  warm: 'Warm subtotal',
  all: 'All phases',
}
const workload =
  'One administrator and three stations in real loopback Chromium, with cold startup followed by idle, active attendance, WAN outage and recovery. The shared WAN link emulates 80 ms RTT, 1,000,000 bytes/s download and 250,000 bytes/s upload.'
const schedule =
  'Both arms use 45 seconds for cold startup and 32 seconds for recovery. Idle, active work and the outage each last 18 seconds in smoke and 32 seconds in full. Smoke captures 3 cards online and 3 during the outage. Full captures 24 and 6.'
const limits =
  'WAN is metered upload plus download for all four devices. LAN payload is reported separately. Measurements exclude TLS and TCP framing, radio traffic and carrier billing. The lab uses synthetic data.'

const profileSchema = z.enum(['smoke', 'full'])
const manifestSchema = z.object({
  label: z.string().min(1),
  profile: profileSchema,
  commit: z.string().min(1),
  imageId: z.string().min(1),
  protocol: z.string(),
  samples: z.int().positive(),
  passed: z.boolean(),
  workload: z.string().min(1),
  meter: z.string().min(1),
  node: z.string().min(1),
  host: z.string().min(1),
  stages: z.array(
    z.object({
      name: z.string().min(1),
      status: z.enum(['passed', 'failed']),
      report: z.string().nullish(),
    }),
  ),
})
const count = z.number().int().nonnegative()
const transferSchema = z.object({ upload: count, download: count, requests: count })
const phaseSchema = transferSchema.extend({
  durationMs: count,
  targetMs: count,
  routes: z.record(z.string().startsWith('/'), transferSchema),
  lanBytes: count,
})
const rawSchema = z.object({
  passed: z.literal(true),
  label: z.string(),
  image: z.string(),
  chromium: z.string().min(1),
  harnessSha256: z.string().length(64),
  fixture: z.object({ students: count, events: count, courseEnrollments: count }),
  protocol: z.string(),
  profile: profileSchema,
  variant: z.enum(['cloud', 'peers']),
  phases: z.object(Object.fromEntries(phaseNames.map((name) => [name, phaseSchema]))),
  network: z.object({
    latencyMs: z.literal(80),
    downloadBps: z.literal(1_000_000),
    uploadBps: z.literal(250_000),
  }),
  workload: z.object({
    startupMs: z.literal(45000),
    recoveryMs: z.literal(32000),
    windowMs: count,
    activeCards: count,
    outageCards: count,
  }),
})
const rawStatusSchema = z.object({
  passed: z.boolean(),
  error: z.object({ checkpoint: z.string(), message: z.string() }).optional(),
})

const read = (file) => JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, ''))
const validationError = (error) =>
  'Invalid or missing ' + (error.issues[0]?.path.join('.') || 'data')

function loadRun(label, directory) {
  const run = { label, manifest: null, stages: [], issues: [], samples: { cloud: [], peers: [] } }
  try {
    const parsed = manifestSchema.safeParse(read(join(directory, label + '-benchmark.json')))
    if (!parsed.success) throw new Error(validationError(parsed.error))
    run.manifest = parsed.data
  } catch (error) {
    run.issues.push('Cannot load manifest (' + (error.code ?? error.message) + ')')
    return run
  }

  const manifest = run.manifest
  if (manifest.label !== label) run.issues.push('Manifest label does not match the requested label')
  if (manifest.protocol !== protocol) run.issues.push('Manifest protocol mismatch')
  if (manifest.passed === false) run.issues.push('Manifest marks the run incomplete or failed')

  if (!manifest.stages.some((stage) => stage.name === 'fixtures' && stage.status === 'passed'))
    run.issues.push('Missing successful fixture preparation')
  const reports = new Set()
  for (const stage of manifest.stages) {
    const entry = { ...stage, validSample: false, variant: null, issues: [] }
    run.stages.push(entry)
    if (stage.status === 'failed') entry.issues.push('Stage failed')
    const expectedVariants = new Set(stage.name.toLowerCase().split(/[^a-z]+/))
    const expectedVariant =
      expectedVariants.has('cloud') === expectedVariants.has('peers')
        ? null
        : expectedVariants.has('cloud')
          ? 'cloud'
          : 'peers'
    if (stage.report) {
      try {
        if (!/^[a-z0-9][a-z0-9._-]*\.json$/i.test(stage.report))
          throw new Error('Report must be a JSON filename in the performance directory')
        const path = realpathSync(join(directory, stage.report))
        if (relative(directory, dirname(path)))
          throw new Error('Report must stay inside the performance directory')
        const key = process.platform === 'win32' ? path.toLowerCase() : path
        if (reports.has(key)) throw new Error('Report was already used by another stage')
        reports.add(key)
        const data = read(path)
        const status = rawStatusSchema.safeParse(data)
        if (status.success && !status.data.passed) {
          const error = status.data.error
          throw new Error(
            error
              ? 'Raw run failed at ' + error.checkpoint + ' — ' + error.message
              : 'Raw run failed',
          )
        }
        const parsed = rawSchema.safeParse(data)
        if (!parsed.success) throw new Error(validationError(parsed.error))
        const raw = parsed.data
        entry.variant = raw.variant
        if (raw.label !== label + '-' + stage.name || raw.image !== manifest.imageId)
          entry.issues.push('Raw run label or production image differs from the manifest')
        const { chromium, harnessSha256, fixture } = raw
        const environment = { chromium, harnessSha256, fixture }
        run.environment ??= environment
        if (JSON.stringify(run.environment) !== JSON.stringify(environment))
          entry.issues.push('Samples use different browsers, harnesses or fixtures')
        for (const [phase, { durationMs, targetMs }] of Object.entries(raw.phases)) {
          const target = raw.workload[phase + 'Ms'] ?? raw.workload.windowMs
          if (targetMs !== target || Math.abs(durationMs - target) > 500)
            entry.issues.push(phase + ' duration differs from the fixed window')
        }
        if (raw.protocol !== protocol) entry.issues.push('Raw run protocol mismatch')
        if (raw.profile !== manifest.profile) entry.issues.push('Raw run profile mismatch')
        if (raw.workload) {
          const { windowMs, activeCards, outageCards } = raw.workload
          const full = raw.profile === 'full'
          if (
            windowMs !== (full ? 32_000 : 18_000) ||
            activeCards !== (full ? 24 : 3) ||
            outageCards !== (full ? 6 : 3)
          )
            entry.issues.push('Raw run workload differs from the fixed profile')
        }
        if (expectedVariant && raw.variant !== expectedVariant)
          entry.issues.push('Raw run variant differs from the stage name')
        if (!entry.issues.length) {
          entry.validSample = true
          run.samples[raw.variant].push(raw.phases)
        }
      } catch (error) {
        entry.issues.push('Cannot use report (' + (error.code ?? error.message) + ')')
      }
    } else if (expectedVariant) {
      entry.issues.push('Measurement report is missing')
    }
    run.issues.push(...entry.issues.map((issue) => stage.name + ' — ' + issue))
  }
  for (const [variant, samples] of Object.entries(run.samples)) {
    if (samples.length !== manifest.samples)
      run.issues.push(`Expected ${manifest.samples} ${variant} samples, found ${samples.length}`)
  }
  return run
}

const phaseFields = ['durationMs', 'upload', 'download', 'requests', 'lanBytes']
const routeFields = ['upload', 'download', 'requests']

function total(records, fields) {
  const result = Object.fromEntries(
    fields.map((field) => [field, records.reduce((sum, record) => sum + record[field], 0)]),
  )
  return { ...result, wanBytes: result.upload + result.download }
}

function medians(records, fields) {
  return Object.fromEntries(
    [...fields, 'wanBytes'].map((field) => {
      const sorted = records.map((record) => record[field]).sort((a, b) => a - b)
      const mid = Math.floor(sorted.length / 2)
      return [field, sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2]
    }),
  )
}

function summarize(run, variant, title) {
  const samples = run.samples[variant]
  if (!samples.length) return null
  const windows = [
    ...phaseNames.map((name) => [name, [name]]),
    ['warm', warmPhases],
    ['all', phaseNames],
  ]
  const phases = Object.fromEntries(
    windows.map(([name, window]) => [
      name,
      medians(
        samples.map((sample) =>
          total(
            window.map((phase) => sample[phase]),
            phaseFields,
          ),
        ),
        phaseFields,
      ),
    ]),
  )
  const paths = new Set(
    samples.flatMap((sample) => phaseNames.flatMap((phase) => Object.keys(sample[phase].routes))),
  )
  const routes = [...paths].map((path) => {
    const totals = samples.map((sample) =>
      total(
        phaseNames.flatMap((phase) => sample[phase].routes[path] ?? []),
        routeFields,
      ),
    )
    return {
      path,
      samples: totals.filter(({ requests, wanBytes }) => requests || wanBytes).length,
      ...medians(totals, routeFields),
    }
  })
  routes.sort((a, b) => b.wanBytes - a.wanBytes || a.path.localeCompare(b.path))
  const { label, profile, commit, imageId } = run.manifest
  return {
    title,
    label,
    profile,
    commit,
    imageId,
    variant,
    samples: samples.length,
    phases,
    routes,
  }
}

function compare(candidate, reference, title, reasons, goalPercent = null) {
  const changes = reasons.length
    ? null
    : Object.fromEntries(
        Object.keys(scopes).map((scope) => {
          const before = reference.phases[scope].wanBytes
          const after = candidate.phases[scope].wanBytes
          return [scope, before === 0 ? null : ((after - before) / before) * 100]
        }),
      )
  const warm = changes?.warm
  return {
    title,
    reference: reference?.label ?? null,
    reasons,
    changes,
    goalPercent,
    goalMet: goalPercent === null || warm == null ? null : warm <= -goalPercent,
  }
}

const format = new Intl.NumberFormat('en', { maximumFractionDigits: 2 }).format
const escape = (value) =>
  String(value).replace(
    /[&<>"']/g,
    (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char],
  )
const markdown = (value) =>
  String(value)
    .replace(/\s+/g, ' ')
    .replace(/[!"#$%&'()*+,./:;<=>?@[\\\]`_|~]/g, (char) => '&#' + char.charCodeAt(0) + ';')
const signed = (value) => {
  if (value === null) return 'Unavailable'
  if (value === 0) return '0%'
  const amount = Math.abs(value)
  return (value < 0 ? '−' : '+') + (amount < 0.01 ? '<0.01' : format(amount)) + '%'
}

function comparisonSummary(comparison) {
  if (comparison.reasons.length) return 'Comparison withheld'
  if (comparison.goalPercent === null) return 'Percent change in median WAN bytes'
  const result = comparison.goalMet === null ? 'unavailable' : comparison.goalMet ? 'met' : 'missed'
  return comparison.goalPercent + '% warm WAN reduction goal ' + result
}

const headlineScopes = ['startup', 'warm', 'all']
function renderCard({ label, groups, comparisons, issues }) {
  const rows = groups.map((group) => {
    const { phases } = group
    return (
      '| ' +
      group.title +
      ' (' +
      group.label +
      ') | ' +
      group.samples +
      ' | ' +
      [...headlineScopes.map((scope) => phases[scope].wanBytes), phases.all.lanBytes]
        .map(format)
        .join(' | ') +
      ' |'
    )
  })
  const deltas = comparisons.map(
    (comparison) =>
      '| ' +
      comparison.title +
      ' | ' +
      headlineScopes.map((scope) => signed(comparison.changes?.[scope] ?? null)).join(' | ') +
      ' | ' +
      comparisonSummary(comparison) +
      ' |',
  )
  return [
    '# Hotspot benchmark · ' + label,
    '',
    workload,
    schedule,
    '',
    limits,
    '',
    '| Run | Samples | Cold WAN (B) | Warm WAN (B) | All WAN (B) | All LAN (B) |',
    '| --- | ---: | ---: | ---: | ---: | ---: |',
    ...rows,
    '',
    '| Candidate WAN change | Cold | Warm | All | Result |',
    '| --- | ---: | ---: | ---: | --- |',
    ...deltas,
    '',
    'Negative changes indicate less transfer. A zero-byte reference leaves percent change unavailable.',
    '',
    ...(issues.length
      ? ['## Run issues', '', ...issues.map((issue) => '- ' + markdown(issue)), '']
      : []),
    '[Phase durations, stage results and route breakdown](' + label + '-report-v1.html)',
    '',
  ].join('\n')
}

const cells = (values) => values.map((value) => '<td>' + escape(value) + '</td>').join('')
const table = (headers, rows) =>
  '<div class="table"><table><thead><tr>' +
  headers.map((header) => '<th scope="col">' + escape(header) + '</th>').join('') +
  '</tr></thead><tbody>' +
  rows.join('') +
  '</tbody></table></div>'
const row = (label, values) =>
  '<tr><th scope="row">' + escape(label) + '</th>' + cells(values) + '</tr>'

function renderHtml({ label, groups, comparisons, issues, runs }) {
  const chartMax = Math.max(
    1,
    ...groups.map(({ phases }) => phases.startup.wanBytes + phases.warm.wanBytes),
  )
  const chart = groups
    .map(({ title, samples, phases }) => {
      const cold = phases.startup.wanBytes
      const warm = phases.warm.wanBytes
      return `<div class="plot-row"><div><strong>${escape(title)}</strong> <span>n = ${samples}</span></div>
      <div class="track" aria-hidden="true"><div class="bar cold" style="width:${(cold / chartMax) * 100}%"></div><div class="bar warm" style="width:${(warm / chartMax) * 100}%"></div></div>
      <div class="values">Cold ${format(cold)} B · Warm ${format(warm)} B · All ${format(phases.all.wanBytes)} B</div></div>`
    })
    .join('')
  const phases = groups
    .map(
      (group) =>
        `<section><h2>${escape(group.title)}</h2>
      <p>${escape(group.label)} · ${escape(group.profile)} · ${group.samples} samples<br>Commit <code>${escape(group.commit)}</code> · Image <code>${escape(group.imageId)}</code></p>
      ${table(
        ['Phase', 'Duration (s)', 'Upload (B)', 'Download (B)', 'WAN (B)', 'Requests', 'LAN (B)'],
        Object.entries(group.phases).map(([name, phase]) =>
          row(
            scopes[name],
            [
              phase.durationMs / 1000,
              phase.upload,
              phase.download,
              phase.wanBytes,
              phase.requests,
              phase.lanBytes,
            ].map(format),
          ),
        ),
      )}
      <details><summary>WAN by route across all phases</summary>${
        group.routes.length
          ? table(
              ['Route', 'Samples using route', 'Upload (B)', 'Download (B)', 'WAN (B)', 'Requests'],
              group.routes.map((route) =>
                row(
                  route.path,
                  [route.samples, route.upload, route.download, route.wanBytes, route.requests].map(
                    format,
                  ),
                ),
              ),
            )
          : '<p>No metered routes.</p>'
      }</details></section>`,
    )
    .join('')
  const stages = runs.flatMap((run) =>
    run.stages.map((stage) =>
      row(run.label, [
        stage.name,
        stage.status,
        stage.report ?? '—',
        stage.issues.join(' · ') || (stage.validSample ? 'Included' : '—'),
      ]),
    ),
  )
  return `<!doctype html>
<html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Hotspot benchmark · ${escape(label)}</title>
<style>
  *{box-sizing:border-box}body{margin:0;background:#f2f5f8;color:#182b3c;font:16px/1.5 system-ui,sans-serif}
  main{max-width:70rem;margin:auto;padding:clamp(1rem,4vw,3rem)}header{margin-bottom:2rem}
  h1{font-size:clamp(2rem,4vw,3rem);line-height:1.1;margin:.25rem 0 1rem}h2{font-size:1.25rem;margin:0 0 .75rem}
  p{margin:.5rem 0 1rem}section{background:white;border:1px solid #d6e0e9;border-radius:.75rem;padding:clamp(.85rem,3vw,1.5rem);margin-block:1rem}
  .plot-row{margin-block:1rem}.plot-row span,.values{color:#455c71;font-size:.9rem}.track{display:flex;height:1.1rem;background:#edf2f6;border-radius:.25rem;overflow:hidden;margin:.35rem 0}
  .cold{background:#245fa8}.warm{background:#0d7669}.legend{display:inline-block;width:.8rem;height:.8rem;border-radius:.15rem;margin-right:.25rem}
  .table{overflow-x:auto}table{width:100%;border-collapse:collapse;font-variant-numeric:tabular-nums}th,td{padding:.5rem .65rem;border-bottom:1px solid #e3ebf2;text-align:right}th:first-child,td:first-child{text-align:left;overflow-wrap:anywhere}thead{background:#eff4f8}
  summary{cursor:pointer;font-weight:600;margin-block:1rem .5rem}code{overflow-wrap:anywhere}.issues{border-left:4px solid #a3541c}
</style>
<main><header><h1>Hotspot benchmark</h1><p><strong>${escape(label)}</strong> · ${protocol}</p><p>${workload}</p><p>${schedule}</p><p>${limits}</p></header>
${issues.length ? '<section class="issues"><h2>Run issues</h2><ul>' + issues.map((issue) => '<li>' + escape(issue) + '</li>').join('') + '</ul></section>' : ''}
<section><h2>Median WAN transfer</h2><p><span class="legend cold"></span> Cold startup &nbsp; <span class="legend warm"></span> Warm subtotal</p>
${chart || '<p>No usable samples.</p>'}
<p>Each subtotal is calculated per sample before taking the median. Independently calculated medians can differ from the sum shown by the stacked bars. Missing routes count as zero in the route medians.</p></section>
<section><h2>Candidate WAN change</h2>${table(
    ['Reference', 'Cold', 'Warm', 'All', 'Result'],
    comparisons.map((comparison) =>
      row(comparison.title, [
        ...headlineScopes.map((scope) => signed(comparison.changes?.[scope] ?? null)),
        comparisonSummary(comparison),
      ]),
    ),
  )}<p>Negative changes indicate less transfer. A zero-byte reference leaves percent change unavailable.</p></section>
${phases}
<section><h2>Stage results</h2>${stages.length ? table(['Run', 'Stage', 'Status', 'Raw report', 'Disposition'], stages) : '<p>No stage results.</p>'}</section>
</main></html>
`
}

const [label, baselineArg, ...extra] = process.argv.slice(2)
const baselineLabel = baselineArg || undefined
const safeLabel = (name) => /^[a-z0-9-]+$/.test(name ?? '')
if (
  !safeLabel(label) ||
  (baselineLabel !== undefined && !safeLabel(baselineLabel)) ||
  extra.length ||
  baselineLabel === label
)
  throw new Error('Usage: node scripts/performance/hotspot-report.mjs LABEL [BASELINE-LABEL]')

const directory = realpathSync(resolve('.artifacts/performance'))
const candidate = loadRun(label, directory)
const baseline = baselineLabel ? loadRun(baselineLabel, directory) : null
const runs = baseline ? [candidate, baseline] : [candidate]
const peers = summarize(candidate, 'peers', 'Candidate peers')
const baselinePeers = baseline && summarize(baseline, 'peers', 'Baseline peers')
const candidateCloud = summarize(candidate, 'cloud', 'Cloud-only control')
const baselineCloud =
  baseline &&
  summarize(baseline, 'cloud', candidateCloud ? 'Baseline cloud-only' : 'Cloud-only control')
const cloud = candidateCloud ?? baselineCloud
const issues = runs.flatMap((run) => run.issues.map((issue) => run.label + ' — ' + issue))
if (!peers) issues.push('Candidate peer samples are missing')
if (baseline && !baselinePeers) issues.push('Baseline peer samples are missing')
if (!cloud) issues.push('Cloud-only control samples are missing')
if (candidate.manifest && baseline?.manifest) {
  if (JSON.stringify(candidate.environment) !== JSON.stringify(baseline.environment))
    issues.push('Baseline and candidate browsers, harnesses or fixtures differ')
  for (const field of ['profile', 'workload', 'meter', 'node', 'host', 'samples']) {
    if (candidate.manifest[field] !== baseline.manifest[field])
      issues.push('Baseline and candidate manifest differ in ' + field)
  }
}

const comparisons = [compare(peers, cloud, 'Cloud-only control', issues)]
if (baseline) comparisons.push(compare(peers, baselinePeers, 'Baseline peers', issues, 50))
const metrics = {
  reportVersion,
  protocol,
  label,
  baselineLabel: baselineLabel ?? null,
  runs: runs.map(({ label, manifest, environment, stages }) => ({
    label,
    manifest,
    environment,
    stages,
  })),
  groups: [cloud, candidateCloud && baselineCloud, baselinePeers, peers].filter(Boolean),
  comparisons,
  issues,
}

writeFileSync(join(directory, label + '-report-v1.html'), renderHtml(metrics))
writeFileSync(join(directory, label + '-card.md'), renderCard(metrics))
writeFileSync(join(directory, label + '-metrics.json'), JSON.stringify(metrics, null, 2) + '\n')
if (issues.length) process.exitCode = 1
