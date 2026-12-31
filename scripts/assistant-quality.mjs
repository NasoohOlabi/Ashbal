import { randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, rm, rmdir, stat, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'

import { buildReview, reviewWindow, stateSchema } from './assistant-quality-review.mjs'
import { DAY, parseTelegram, parseWebsite, readSources } from './assistant-quality-sources.mjs'

const stateLimit = 32 * 1024 * 1024
const errors = new Set([
  'usage',
  'state_invalid',
  'state_busy',
  'state_unavailable',
  'state_clock_invalid',
  'railway_cli_unavailable',
  'ssh_unavailable',
  'logs_unavailable',
  'deployment_unavailable',
  'website_incomplete',
  'website_limit',
  'website_metadata_invalid',
  'railway_rate_limited',
  'telegram_request_budget',
  'telegram_page_overflow',
  'telegram_interval_saturated',
  'telegram_record_limit',
  'telegram_metadata_invalid',
  'report_unavailable',
])

function localStateRoot() {
  return process.platform === 'win32'
    ? process.env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local')
    : process.env.XDG_STATE_HOME || join(homedir(), '.local', 'state')
}

async function loadState(path) {
  let bytes
  try {
    if ((await stat(path)).size > stateLimit) throw new Error('state_invalid')
    bytes = await readFile(path, 'utf8')
  } catch (error) {
    if (error.code === 'ENOENT') return null
    throw new Error(error.message === 'state_invalid' ? 'state_invalid' : 'state_unavailable')
  }
  try {
    return stateSchema.parse(JSON.parse(bytes))
  } catch {
    throw new Error('state_invalid')
  }
}

async function saveState(file, state, publish) {
  const contents = `${JSON.stringify(state)}\n`
  if (Buffer.byteLength(contents) > stateLimit) throw new Error('state_invalid')
  const pending = `${file}.${randomUUID()}.tmp`
  try {
    await writeFile(pending, contents, { flag: 'wx', mode: 0o600, flush: true })
    // Keep the prior cursor if the report could not be delivered.
    await publish()
    await rename(pending, file)
  } catch (error) {
    await rm(pending, { force: true }).catch(() => {})
    throw new Error(error.message === 'report_unavailable' ? error.message : 'state_unavailable')
  }
}

async function collect(directory, action) {
  const lock = join(directory, 'collect.lock')
  try {
    await mkdir(directory, { recursive: true, mode: 0o700 })
    await mkdir(lock, { mode: 0o700 })
  } catch (error) {
    throw new Error(error.code === 'EEXIST' ? 'state_busy' : 'state_unavailable')
  }
  try {
    return await action()
  } finally {
    await rmdir(lock).catch(() => {})
  }
}

function demo(now) {
  const observation = {
    provider: 'none',
    model: 'none',
    version: 'ashbal_agent_v1',
    tools: [],
    signal: 'clarification',
    intent: 'attendance_read',
    tokens: null,
    elapsed_ms: 10,
    route: 'deterministic',
    features: ['language_en', 'exact_date'],
  }
  const first = new Date(now - (9 * DAY) / 24).toISOString()
  const second = new Date(now - (8 * DAY) / 24).toISOString()
  const web = {
    ...observation,
    observed_at: first,
    updated_at: first,
    role: 'student',
    locale: 'en',
    build: null,
    repeated: false,
    rating: null,
    flagged: false,
    session_number: 1,
    turn_number: 1,
  }
  const followup = {
    ...web,
    observed_at: second,
    updated_at: second,
    turn_number: 2,
    features: ['language_en', 'relative_date', 'followup'],
  }
  const telegram = parseTelegram(
    JSON.stringify({
      timestamp: new Date(now - (36 * DAY) / 24).toISOString(),
      message: JSON.stringify({
        ...observation,
        message: 'ashbal_assistant_quality',
        channel: 'telegram',
        provider: 'openai',
        model: 'gpt-4.1-mini',
        route: 'inference',
        signal: 'provider_failure',
      }),
    }),
  )
  return [
    ...parseWebsite(
      [web, followup, { complete: true }].map((row) => JSON.stringify(row)).join('\n'),
    ),
    telegram,
  ]
}

export async function runQuality(
  args,
  { root = localStateRoot(), clock = Date.now, run, publish } = {},
) {
  const [mode] = args
  if (args.length !== 1 || !['--collect', '--check-live', '--dry-run'].includes(mode)) {
    throw new Error('usage')
  }

  async function emit(report) {
    try {
      await publish?.(report)
    } catch {
      throw new Error('report_unavailable')
    }
    return report
  }

  if (mode === '--dry-run') {
    const now = clock()
    return emit({ mode: 'dry_run', ...buildReview(demo(now), reviewWindow(now), null).report })
  }

  const directory = join(root, 'ashbal', 'assistant-quality')
  const file = join(directory, 'state.json')
  const review = async () => {
    const previous = await loadState(file)
    const window = reviewWindow(clock(), previous)
    const { report, next } = buildReview(readSources(window, run), window, previous)
    if (mode === '--check-live') return emit({ mode: 'check_live', ...report })
    const result = { mode: 'collect', ...report }
    await saveState(file, next, () => emit(result))
    return result
  }
  return collect(directory, review)
}

if (import.meta.main) {
  process.stdout.on('error', () => {})
  try {
    await runQuality(process.argv.slice(2), {
      publish: (report) =>
        new Promise((resolve, reject) => {
          process.stdout.write(`${JSON.stringify(report)}\n`, (error) => {
            if (error) reject(error)
            else resolve()
          })
        }),
    })
  } catch (error) {
    const code = errors.has(error.message) ? error.message : 'review_unavailable'
    process.stderr.write(`${JSON.stringify({ error: code })}\n`)
    process.exitCode = 1
  }
}
