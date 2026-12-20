import { deepStrictEqual, equal, ok } from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFile, writeFile } from 'node:fs/promises'
import { setTimeout as delay } from 'node:timers/promises'
import { z } from 'zod'

const [label, webCpus, controlPort, candidatePort] = z
  .tuple([
    z.string().regex(/^[a-z0-9-]+$/),
    z.coerce.number().int().positive(),
    z.coerce.number().int().positive(),
    z.coerce.number().int().positive(),
  ])
  .parse(process.argv.slice(2))

const directory = '.artifacts/performance/'
const password = (await readFile(directory + 'fixture-password.local', 'utf8')).trim()
const session = z.object({ user: z.object({ id: z.string().min(1) }) })
const catalog = z.object({
  focus: z.object({ kind: z.literal('catalog') }),
  courses: z.array(z.object({ id: z.uuid(), name: z.string() })),
  students: z.array(z.object({ studentId: z.uuid() })).length(480),
})
const idleMs = 20_000
const rounds = 3

function memory(container) {
  // PID 1 RSS excludes the sampler and Node client. Container CPU includes cat.
  const text = execFileSync(
    'docker',
    ['exec', container, 'cat', '/proc/1/smaps_rollup', '/proc/1/status', '/sys/fs/cgroup/cpu.stat'],
    { encoding: 'utf8' },
  )
  const field = (name) =>
    z.coerce
      .number()
      .int()
      .nonnegative()
      .parse(new RegExp('^' + name + ':?\\s+(\\d+)', 'm').exec(text)?.[1])
  return {
    rssKiB: field('Rss'),
    anonymousKiB: field('Anonymous'),
    vmHwmKiB: field('VmHWM'),
    threads: field('Threads'),
    cpuMicros: field('usage_usec'),
  }
}

async function measure(container, port) {
  const origin = 'http://127.0.0.1:' + port
  const responses = {}
  const initial = memory(container)
  async function signIn(phone) {
    const response = await fetch(origin + '/api/auth/sign-in/phone', {
      method: 'POST',
      headers: { origin, 'Content-Type': 'application/json' },
      body: JSON.stringify({ phone, password }),
      signal: AbortSignal.timeout(30_000),
    })
    equal(response.status, 200, 'Fixture sign-in')
    const { user } = session.parse(await response.json())
    const cookie = response.headers
      .getSetCookie()
      .map((line) => line.split(';', 1)[0])
      .join('; ')
    ok(cookie, 'Missing fixture cookie')
    return { cookie, 'X-User-Id': user.id }
  }
  const admin = await signIn('+12025551000')
  const teacher = await signIn('+12025551001')
  const student = await signIn('+12025552001')
  const signedIn = memory(container)

  const notebook = '/api/notebook'
  const focus = notebook + '?focusView='
  async function read(key, path, headers = admin) {
    const response = await fetch(origin + path, {
      headers: { ...headers, 'Accept-Encoding': 'gzip' },
      signal: AbortSignal.timeout(60_000),
    })
    equal(response.status, 200, key)
    const base = response.headers.get('x-notebook-base')
    if (path.startsWith(notebook)) {
      ok(base?.startsWith(path.startsWith(focus) ? 'v1:focus:' : 'v1:full:'), key + ' base mode')
      equal(
        response.headers.get('x-notebook-delta'),
        headers['x-notebook-base'] ? '1' : null,
        key + ' delta mode',
      )
    }
    const bytes = await response.bytes()
    ok(bytes.length, key)
    responses[key] = {
      bytes: bytes.length,
      sha256: createHash('sha256').update(bytes).digest('hex'),
    }
    return { bytes, base }
  }

  const { bytes } = await read('catalog', focus + 'catalog')
  const data = catalog.parse(JSON.parse(new TextDecoder().decode(bytes)))
  const course = data.courses.find((item) => item.name === 'Fixture course 1')
  ok(course, 'Missing fixture course')
  const courseQuery = '&focusCourse=' + course.id
  const summary = focus + 'summary' + courseQuery
  const attendance = focus + 'session&focusDate=2026-11-21' + courseQuery
  const register = focus + 'register'
  await read('admin', '/api/admin')
  await read('session', attendance)
  const { base } = await read('summary', summary)
  await read('summaryDelta', summary, { ...admin, 'x-notebook-base': base })
  await read('profile', focus + 'student&focusStudent=' + data.students[0].studentId)
  await read('history', focus + 'history' + courseQuery)
  await read('full', notebook)
  await read('register', register)
  const sequential = memory(container)
  const concurrent = []
  for (let round = 1; round <= rounds; round++) {
    await Promise.all([
      read('session' + round, attendance),
      read('summary' + round, summary),
      read('register' + round, register),
      read('teacher' + round, notebook, teacher),
      read('student' + round, '/api/student/attendance', student),
    ])
    concurrent.push(memory(container))
  }
  await delay(idleMs)
  const idle = memory(container)
  return { initial, signedIn, sequential, concurrent, idle, responses }
}

const control = await measure('ashbal-pair-control', controlPort)
const candidate = await measure('ashbal-pair-candidate', candidatePort)
const report = { protocol: 'notebook-memory-v1', webCpus, rounds, idleMs, control, candidate }
await writeFile(directory + label + '-memory.json', JSON.stringify(report, null, 2) + '\n')
deepStrictEqual(candidate.responses, control.responses, 'Notebook responses changed')
console.table({ control: control.idle, candidate: candidate.idle })
