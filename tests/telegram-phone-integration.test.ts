import { afterAll, expect, test } from 'vitest-runner'
import { createHash, randomBytes } from 'node:crypto'
import { Pool } from 'pg'
import { z } from 'zod'
import { neonStudentAttendanceSchema } from '../shared/neon'
import { revokeTelegramGrants, telegramGrantPrefix } from '../shared/telegram-grants'
import { createIdentity } from './integration-identity'
import { startIntegrationServer } from './integration-server'

const databaseUrl = process.env.TEST_RAILWAY_DATABASE_URL
const integration = databaseUrl ? test : test.skip
const secret = randomBytes(32).toString('hex')
let pool: Pool | undefined
let server: Awaited<ReturnType<typeof startIntegrationServer>> | undefined
const ids: string[] = []
const studentId = crypto.randomUUID()
const teacherId = crypto.randomUUID()
const courseId = crypto.randomUUID()
const enrollmentId = crypto.randomUUID()
const eventId = crypto.randomUUID()
const teacherEventId = crypto.randomUUID()
const otherStudentId = crypto.randomUUID()
const otherEnrollmentId = crypto.randomUUID()
const legacyToken = randomBytes(32).toString('base64url')
const grantIdentifier = (token: string, subject: string) =>
  `${telegramGrantPrefix}${createHash('sha256').update(token).digest('hex')}:${subject}`
const legacyIdentifier = grantIdentifier(legacyToken, `roster:${otherStudentId}`)

afterAll(async () => {
  await server?.close()
  if (!pool) return
  const db = await pool.connect()
  try {
    for (const id of ids) {
      await revokeTelegramGrants(db, id)
      await db.query('DELETE FROM app_accounts WHERE auth_user_id = $1', [id])
    }
  } finally {
    db.release()
  }
  await pool.query('DELETE FROM events WHERE id = ANY($1::uuid[])', [[eventId, teacherEventId]])
  await pool.query('DELETE FROM course_enrollments WHERE id = ANY($1::uuid[])', [
    [enrollmentId, otherEnrollmentId],
  ])
  await pool.query('DELETE FROM courses WHERE id = $1', [courseId])
  await pool.query('DELETE FROM neon_auth.verification WHERE identifier = $1', [legacyIdentifier])
  await pool.query('DELETE FROM students WHERE id = ANY($1::uuid[])', [[studentId, otherStudentId]])
  await pool.query('DELETE FROM groups WHERE teacher_id = $1', [teacherId])
  await pool.query('DELETE FROM teachers WHERE id = $1', [teacherId])
  for (const id of ids) await pool.query('DELETE FROM neon_auth."user" WHERE id = $1', [id])
  await pool.end()
})

