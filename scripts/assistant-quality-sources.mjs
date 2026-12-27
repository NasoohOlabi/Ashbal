import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { delimiter, join } from 'node:path'

import { z } from 'zod'

const project = '4976415b-44bb-4fe4-a0c3-2c20d8046c01'
const production = '8d47fdf9-95b6-48d4-bd5c-3ab68da074cd'
const telegramService = 'e50acc5a-76c2-4b58-bf54-46aef23366fb'
const target = ['--project', project, '--environment', production]
const marker = 'ashbal_assistant_quality'
const websiteLimit = 50_000
const logLimit = 500
export const DAY = 24 * 60 * 60 * 1000
export const TTL = 7 * DAY

const sql = `BEGIN READ ONLY;
SET LOCAL statement_timeout = '30s';
SELECT row_to_json(review) FROM (
  SELECT to_char(observed_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS observed_at,
         to_char(updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS updated_at,
         role, locale, provider, model, version, build, tools, signal, intent,
         tokens, elapsed_ms, route, features, repeated, rating, flagged, session_number, turn_number
  FROM public.assistant_quality_review
  LIMIT ${websiteLimit + 1}
) AS review;
COMMIT;
SELECT '{"complete":true}';
`

const tools = z.enum([
  'get_notebook',
  'get_attendance_summary',
  'get_teacher_memorization',
  'get_admin_board',
  'list_student_flags',
  'list_qr_card_status',
  'save_student',
  'create_student_in_course',
  'merge_students',
  'update_profile',
  'record_teacher_memorization',
  'record_awqaf_assessments',
  'set_student_flag',
  'clear_student_flag',
  'get_account',
  'get_profile',
  'get_my_attendance',
  'list_courses',
  'find_students',
  'get_student_details',
  'get_course_attendance_view',
  'get_course_workflow',
  'get_notebook_history',
  'export_course_report',
  'sync_attendance',
  'sync_student',
  'append_events',
  'save_course',
  'set_course_status',
  'set_course_thresholds',
  'save_enrollment',
  'save_grades',
  'save_grade_decision',
  'set_handbook_received',
])
const feature = z.enum([
  'language_en',
  'language_ar',
  'exact_date',
  'relative_date',
  'date_range',
  'course_reference',
  'student_reference',
  'own_attendance',
  'count_requested',
  'file_requested',
  'status_requested',
  'has_context',
  'followup',
  'repeated_question',
  'dissatisfaction_cue',
  'guidance_requested',
  'write_requested',
  'approval',
  'report',
  'weekday',
  'correction',
  'month_name',
  'mixed_language',
])
const observation = z.object({
  provider: z.enum(['none', 'openai']),
  model: z.enum([
    'none',
    'custom',
    'gpt-6-luna',
    'gpt-6.1-terra',
    'gpt-6.2-sol',
    'gpt-6.2-astra',
    'gpt-6.3-astra',
    'gpt-4.1',
    'gpt-4.1-mini',
    'gpt-4.1-nano',
    'gpt-4o',
    'gpt-4o-mini',
    'gpt-5',
    'gpt-5-mini',
    'gpt-5-nano',
  ]),
  version: z.enum(['ashbal_agent_v1', 'ashbal_agent_v2', 'ashbal_agent_v3', 'ashbal_agent_v4']),
  tools: z.array(tools).max(16),
  signal: z.enum([
    'ok',
    'unsupported',
    'provider_failure',
    'rate_limited',
    'denied',
    'no_evidence',
    'clarification',
    'clarification_loop',
    'repeat',
    'likely_dissatisfaction',
    'wrong_tool',
    'invalid',
    'unavailable',
  ]),
  intent: z.enum([
    'attendance_read',
    'attendance_write',
    'attendance_report',
    'courses',
    'enrollment',
    'grades',
    'students',
    'notes',
    'account',
    'help',
    'unknown',
  ]),
  tokens: z.int().min(0).max(0xffffffff).nullable(),
  elapsed_ms: z.int().min(0).max(0xffffffff),
  route: z.enum(['help', 'deterministic', 'inference']),
  features: z.array(feature).max(24),
})

