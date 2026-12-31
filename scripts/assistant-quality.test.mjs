import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

import { buildReview, reviewWindow, stateSchema } from './assistant-quality-review.mjs'
import { DAY, railwayResult, parseWebsite, readWebsite } from './assistant-quality-sources.mjs'
import { runQuality } from './assistant-quality.mjs'

const now = Date.parse('2026-12-13T16:00:00.000Z')
const hour = DAY / 24
const at = (hours) => new Date(now + hours * hour).toISOString()
const timestamp = at(-12)
const observation = {
  provider: 'openai',
  model: 'gpt-6-luna',
  version: 'ashbal_agent_v1',
  tools: ['get_my_attendance'],
  signal: 'ok',
  intent: 'attendance_read',
  tokens: 22,
  elapsed_ms: 10,
  route: 'inference',
  features: ['language_ar', 'weekday', 'correction', 'month_name', 'mixed_language'],
}
const website = {
  ...observation,
  observed_at: timestamp,
  updated_at: timestamp,
  role: 'student',
  locale: 'ar',
  build: 'a'.repeat(40),
  rating: null,
  repeated: false,
  flagged: false,
  session_number: 1,
  turn_number: 1,
}
const webOutput = (...rows) =>
  [...rows, { complete: true }].map((row) => JSON.stringify(row)).join('\n')

