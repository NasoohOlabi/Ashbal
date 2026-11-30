import { test } from 'vitest-runner'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { spawnSync } from 'node:child_process'

const script = resolve('scripts/performance/benchmark-card.mjs')
test('reports compare only compatible complete runs and escape journey names', () => {
  const root = mkdtempSync(join(tmpdir(), 'ashbal-report-'))
  const dir = join(root, '.artifacts/performance')
  mkdirSync(dir, { recursive: true })
  const write = (name: string, value: unknown) =>
    writeFileSync(join(dir, name), JSON.stringify(value))
  const run = (...args: string[]) =>
    spawnSync(process.execPath, [script, ...args], { cwd: root, encoding: 'utf8' })
  const manifest = {
    profile: 'local',
    protocol: 'v1',
    host: { os: 'test' },
    fixtureFingerprint: 'fixture',
    workloadFingerprint: 'work',
    schemaFingerprint: 'schema',
    stages: [{ name: 'audit', status: 'passed', seconds: 1, report: 'audit.json' }],
  }
  try {
    write('audit.json', { steps: [{ label: '<script>alert(1)</script>', ms: 42, passed: true }] })
    write('base-benchmark.json', manifest)
    write('current-benchmark.json', manifest)
    {
      const result = run('current', 'base')
      assert.equal(result.status, 0, result.stderr)
    }
    let card = JSON.parse(readFileSync(join(dir, 'current-card.json'), 'utf8'))
    assert.equal(card.comparison.comparable, true)
    assert.equal(card.metrics.journeys.audit[0].ms, 42)
    const html = readFileSync(join(dir, 'current-report-v1.html'), 'utf8')
    assert.match(html, /&lt;script&gt;/)
    assert.doesNotMatch(html, /<script>alert/)
    write('current-benchmark.json', { ...manifest, schemaFingerprint: 'changed' })
    {
      const result = run('current', 'base')
      assert.equal(result.status, 0, result.stderr)
    }
    card = JSON.parse(readFileSync(join(dir, 'current-card.json'), 'utf8'))
    assert.equal(card.comparison.comparable, false)
    assert.equal(card.comparison.deltas, null)
    assert.ok(card.comparison.reasons.includes('schemaFingerprint'))
    write('current-benchmark.json', {
      ...manifest,
      stages: [{ ...manifest.stages[0], status: 'failed' }],
    })
    {
      const result = run('current', 'base')
      assert.equal(result.status, 0, result.stderr)
    }
    card = JSON.parse(readFileSync(join(dir, 'current-card.json'), 'utf8'))
    assert.equal(card.comparison.deltas, null)
    assert.equal(card.metrics.journeys.audit[0].ms, 42)
    write('current-benchmark.json', {
      ...manifest,
      stages: [{ ...manifest.stages[0], report: '../outside.json' }],
    })
    assert.notEqual(run('current', 'base').status, 0)
    assert.notEqual(run('../bad').status, 0)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