const timestamp = z.iso
  .datetime({ offset: true })
  .max(35)
  .refine((value) => Number.isFinite(Date.parse(value)))
export const rating = z.enum(['up', 'down']).nullable()
const website = observation
  .extend({
    observed_at: timestamp,
    updated_at: timestamp,
    role: z.enum(['administrator', 'teacher', 'student']),
    locale: z.enum(['en', 'ar']),
    build: z
      .string()
      .regex(/^(?:[0-9a-f]{16}|[0-9a-f]{40})$/)
      .nullable(),
    repeated: z.boolean(),
    rating,
    flagged: z.boolean(),
    session_number: z.int().positive(),
    turn_number: z.int().positive(),
  })
  .strict()
const responseKey = z.string().regex(/^[0-9a-f]{32}$/)
const feedback = z.strictObject({
  message: z.literal(marker),
  channel: z.literal('telegram'),
  response_key: responseKey,
  rating: z.enum(['up', 'down']),
})
const telegram = observation
  .extend({
    message: z.literal(marker),
    response_key: responseKey.optional(),
    channel: z.literal('telegram'),
  })
  .strict()
const logEnvelope = z.object({ timestamp, message: z.string().max(4096) })
const envelopeFields = {
  timestamp,
  level: z.enum(['info', 'warn', 'error', 'debug', 'trace']).optional(),
  severity: z.enum(['info', 'warn', 'error', 'debug', 'trace']).optional(),
}
const flatLog = telegram.extend(envelopeFields)
const completion = z.strictObject({ complete: z.literal(true) })

function json(line) {
  try {
    return JSON.parse(line)
  } catch {
    return null
  }
}

function validate(schema, input, failure) {
  const parsed = schema.safeParse(input)
  if (!parsed.success) throw new Error(failure)
  return parsed.data
}

function lines(output) {
  return output.split(/\r?\n/).filter((line) => line.trim())
}

export function parseWebsite(output) {
  const records = lines(output)
  const last = records.pop()
  if (!completion.safeParse(json(last)).success) throw new Error('website_incomplete')
  if (records.length > websiteLimit) throw new Error('website_limit')
  return records.map((line) => {
    const row = validate(website, json(line), 'website_metadata_invalid')
    if (Date.parse(row.updated_at) < Date.parse(row.observed_at)) {
      throw new Error('website_metadata_invalid')
    }
    return { ...row, channel: 'website' }
  })
}

export function parseTelegram(line) {
  const input = json(line)
  const { timestamp: observed_at, message } = validate(
    logEnvelope,
    input,
    'telegram_metadata_invalid',
  )
  // Railway may wrap stdout/stderr JSON as message text or promote its fields.
  const source = message === marker ? input : json(message)
  if (source && Object.hasOwn(source, 'rating')) {
    const event = validate(
      message === marker ? feedback.extend(envelopeFields) : feedback,
      source,
      'telegram_metadata_invalid',
    )
    return { observed_at, response_key: event.response_key, rating: event.rating }
  }
  const payload =
    message === marker
      ? validate(flatLog, input, 'telegram_metadata_invalid')
      : validate(telegram, source, 'telegram_metadata_invalid')
  const row = validate(observation, payload, 'telegram_metadata_invalid')
  return {
    ...row,
    channel: 'telegram',
    observed_at,
    updated_at: observed_at,
    repeated: row.signal === 'repeat' || row.features.includes('repeated_question'),
    rating: null,
    ...(payload.response_key ? { response_key: payload.response_key } : {}),
  }
}

function railwayExecutable() {
  if (process.platform !== 'win32') return 'railway'
  for (const directory of process.env.PATH?.split(delimiter) ?? []) {
    if (!directory) continue
    for (const suffix of ['railway.exe', 'node_modules/@railway/cli/bin/railway.exe']) {
      const path = join(directory.replace(/^"|"$/g, ''), suffix)
      if (existsSync(path)) return path
    }
  }
  throw new Error('railway_cli_unavailable')
}

