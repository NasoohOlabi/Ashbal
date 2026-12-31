import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it } from 'vitest-runner'

it('warns without blocking on labelled actions and missing tooltips', () => {
  mkdirSync('.artifacts/scratch', { recursive: true })
  const dir = mkdtempSync('.artifacts/scratch/actions-')
  try {
    const file = join(dir, 'actions.tsx')
    writeFileSync(
      file,
      `import { Plus as Add, Download } from 'lucide-react'
export const Controls = () => <>
  <Button><Add />{tr('Create homework', 'إنشاء واجب')}</Button>
  <button aria-label="Export"><Download /></button>
  <Button aria-label={label} title={label}><Add /></Button>
  <button role="tab"><Add />New</button>
  <a href="/"><Download />Report</a>
  <button><Add /><span>Record</span></button>
</>`,
    )
    const result = spawnSync(
      process.execPath,
      [
        'node_modules/oxlint/bin/oxlint',
        '-c',
        '.oxlint-actions.json',
        '--no-ignore',
        '--format',
        'json',
        file,
      ],
      { encoding: 'utf8' },
    )
    expect(result.status, result.stderr).toBe(0)
    expect(JSON.parse(result.stdout).diagnostics).toMatchObject(
      [3, 4].map((line) => ({
        code: 'ashbal(icon-only-actions)',
        severity: 'warning',
        labels: [{ span: { line } }],
      })),
    )
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

it('rejects unnamed Lucide buttons and fields while accepting visible or associated labels', () => {
  mkdirSync('.artifacts/scratch', { recursive: true })
  const dir = mkdtempSync('.artifacts/scratch/control-labels-')
  try {
    const file = join(dir, 'controls.tsx')
    writeFileSync(
      file,
      `import { X as Close } from 'lucide-react'
export const Controls = () => <>
  <button><Close aria-hidden="true" /></button>
  <input />
  <button aria-label="Close"><Close /></button>
  <button><Close /> Close</button>
  <label>Name<input /></label>
  <label htmlFor="phone">Phone</label><input id="phone" />
  <input hidden type="file" />
</>`,
    )
    const result = spawnSync(
      process.execPath,
      ['node_modules/oxlint/bin/oxlint', '--no-ignore', '--format', 'json', file],
      { encoding: 'utf8' },
    )
    expect(result.status, result.stderr).toBe(1)
    expect(JSON.parse(result.stdout).diagnostics).toMatchObject([
      { code: 'ashbal(control-labels)', labels: [{ span: { line: 3 } }] },
      { code: 'ashbal(control-labels)', labels: [{ span: { line: 4 } }] },
    ])
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
