import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'vitest-runner'
import { inspect } from '../scripts/doctor.mjs'

test('reports scoped missing tools and dependencies without modifying the workspace', () => {
  const cwd = mkdtempSync(join(tmpdir(), 'ashbal-doctor-'))
  try {
    const env = { PATH: '', LOCALAPPDATA: cwd, XDG_CACHE_HOME: cwd }
    const basic = inspect({ cwd, env })
    assert.equal(basic.find((item) => item.label === 'Web dependencies').ok, false)
    assert.equal(
      basic.some((item) => item.label === 'docker'),
      false,
    )
    assert.equal(
      basic.some((item) => item.label === 'railway'),
      false,
    )
    const scoped = inspect({ cwd, env, args: ['--rust', '--live'] })
    assert.equal(scoped.find((item) => item.label === 'docker').ok, false)
    assert.equal(scoped.find((item) => item.label === 'railway').ok, false)
    mkdirSync(join(cwd, 'ashbal-tools', 'gitleaks', '8.30.1'), { recursive: true })
    writeFileSync(
      join(
        cwd,
        'ashbal-tools',
        'gitleaks',
        '8.30.1',
        process.platform === 'win32' ? 'gitleaks.exe' : 'gitleaks',
      ),
      '',
    )
    assert.equal(inspect({ cwd, env }).find((item) => item.label === 'Gitleaks').ok, true)
  } finally {
    rmSync(cwd, { recursive: true, force: true })
  }
})
