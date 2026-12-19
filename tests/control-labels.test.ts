import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it } from 'vitest-runner'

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
