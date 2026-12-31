import { execFileSync, spawn } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { expect, test } from 'vitest-runner'

const script = resolve('scripts/coordinate.mjs')

test('one coordinator per project across a burst, safe takeover and owner-only release', async () => {
  const cwd = mkdtempSync(join(tmpdir(), 'ashbal-election-'))
  // Hooks may inherit Git variables pointing to the real checkout.
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_')),
  )
  function run(currentThreadId, threads, extra = {}, ...args) {
    return new Promise((accept, reject) => {
      const child = spawn(process.execPath, [script, ...args], { cwd, env })
      let out = '',
        err = ''
      child.stdout.on('data', (data) => {
        out += data
      })
      child.stderr.on('data', (data) => {
        err += data
      })
      child.on('error', reject)
      child.on('close', (code) => (code === 0 ? accept(out) : reject(new Error(err))))
      child.stdin.end(JSON.stringify({ currentThreadId, projectId: 'ashbal', threads, ...extra }))
    }).then((text) => JSON.parse(text))
  }
  try {
    execFileSync('git', ['init', '-q'], { cwd, env })
    const threads = Array.from({ length: 6 }, (_, i) => ({
      threadId: String(i),
      status: 'running',
    }))
    for (const flags of [
      { readOnly: true },
      { status: 'waiting' },
      { movedTo: true },
      { waitingForInput: true },
      { blockedOnThreadWait: true },
    ]) {
      await expect(run('0', [{ ...threads[0], ...flags }])).rejects.toThrow(
        'Expected an active writable T3 thread',
      )
    }
    const results = await Promise.all(threads.map((t) => run(t.threadId, threads)))
    const leaders = results.filter((r) => r.role === 'coordinator')
    expect(leaders).toHaveLength(1)
    const owner = leaders[0].coordinatorId
    expect(results.every((r) => r.coordinatorId === owner)).toBe(true)
    const next = threads.find((t) => t.threadId !== owner)
    expect(await run(next.threadId, [next])).toEqual({
      role: 'worker',
      coordinatorId: owner,
      needsConfirmation: true,
    })
    expect(await run(next.threadId, threads, {}, '--release')).toEqual({ released: false })
    expect(await run(next.threadId, threads, { projectId: 'other' })).toMatchObject({
      role: 'coordinator',
    })
    const child = { threadId: 'child', parentThreadId: next.threadId, status: 'running' }
    expect(await run('child', [child])).toEqual({ role: 'child', coordinatorId: next.threadId })
    expect(
      await run(next.threadId, [next, { threadId: owner, status: 'completed' }]),
    ).toMatchObject({ role: 'coordinator' })
    expect(await run(owner, threads, {}, '--release')).toEqual({ released: false })
    expect(await run(owner, threads, { confirmedGone: next.threadId })).toMatchObject({
      role: 'worker',
    })
    expect(
      await run(owner, [{ threadId: owner, status: 'running' }], { confirmedGone: next.threadId }),
    ).toMatchObject({ role: 'coordinator' })
    expect(await run(owner, threads, {}, '--release')).toEqual({ released: true })
    expect(await run(next.threadId, threads)).toMatchObject({ role: 'coordinator' })
    const self = threads.find((t) => t.threadId === owner)
    await expect(run(owner, [self, { threadId: next.threadId }])).rejects.toThrow(
      'Coordinator status missing',
    )
    expect(await run(owner, [self, { ...next, status: 'waiting' }])).toMatchObject({
      role: 'coordinator',
    })
    expect(await run(next.threadId, [next, { ...self, waitingForInput: true }])).toMatchObject({
      role: 'coordinator',
    })
  } finally {
    rmSync(cwd, { recursive: true, force: true })
  }
}, 20000)