export function railwayResult(result, command) {
  if (result.error?.code === 'ENOENT') throw new Error('railway_cli_unavailable')
  if (result.status !== 0 || result.error) {
    if (/\b429\b|too many requests|rate[ _-]?limit/i.test(result.stderr ?? '')) {
      throw new Error('railway_rate_limited')
    }
    throw new Error(`${command}_unavailable`)
  }
  return result.stdout
}

function runRailway(args, input) {
  const result = spawnSync(railwayExecutable(), args, {
    input,
    encoding: 'utf8',
    stdio: 'pipe',
    windowsHide: true,
    timeout: 45_000,
    maxBuffer: 32 * 1024 * 1024,
  })
  return railwayResult(result, args[0])
}

// This standalone CLI uses synchronous subprocesses. Space their starts even on fast empty pages.
export function pacedRailway(run, clock = () => performance.now(), wait = sleep) {
  let next = 0
  return (...args) => {
    const delay = next - clock()
    if (delay > 0) wait(Math.ceil(delay))
    next = clock() + 3000
    return run(...args)
  }
}

function sleep(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)
}

export function readSources({ from, until }, run = pacedRailway(runRailway)) {
  const web = parseWebsite(
    run(
      [
        'ssh',
        ...target,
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
      ],
      sql,
    ),
  )

  const deployments = validate(
    z.array(z.object({ id: z.uuid(), createdAt: timestamp, status: z.string() })),
    json(
      run([
        'deployment',
        'list',
        ...target,
        '--service',
        telegramService,
        '--limit',
        '100',
        '--json',
      ]),
    ),
    'telegram_metadata_invalid',
  )
  const active = deployments
    .filter((d) => ['SUCCESS', 'REMOVED', 'CRASHED', 'REMOVING'].includes(d.status))
    .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))
  if (!active.length) throw new Error('logs_unavailable')
  const workers = []
  for (const deployment of active) {
    const created = Date.parse(deployment.createdAt)
    if (created >= until) continue
    workers.push({ id: deployment.id, start: Math.max(from, created) })
    if (created < from - DAY) break
  }
  const requestLimit = 64
  if (workers.length > requestLimit) throw new Error('telegram_request_budget')
  let requests = 0
  function readLogs(start, end, deployment) {
    requests += 1
    if (requests > requestLimit) throw new Error('telegram_request_budget')
    const page = lines(
      run([
        'logs',
        ...target,
        '--service',
        telegramService,
        '--deployment',
        '--json',
        '--filter',
        marker,
        '--since',
        new Date(start - 1).toISOString(),
        '--until',
        new Date(end).toISOString(),
        '--lines',
        String(logLimit),
        deployment,
      ]),
    )
    if (page.length > logLimit) throw new Error('telegram_page_overflow')
    const observations = page.map((line) => {
      const row = parseTelegram(line)
      const observed = Date.parse(row.observed_at)
      // Include the one-millisecond overlap used for an exclusive lower bound.
      if (observed < start - 1 || observed > end) throw new Error('telegram_metadata_invalid')
      return row
    })
    if (page.length < logLimit) return observations
    const middle = Math.floor((start + end) / 2)
    if (middle <= start) throw new Error('telegram_interval_saturated')
    return [...readLogs(start, middle, deployment), ...readLogs(middle, end, deployment)]
  }

  const logs = []
  for (const { id, start } of workers) {
    logs.push(...readLogs(start, until, id))
    if (logs.length > websiteLimit) throw new Error('telegram_record_limit')
  }
  const ratings = new Map()
  for (const event of logs) {
    if (
      event.rating &&
      (!ratings.has(event.response_key) ||
        Date.parse(event.observed_at) >= Date.parse(ratings.get(event.response_key).observed_at))
    )
      ratings.set(event.response_key, event)
  }
  const turns = logs
    .filter((row) => !row.rating)
    .map(({ response_key, ...row }) => {
      const vote = ratings.get(response_key)
      return vote ? { ...row, rating: vote.rating, updated_at: vote.observed_at } : row
    })
  return [...web, ...turns]
}
