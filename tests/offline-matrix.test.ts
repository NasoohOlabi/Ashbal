import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtemp, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test } from 'vitest-runner'
import {
  awaitOfflineWorkers,
  compareFailures,
  gateShard,
  gateSummary,
  partitionCases,
  readShard,
} from '../scripts/performance/offline-matrix'

const scenarios = ['course-list', 'note', 'profile', 'settings'].map((id) => ({ id }))
const cases = partitionCases(scenarios, 1, /./).parallel[0]

test('parallel browsers wait for all nonempty workers and fail closed on missing setup', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'ashbal-ready-'))
  try {
    const { parallel } = partitionCases(scenarios, 3, /^(course-list|note)\//)
    const active = parallel.filter((group) => group.length).length
    assert.equal(active, 2)
    let launched = false
    const first = awaitOfflineWorkers(dir, '0', active).then(() => {
      launched = true
    })
    await expect.poll(() => readdir(dir)).toEqual(['0'])
    assert.equal(launched, false)
    await Promise.all([first, awaitOfflineWorkers(dir, '1', active)])
    assert.equal(launched, true)
    await assert.rejects(awaitOfflineWorkers(dir, '2', 4, 0), /Timed out/)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('completed workers release the next shard even with a lingering handle and keep their exit code', () => {
  for (const [held, status] of [
    [false, 0],
    [true, 0],
    [true, 1],
  ] as const) {
    const script = `
      import { finishOfflineWorker } from './scripts/performance/offline-matrix.ts'
      if (${held}) setInterval(() => {}, 60_000)
      process.exitCode = ${status}
      finishOfflineWorker('fixture', 50)
    `
    const worker = spawnSync(process.execPath, ['--input-type=module', '--eval', script], {
      encoding: 'utf8',
      timeout: 3000,
    })
    assert.ifError(worker.error)
    assert.equal(worker.status, status, worker.stderr)
    assert.equal(worker.stderr.includes('fixture'), held)
    if (held) assert.match(worker.stderr, /Timeout/)
  }
})

test('parallel and focused audits keep every selected mode and the original write index', () => {
  const { parallel } = partitionCases(scenarios, 3, /./)
  assert.deepEqual(
    parallel.flat().sort((a, b) => a.index - b.index),
    cases,
  )
  assert.equal(new Set(cases.map(({ id }) => id)).size, 12)
  const focused = partitionCases(scenarios, 3, /^(course-list|settings)\/(offline|reconnect)$/)
  assert.deepEqual(
    focused.parallel.map((group) => group.map(({ index }) => index)),
    [[0, 2], [9, 11], []],
  )
  assert.throws(() => partitionCases(scenarios, 3, /unknown/), /no cases/)
  assert.throws(() => partitionCases([...scenarios, scenarios[0]], 3, /./), /Duplicate/)
})

test('timing-sensitive checks run apart from other workers without changing the matrix', () => {
  const catalogue = [
    ...scenarios,
    { id: 'attendance-chart-download' },
    { id: 'roster-search' },
    { id: 'local-language-theme' },
    { id: 'account-settings' },
    { id: 'dashboard' },
    { id: 'attendance-filters' },
  ]
  const serial = partitionCases(catalogue, 1, /./)
  const { isolated, parallel } = partitionCases(catalogue, 3, /./)
  assert.deepEqual(serial.isolated, [])
  assert.deepEqual(isolated, serial.parallel[0].slice(cases.length))
  assert.deepEqual(
    [...isolated, ...parallel.flat()].sort((a, b) => a.index - b.index),
    serial.parallel[0],
  )
  const focused = partitionCases(catalogue, 3, /^roster-search\/stalled$/)
  assert.deepEqual(focused.parallel.flat(), [])
  assert.deepEqual(
    focused.isolated.map(({ index }) => index),
    [16],
  )
})

test('CI shards cover every mode once and retain isolated checks and baseline entries', () => {
  const catalogue = [...scenarios, { id: 'roster-search' }, { id: 'account-settings' }]
  const known = { 'profile/offline': 'open', 'roster-search/stalled': 'save' }
  const pools = ['1/2', '2/2'].map((shard) => gateShard(catalogue, shard, known))
  const all = partitionCases(catalogue, 1, /./).parallel[0].map(({ id }) => id)
  assert.deepEqual(pools.flatMap((pool) => pool.selected).sort(), all.sort())
  assert.deepEqual(pools[0].baseline, known)
  assert.deepEqual(pools[1].baseline, {})
  assert.equal(pools[0].selected.includes('account-settings/offline'), false)
  assert.equal(pools[1].selected.includes('account-settings/reconnect'), true)
  for (const shard of ['0/2', '3/2', '1/0', '1/8', 'x']) {
    assert.throws(() => gateShard(catalogue, shard, known), /Invalid/)
  }
  assert.throws(() => gateShard(catalogue, '1/2', { 'removed/offline': 'open' }), /Unknown/)
})

test('only an ordered checkpoint for the same run and browser can resume', () => {
  const key = { identity: 'run', browser: 'version' }
  const result = { id: cases[0].id, passed: true, steps: [{ name: 'open', passed: true }] }
  const saved = { ...key, results: [result], requests: [{ path: '/api/me' }] }
  assert.deepEqual(readShard(saved, cases, key), saved)
  assert.equal(readShard(saved, cases, { ...key, browser: 'new' }), undefined)
  assert.equal(readShard(saved, cases, { ...key, identity: 'new' }), undefined)
  assert.throws(() => readShard(saved, cases), /Incomplete/)
  assert.throws(() => readShard({ ...saved, results: [result, result] }, cases, key), /Invalid/)
  assert.throws(
    () => readShard({ ...saved, results: [{ ...result, passed: false }] }, cases, key),
    /Invalid/,
  )
})

test('the gate detects regressions, extra failures and fixes even at an unchanged failure count', () => {
  const known = { 'profile/offline': 'open', 'settings/stalled': 'save' }
  const failed = (id: string, ...names: string[]) => ({
    id,
    passed: false,
    steps: names.map((name) => ({ name, passed: false })),
  })
  const original = [failed('profile/offline', 'open'), failed('settings/stalled', 'save')]
  assert.deepEqual(compareFailures(original, known).changes, [])
  assert.deepEqual(compareFailures(original, {}).changes, Object.keys(known))
  assert.deepEqual(compareFailures([original[0], failed('note/offline', 'save')], known).changes, [
    'settings/stalled',
    'note/offline',
  ])
  assert.deepEqual(
    compareFailures(
      [failed('profile/offline', 'setup'), failed('settings/stalled', 'save', 'runner')],
      known,
    ).changes,
    Object.keys(known),
  )
})

test('CI shows real pass counts and names changed outcomes even when totals match', () => {
  const known = { 'profile/offline': 'open', 'settings/stalled': 'save' }
  const stable = gateSummary(3, known, { failures: known, changes: [] })
  assert.match(stable, /1 of 3 cases passed.*2 failed.*2 known failures/)
  assert.match(stable, /All outcomes match the baseline/)
  const changed = gateSummary(3, known, {
    failures: { 'profile/offline': 'setup', 'notes/offline': 'save' },
    changes: ['profile/offline', 'settings/stalled', 'notes/offline'],
  })
  assert.match(changed, /profile\/offline.*open.*setup/)
  assert.match(changed, /settings\/stalled.*save.*No failure recorded/)
  assert.match(changed, /notes\/offline.*Pass.*save/)
})