const title = 'Telegram phone grants follow student and teacher access'
integration(title, { timeout: 30000 }, async () => {
  if (!databaseUrl) throw new Error('Disposable database required')
  pool = new Pool({ connectionString: databaseUrl })
  const started = await startIntegrationServer(databaseUrl, undefined, secret)
  server = started
  const password = randomBytes(32).toString('hex')
  const staffPassword = randomBytes(32).toString('hex')
  const user = await createIdentity(pool, 'Telegram phone learner', password)
  const staff = await createIdentity(pool, 'Synthetic staff', staffPassword)
  ids.push(user, staff)
  await pool.query(
    "INSERT INTO students (id, name, whatsapp) VALUES ($1, 'Telegram phone learner', '+12025550791')",
    [studentId],
  )
  await pool.query(
    "INSERT INTO app_accounts (auth_user_id, role, student_id, verified_phone, invitation_requires_setup, invitation_request_id) VALUES ($1, 'student', $2, $3, true, gen_random_uuid())",
    [user, studentId, '+963995120034'],
  )
  await pool.query(
    "INSERT INTO teachers (id, auth_user_id, name, access_mode, phone) VALUES ($1, $2, 'Synthetic staff', 'read_write', '0995120035')",
    [teacherId, staff],
  )
  await pool.query(
    "INSERT INTO app_accounts (auth_user_id, role, teacher_id, invitation_requires_setup, invitation_request_id) VALUES ($1, 'teacher', $2, true, gen_random_uuid())",
    [staff, teacherId],
  )
  await pool.query("INSERT INTO courses (id, name) VALUES ($1, 'Synthetic course')", [courseId])
  await pool.query(
    'INSERT INTO course_enrollments (id, course_id, student_id) VALUES ($1, $2, $3)',
    [enrollmentId, courseId, studentId],
  )
  await pool.query(
    "INSERT INTO events (id, teacher_id, student_id, enrollment_id, actor, client_time, payload) VALUES ($1, $2, $3, $4, 'Synthetic staff', now(), $5)",
    [
      eventId,
      teacherId,
      studentId,
      enrollmentId,
      { kind: 'attendance', studentId, enrollmentId, date: '2026-11-20', status: 'present' },
    ],
  )
  const post = (body: unknown, authorization = `Bearer ${secret}`) =>
    fetch(`${started.origin}/api/telegram/student`, {
      method: 'POST',
      headers: { authorization, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    })
  expect((await post({ action: 'login', phone: '0995120034' }, 'Bearer invalid')).status).toBe(401)
  expect((await post({ action: 'login', phone: '+12025550791' })).status).toBe(403)
  expect((await post({ action: 'login-phone', phone: '+12025550791' })).status).toBe(403)
  await pool.query(
    "INSERT INTO students (id, name, whatsapp) VALUES ($1, 'Roster only', '0995120037')",
    [otherStudentId],
  )
  expect((await post({ action: 'login-phone', phone: '+963 995 120 037' })).status).toBe(403)
  const legacyBinding = createHash('sha256')
    .update(JSON.stringify(['roster', otherStudentId, '+963995120037']))
    .digest('hex')
  await pool.query(
    `INSERT INTO neon_auth.verification (id, identifier, value, "expiresAt") VALUES (gen_random_uuid(), $1, $2, now() + interval '1 day')`,
    [legacyIdentifier, legacyBinding],
  )
  expect((await post({ action: 'attendance', token: legacyToken })).status).toBe(403)
  const loginStudent = async (phone: string) => {
    const response = await post({ action: 'login-phone', phone })
    expect(response.status).toBe(200)
    return z.object({ token: z.string(), role: z.literal('student') }).parse(await response.json())
      .token
  }
  const { rows } = await pool.query(
    'SELECT public.ashbal_provision_roster_student($1) AS subject',
    [otherStudentId],
  )
  const otherUser = z.uuid().parse(rows[0]?.subject)
  ids.push(otherUser)
  const otherToken = await loginStudent('+963 995 120 037')
  const otherAttendance = await post({ action: 'attendance', token: otherToken })
  expect(otherAttendance.status).toBe(200)
  expect(neonStudentAttendanceSchema.parse(await otherAttendance.json()).student.studentId).toBe(
    otherStudentId,
  )
  expect((await post({ action: 'attendance', token: legacyToken })).status).toBe(403)
  await pool.query('UPDATE neon_auth.verification SET "expiresAt" = now() WHERE identifier = $1', [
    grantIdentifier(otherToken, otherUser),
  ])
  expect((await post({ action: 'attendance', token: otherToken })).status).toBe(403)
  for (const phone of ['0995120035', '+963 995 120 035']) {
    expect((await post({ action: 'login', phone })).status).toBe(403)
  }
  const signin = await fetch(`${started.origin}/api/auth/sign-in/phone`, {
    method: 'POST',
    headers: { origin: started.origin, 'content-type': 'application/json' },
    body: JSON.stringify({ phone: '0995 120 034', password }),
  })
  expect(signin.status).toBe(200)
  const cookie = signin.headers
    .getSetCookie()
    .find((value) => value.startsWith('better-auth.session_token='))
    ?.split(';')[0]
  expect(cookie).toBeDefined()
  const browserAttendance = await fetch(`${started.origin}/api/student/attendance`, {
    headers: { cookie: cookie ?? '', 'x-user-id': user },
  })
  expect(browserAttendance.status).toBe(403)
  const response = await post({ action: 'login', phone: '+963 995 120 034' })
  expect(response.status).toBe(200)
  const { token } = z.object({ token: z.string() }).parse(await response.json())
  const attendance = await post({ action: 'attendance', token })
  expect(attendance.status).toBe(200)
  expect(neonStudentAttendanceSchema.parse(await attendance.json())).toEqual({
    student: { studentId, name: 'Telegram phone learner', group: '' },
    attendance: [
      { date: '2026-11-20', status: 'present', enrollmentId, course: 'Synthetic course' },
    ],
  })
  await pool.query('UPDATE students SET teacher_id = $2 WHERE id = $1', [studentId, teacherId])
  await pool.query(
    'INSERT INTO course_enrollments (id, course_id, student_id) VALUES ($1, $2, $3)',
    [otherEnrollmentId, courseId, otherStudentId],
  )
  const loginTeacher = async (phone: string) => {
    const response = await post({ action: 'login-phone', phone })
    expect(response.status).toBe(200)
    return z.object({ token: z.string(), role: z.literal('teacher') }).parse(await response.json())
      .token
  }
  const teacherGrant = await loginTeacher('0995120035')
  const rpc = (grant: string, method: string, params: unknown = {}, workerSecret = secret) =>
    fetch(`${started.origin}/api/telegram/teacher-mcp`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${workerSecret}`,
        'x-telegram-grant': grant,
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
    })
  const expectTeacherDenied = async (grant: string) =>
    expect([401, 403]).toContain((await rpc(grant, 'tools/list')).status)

  expect((await rpc(teacherGrant, 'tools/list', {}, 'invalid')).status).toBe(401)
  await expectTeacherDenied(legacyToken)
  expect((await rpc(token, 'tools/list')).status).toBe(403)
  expect(
    (
      await fetch(`${started.origin}/mcp`, {
        method: 'POST',
        headers: { authorization: `Bearer ${teacherGrant}` },
      })
    ).status,
  ).toBe(401)
  const list = await rpc(teacherGrant, 'tools/list')
  expect(list.status).toBe(200)
  const tools = z
    .object({ result: z.object({ tools: z.array(z.object({ name: z.string() })) }) })
    .parse(await list.json())
    .result.tools.map((tool) => tool.name)
  expect(tools).toContain('get_notebook')
  expect(tools).toContain('sync_attendance')
  expect(tools).not.toContain('grant_account')
  expect(tools).not.toContain('update_invitation_profile')
  const teacherAccount = await rpc(teacherGrant, 'tools/call', {
    name: 'get_account',
    arguments: {},
  })
  expect(JSON.stringify(await teacherAccount.json())).not.toContain('invitationProfile')
  const notebook = await rpc(teacherGrant, 'tools/call', { name: 'get_notebook', arguments: {} })
  expect(notebook.status).toBe(200)
  const notebookBody = JSON.stringify(await notebook.json())
  expect(notebookBody).toContain(studentId)
  expect(notebookBody).not.toContain(otherStudentId)
  const event = {
    id: teacherEventId,
    clientTime: new Date().toISOString(),
    payload: {
      kind: 'attendance',
      studentId,
      enrollmentId,
      date: '2026-11-21',
      status: 'present',
    },
  }
  const written = await rpc(teacherGrant, 'tools/call', {
    name: 'append_events',
    arguments: { events: [event] },
  })
  expect(JSON.stringify(await written.json())).not.toContain('isError')
  expect(
    (
      await pool.query('SELECT 1 FROM events WHERE id = $1 AND student_id = $2', [
        teacherEventId,
        studentId,
      ])
    ).rowCount,
  ).toBe(1)
  const deniedEvent = {
    ...event,
    id: crypto.randomUUID(),
    payload: { ...event.payload, studentId: otherStudentId, enrollmentId: otherEnrollmentId },
  }
  const deniedWrite = await rpc(teacherGrant, 'tools/call', {
    name: 'append_events',
    arguments: { events: [deniedEvent] },
  })
  expect(JSON.stringify(await deniedWrite.json())).toContain('isError')
  expect((await pool.query('SELECT 1 FROM events WHERE id = $1', [deniedEvent.id])).rowCount).toBe(
    0,
  )
  const profile = await rpc(teacherGrant, 'tools/call', { name: 'get_profile', arguments: {} })
  expect(profile.status).toBe(200)
  expect(JSON.stringify(await profile.json())).toContain('Synthetic staff')
  const renamed = await rpc(teacherGrant, 'tools/call', {
    name: 'update_profile',
    arguments: { input: { name: 'Updated synthetic staff' } },
  })
  expect(JSON.stringify(await renamed.json())).toContain('Updated synthetic staff')
  const staffSignin = await fetch(`${started.origin}/api/auth/sign-in/phone`, {
    method: 'POST',
    headers: { origin: started.origin, 'content-type': 'application/json' },
    body: JSON.stringify({ phone: '0995120035', password: staffPassword }),
  })
  expect(staffSignin.status).toBe(200)
  const staffCookie = staffSignin.headers
    .getSetCookie()
    .find((value) => value.startsWith('better-auth.session_token='))
    ?.split(';')[0]
  expect(staffCookie).toBeDefined()
  const browserNotebook = await fetch(`${started.origin}/api/notebook`, {
    headers: { cookie: staffCookie ?? '', 'x-user-id': staff },
  })
  expect(browserNotebook.status).toBe(403)
  await pool.query('UPDATE teachers SET active = false WHERE id = $1', [teacherId])
  await expectTeacherDenied(teacherGrant)
  await pool.query('UPDATE teachers SET active = true WHERE id = $1', [teacherId])
  const roleGrant = await loginTeacher('0995120035')
  await pool.query("UPDATE app_accounts SET role = 'administrator' WHERE auth_user_id = $1", [
    staff,
  ])
  expect((await post({ action: 'login-phone', phone: '0995120035' })).status).toBe(403)
  await expectTeacherDenied(roleGrant)
  await pool.query("UPDATE app_accounts SET role = 'teacher' WHERE auth_user_id = $1", [staff])
  const withdrawalGrant = await loginTeacher('0995120035')
  await pool.query('UPDATE app_accounts SET active = false WHERE auth_user_id = $1', [staff])
  await expectTeacherDenied(withdrawalGrant)
  await pool.query('UPDATE app_accounts SET active = true WHERE auth_user_id = $1', [staff])
  const phoneGrant = await loginTeacher('0995120035')
  await pool.query('UPDATE app_accounts SET verified_phone = $2 WHERE auth_user_id = $1', [
    staff,
    '+963995120036',
  ])
  await expectTeacherDenied(phoneGrant)
  const logoutGrant = await loginTeacher('0995120036')
  expect((await post({ action: 'unlink', token: logoutGrant })).status).toBe(200)
  await expectTeacherDenied(logoutGrant)
  await pool.query('UPDATE app_accounts SET active = false WHERE auth_user_id = $1', [user])
  expect((await post({ action: 'login-phone', phone: '0995120034' })).status).toBe(403)
  expect((await post({ action: 'attendance', token })).status).toBe(403)
  await pool.query(
    "UPDATE app_accounts SET active = true, student_id = $2, verified_phone = '+12025550793' WHERE auth_user_id = $1",
    [user, studentId],
  )
  expect((await post({ action: 'attendance', token })).status).toBe(403)
  expect((await post({ action: 'unlink', token })).status).toBe(200)
  expect((await post({ action: 'attendance', token })).status).toBe(403)

  const explicitToken = await loginStudent('+12025550793')
  await pool.query("UPDATE students SET whatsapp = '+12025550792' WHERE id = $1", [studentId])
  expect((await post({ action: 'login-phone', phone: '+12025550793' })).status).toBe(403)
  expect((await post({ action: 'attendance', token: explicitToken })).status).toBe(403)
  const changedToken = await loginStudent('+1 202 555 0792')
  await pool.query("UPDATE students SET whatsapp = '1 202 555 0792' WHERE id = $1", [studentId])
  expect((await post({ action: 'attendance', token: changedToken })).status).toBe(200)
  await pool.query('UPDATE students SET active = false WHERE id = $1', [studentId])
  expect((await post({ action: 'login-phone', phone: '+12025550792' })).status).toBe(403)
  expect((await post({ action: 'attendance', token: changedToken })).status).toBe(403)
  await pool.query('UPDATE students SET active = true WHERE id = $1', [studentId])
  await pool.query("UPDATE students SET whatsapp = '0012025550792' WHERE id = $1", [otherStudentId])
  expect((await post({ action: 'login-phone', phone: '+12025550792' })).status).toBe(403)
  expect((await post({ action: 'attendance', token: changedToken })).status).toBe(403)
  await pool.query('UPDATE students SET whatsapp = NULL WHERE id = $1', [otherStudentId])
  const restoredToken = await loginStudent('+12025550792')
  expect((await post({ action: 'attendance', token: restoredToken })).status).toBe(200)
  expect((await post({ action: 'attendance', token: changedToken })).status).toBe(403)
  const logoutToken = await loginStudent('+12025550792')
  expect((await post({ action: 'unlink', token: logoutToken })).status).toBe(200)
  expect((await post({ action: 'attendance', token: logoutToken })).status).toBe(403)
  await pool.query('UPDATE students SET whatsapp = NULL WHERE id = $1', [studentId])
  expect((await post({ action: 'login-phone', phone: '+12025550792' })).status).toBe(403)
  expect((await post({ action: 'attendance', token: restoredToken })).status).toBe(403)
})