function localState(t) {
  const root = mkdtempSync(join(tmpdir(), 'ashbal-quality-test-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const directory = join(root, 'ashbal', 'assistant-quality')
  return { root, directory, file: join(directory, 'state.json') }
}

test('preflight and scheduled review read the website view once without any Telegram calls', async (t) => {
  const { root, file } = localState(t)
  const calls = []
  const run = ([command]) => {
    calls.push(command)
    assert.equal(command, 'ssh')
    return webOutput({ ...website, rating: 'down' })
  }
  for (const mode of ['--check-live', '--collect']) {
    calls.length = 0
    const report = await runQuality([mode], { root, clock: () => now, run })
    assert.deepEqual(calls, ['ssh'])
    assert.equal(report.scope, 'website')
    assert.equal(report.current_24h.website.turns, 1)
    assert.equal(report.current_24h.website.feedback.down, 1)
    assert.deepEqual(report.new_findings, { website: { negative_feedback: 1 } })
    assert.doesNotMatch(JSON.stringify(report), /telegram/i)
    assert.equal(existsSync(file), mode === '--collect')
  }
})

test('reads all deployed harness versions during rollout and rejects unknown metadata', () => {
  for (const version of [
    'ashbal_agent_v1',
    'ashbal_agent_v2',
    'ashbal_agent_v3',
    'ashbal_agent_v4',
    'ashbal_agent_v5',
  ]) {
    assert.equal(parseWebsite(webOutput({ ...website, version }))[0].version, version)
  }
  assert.throws(() => parseWebsite(webOutput({ ...website, version: 'unknown' })))
})

test('accepts each supported assistant model on the website', () => {
  for (const model of [
    'gpt-6-luna',
    'gpt-6.1-terra',
    'gpt-6.2-sol',
    'gpt-6.2-astra',
    'gpt-6.3-astra',
  ]) {
    const config = { provider: 'openai', model }
    assert.equal(parseWebsite(webOutput({ ...website, ...config }))[0].model, model)
  }
})

test('distinguishes upstream rate limits from failures to understand the request', () => {
  const rows = parseWebsite(webOutput({ ...website, signal: 'rate_limited', flagged: true }))
  const { report } = buildReview(rows, reviewWindow(now), null)
  assert.deepEqual(report.new_findings.website, { rate_limited: 1 })
  assert.equal(report.current_24h.all.failures, 1)
})

test('uses a fixed read-only query on the Ashbal production metadata view', () => {
  const calls = []
  const events = readWebsite((args, input) => {
    calls.push({ args, input })
    return webOutput(website)
  })
  assert.equal(events.length, 1)
  assert.equal(calls.length, 1)
  const [ssh] = calls
  assert.deepEqual(ssh.args.slice(0, 5), [
    'ssh',
    '--project',
    '4976415b-44bb-4fe4-a0c3-2c20d8046c01',
    '--environment',
    '8d47fdf9-95b6-48d4-bd5c-3ab68da074cd',
  ])
  assert.deepEqual(ssh.args.slice(5), [
    '--service',
    'Postgres',
    '--',
    'psql',
    '-X',
    '-qAt',
    '-U',
    'postgres',
    '-d',
    'railway',
    '-v',
    'ON_ERROR_STOP=1',
    '-f',
    '-',
  ])
  assert.match(ssh.input, /^BEGIN READ ONLY;/)
  assert.deepEqual(
    [...ssh.input.matchAll(/\bFROM public\.\w+/g)].map(([value]) => value),
    ['FROM public.assistant_quality_review'],
  )
  assert.doesNotMatch(ssh.input, /chat_id|feedback_id|message_index|\bSELECT \*/i)
})

test('rejects free text, unknown labels and malformed responses with fixed errors', () => {
  const privateText = 'synthetic secret https://example.test/secret?token=example'
  for (const payload of [
    { ...website, secret: privateText },
    { ...website, tools: [privateText] },
    { ...website, tools: ['update_student'] },
    { ...website, build: privateText },
    { ...website, version: privateText },
    { ...website, version: 'wartaq_agent_v1' },
    { ...website, rating: 'invalid' },
    { ...website, updated_at: at(-13) },
  ]) {
    assert.throws(() => parseWebsite(webOutput(payload)), { message: 'website_metadata_invalid' })
  }
  assert.throws(() => parseWebsite(privateText), { message: 'website_incomplete' })
  assert.throws(() => parseWebsite(`${privateText}\n${webOutput()}`), {
    message: 'website_metadata_invalid',
  })
})

test('compares periods and detects repeats, loops and possible website abandonment without identifiers', () => {
  const web = parseWebsite(
    webOutput(
      { ...website, signal: 'clarification' },
      {
        ...website,
        observed_at: at(-11),
        updated_at: at(-11),
        turn_number: 2,
        signal: 'clarification',
        repeated: true,
      },
      {
        ...website,
        observed_at: at(-36),
        updated_at: at(-36),
        session_number: 2,
        signal: 'provider_failure',
      },
    ),
  )
  const { report, next } = buildReview([...web, web[1]], reviewWindow(now), null)
  assert.deepEqual(report.new_findings.website, {
    clarification_loop: 1,
    possible_abandonment: 1,
    repeated_request: 1,
  })
  assert.equal(report.current_24h.website.turns, 2)
  assert.equal(report.previous_24h.all.failures, 1)
  assert.equal(report.failure_rate_change_basis_points, -10_000)
  assert.equal(report.patterns[0].turns.length, 2)
  assert.ok(stateSchema.safeParse(next).success)
  assert.doesNotMatch(
    JSON.stringify({ report, next }),
    /session_number|turn_number|observed_at|updated_at|a{40}/,
  )
})

test('finds delayed abandonment and missed runs while suppressing duplicates after ordinal changes', () => {
  const initial = { ...website, observed_at: at(-2), updated_at: at(-2), signal: 'clarification' }
  const first = buildReview(parseWebsite(webOutput(initial)), reviewWindow(now), null)
  assert.deepEqual(first.report.new_findings.website, {})
  const shifted = { ...initial, session_number: 17 }
  const missed = { ...website, observed_at: at(1), updated_at: at(1), signal: 'wrong_tool' }
  const later = now + 3 * DAY
  const next = buildReview(
    parseWebsite(webOutput(shifted, missed)),
    reviewWindow(later, first.next),
    first.next,
  )
  assert.equal(next.report.backlog_findings, 2)
  assert.deepEqual(next.report.new_findings.website, { possible_abandonment: 1, wrong_tool: 1 })
  const rerun = buildReview(
    parseWebsite(webOutput({ ...shifted, session_number: 4 }, missed)),
    reviewWindow(later + hour, next.next),
    next.next,
  )
  assert.deepEqual(rerun.report.new_findings.website, {})
  assert.equal(reviewWindow(later + 8 * DAY, next.next).retentionGap, true)
})

test('reflects superseded and cleared ratings without reissuing an unchanged finding', () => {
  const bad = { ...website, signal: 'wrong_tool', rating: 'down' }
  const first = buildReview(parseWebsite(webOutput(bad)), reviewWindow(now), null)
  assert.equal(first.report.new_findings.website.negative_feedback, 1)
  const secondTime = now + hour
  const up = { ...bad, rating: 'up', updated_at: at(0.5) }
  const second = buildReview(
    parseWebsite(webOutput(up)),
    reviewWindow(secondTime, first.next),
    first.next,
  )
  assert.deepEqual(second.report.feedback_changes, { up: 1 })
  assert.deepEqual(second.report.new_findings.website, {})
  assert.deepEqual(second.report.current_24h.website.feedback, { up: 1, down: 0 })
  const cleared = { ...up, rating: null, updated_at: at(1.5) }
  const third = buildReview(
    parseWebsite(webOutput(cleared)),
    reviewWindow(now + 2 * hour, second.next),
    second.next,
  )
  assert.deepEqual(third.report.feedback_changes, { cleared: 1 })
  assert.deepEqual(third.report.current_24h.website.issues, { wrong_tool: 1 })
})

test('accounts for feedback on an otherwise clean turn outside the comparison windows', () => {
  const old = { ...website, observed_at: at(-72), updated_at: at(-72) }
  const first = buildReview(parseWebsite(webOutput(old)), reviewWindow(now), null)
  const rated = { ...old, rating: 'up', updated_at: at(0.5) }
  const second = buildReview(
    parseWebsite(webOutput(rated)),
    reviewWindow(now + hour, first.next),
    first.next,
  )
  assert.deepEqual(second.report.feedback_changes, { up: 1 })
  assert.deepEqual(second.report.new_findings.website, {})
  assert.equal(second.report.current_24h.website.turns, 0)
  const third = buildReview(
    parseWebsite(webOutput(rated)),
    reviewWindow(now + 2 * hour, second.next),
    second.next,
  )
  assert.deepEqual(third.report.feedback_changes, {})
})

test('rejects incomplete or oversized website responses', () => {
  assert.throws(() => readWebsite(() => ''), { message: 'website_incomplete' })
  assert.throws(() => parseWebsite(webOutput(...Array(50_001).fill(website))), {
    message: 'website_limit',
  })
})

test('preflight leaves a missing cursor absent and preserves an existing cursor on success', async (t) => {
  const { root, file } = localState(t)
  const run = () => webOutput(website)
  const clock = () => now
  const preview = await runQuality(['--check-live'], { root, run, clock })
  assert.equal(preview.mode, 'check_live')
  assert.equal(preview.current_24h.website.turns, 1)
  assert.equal(existsSync(file), false)

  await runQuality(['--collect'], { root, run, clock })
  const original = readFileSync(file, 'utf8')
  assert.equal(stateSchema.parse(JSON.parse(original)).through, now)
  const nextClock = () => now + hour
  await runQuality(['--check-live'], { root, run, clock: nextClock })
  assert.equal(readFileSync(file, 'utf8'), original)
  await runQuality(['--collect'], { root, run, clock: nextClock })
  assert.equal(JSON.parse(readFileSync(file, 'utf8')).through, nextClock())
})

test('resumes a combined checkpoint without replaying website findings or carrying over other votes', async (t) => {
  const { root, file } = localState(t)
  const rated = { ...website, rating: 'down', observed_at: at(-2), updated_at: at(-2) }
  const first = await runQuality(['--collect'], {
    root,
    clock: () => now,
    run: () => webOutput(rated),
  })
  assert.equal(first.new_findings.website.negative_feedback, 1)
  const previous = JSON.parse(readFileSync(file, 'utf8'))
  const oldTelegramKey = 'f'.repeat(64)
  previous.seen[oldTelegramKey] = { rating: 'up', issues: [] }
  writeFileSync(file, JSON.stringify(previous))
  const resumed = await runQuality(['--collect'], {
    root,
    clock: () => now + hour,
    run: () => webOutput(rated),
  })
  assert.equal(resumed.review_since, at(-2))
  assert.deepEqual(resumed.new_findings, { website: {} })
  assert.deepEqual(resumed.feedback_changes, {})
  assert.deepEqual(resumed.current_24h.website.feedback, { up: 0, down: 1 })
  const next = stateSchema.parse(JSON.parse(readFileSync(file, 'utf8')))
  assert.equal(next.through, now + hour)
  assert.equal(Object.hasOwn(next.seen, oldTelegramKey), false)
})

test('source and report failures preserve the previous cursor and release the lock', async (t) => {
  const { root, directory, file } = localState(t)
  const run = () => webOutput(website)
  await runQuality(['--collect'], { root, run, clock: () => now })
  const before = readFileSync(file, 'utf8')
  const clock = () => now + hour
  const neverPublish = () => assert.fail('Failed source published a report')
  for (const [source, error] of [
    [() => JSON.stringify(website), 'website_incomplete'],
    [() => webOutput({ ...website, text: 'private' }), 'website_metadata_invalid'],
    [() => railwayResult({ status: 1, stderr: 'private detail' }, 'ssh'), 'ssh_unavailable'],
    [
      () => railwayResult({ status: 1, stderr: 'HTTP 429 private detail' }, 'ssh'),
      'railway_rate_limited',
    ],
  ]) {
    let attempts = 0
    const read = () => {
      attempts++
      return source()
    }
    await assert.rejects(
      runQuality(['--collect'], { root, clock, run: read, publish: neverPublish }),
      {
        message: error,
      },
    )
    assert.equal(attempts, 1)
    assert.equal(readFileSync(file, 'utf8'), before)
    assert.deepEqual(readdirSync(directory), ['state.json'])
  }

  await assert.rejects(
    runQuality(['--collect'], {
      root,
      run,
      clock,
      publish: () => {
        throw new Error('synthetic output failure')
      },
    }),
    { message: 'report_unavailable' },
  )
  assert.equal(readFileSync(file, 'utf8'), before)
  assert.deepEqual(readdirSync(directory), ['state.json'])
})

test('rejects invalid and future cursor state before accessing the website', async (t) => {
  const { root, directory, file } = localState(t)
  const run = () => webOutput()
  await runQuality(['--collect'], { root, run, clock: () => now })
  for (const [contents, error] of [
    ['malformed', 'state_invalid'],
    [JSON.stringify({ version: 1, through: now + hour, seen: {} }), 'state_clock_invalid'],
  ]) {
    writeFileSync(file, contents)
    await assert.rejects(
      runQuality(['--collect'], {
        root,
        clock: () => now,
        run: () => assert.fail('Invalid cursor accessed a source'),
      }),
      { message: error },
    )
    assert.equal(readFileSync(file, 'utf8'), contents)
    assert.deepEqual(readdirSync(directory), ['state.json'])
  }
})

test('a concurrent collect is rejected before accessing the website', async (t) => {
  const { root, directory, file } = localState(t)
  const ready = Promise.withResolvers()
  const finish = Promise.withResolvers()
  const collecting = runQuality(['--collect'], {
    root,
    clock: () => now,
    run: () => webOutput(),
    publish: () => {
      ready.resolve()
      return finish.promise
    },
  })
  try {
    await Promise.race([ready.promise, collecting])
    assert.equal(existsSync(join(directory, 'collect.lock')), true)
    await assert.rejects(runQuality(['--check-live'], { root, run: neverRead }), {
      message: 'state_busy',
    })
    function neverRead() {
      assert.fail('Concurrent preflight accessed a source')
    }
    await assert.rejects(
      runQuality(['--collect'], {
        root,
        clock: () => now,
        run: () => assert.fail('Concurrent collector accessed a source'),
      }),
      { message: 'state_busy' },
    )
    assert.equal(existsSync(file), false)
  } finally {
    finish.resolve()
    await collecting
  }
  assert.equal(JSON.parse(readFileSync(file, 'utf8')).through, now)
  assert.deepEqual(readdirSync(directory), ['state.json'])
})

test('offline CLI dry run needs no Railway binary and leaves no state', (t) => {
  const { root } = localState(t)
  const cli = fileURLToPath(new URL('./assistant-quality.mjs', import.meta.url))
  const env = { PATH: root, LOCALAPPDATA: root, XDG_STATE_HOME: root }
  if (process.platform === 'win32') env.SystemRoot = process.env.SystemRoot
  const invoke = (mode) => spawnSync(process.execPath, [cli, mode], { env, encoding: 'utf8' })
  const result = invoke('--dry-run')
  assert.equal(result.status, 0, result.stderr)
  assert.equal(JSON.parse(result.stdout).mode, 'dry_run')
  assert.equal(JSON.parse(result.stdout).scope, 'website')
  assert.doesNotMatch(result.stdout, /telegram/i)
  assert.deepEqual(readdirSync(root), [])
  for (const [mode, error] of [
    ['--synthetic-secret', 'usage'],
    ['--check-live', 'railway_cli_unavailable'],
  ]) {
    const invalid = invoke(mode)
    assert.equal(invalid.status, 1)
    assert.equal(invalid.stdout, '')
    assert.deepEqual(JSON.parse(invalid.stderr), { error })
  }
  assert.deepEqual(readdirSync(join(root, 'ashbal', 'assistant-quality')), [])
})
