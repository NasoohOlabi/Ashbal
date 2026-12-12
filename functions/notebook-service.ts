import { createHash } from 'node:crypto'
import { profileUpdateSchema, validProfileUpdate } from '../server/profile'
import { saveGradeEdit } from '../server/gradeSync'
import { issueInvitation, revokeInvitation, signInEligibility } from '../server/invitation-links'
import {
  revokeTelegramGrants,
  rosterGrantBinding,
  rosterPhoneSchema,
  rosterStudentForPhone,
  telegramGrantBinding,
  telegramTeacherGrantBinding,
} from '../shared/telegram-grants'
import { z } from 'zod'
import { hashPassword, verifyPassword } from 'better-auth/crypto'
import {
  invitationRequestSchema,
  invitationResponseSchema,
  invitationProfileInputSchema,
  invitationPasswordlessProfileInputSchema,
  invitationProfileSchema,
  invitationSetupInputSchema,
  verifiedPhoneInputSchema,
} from '../shared/invitations'
import type { Pool, PoolClient } from 'pg'
import {
  courseBoardSchema,
  courseInputSchema,
  courseStatusSchema,
  courseSettingsSchema,
  enrollmentSchema,
  enrollmentAssignmentSchema,
  enrollmentMembershipSchema,
  enrollmentHandbookSchema,
  enrollmentMaterialsSchema,
  enrollmentGradesSchema,
  gradeDecisionInputSchema,
  studentContactPhoneFields,
  studentContactPhoneSchema,
  studentProfileVersionSchema,
  teacherStudentUpdateSchema,
  gradeDecisionSchema,
  neonAdminBoardSchema,
  neonAdminDisableSchema,
  neonAdminGrantSchema,
  neonAdminPasswordResetSchema,
  neonAdminGeneratedPasswordResetSchema,
  neonAdminStudentSchema,
  neonAdminStudentEnrollSchema,
  neonBatchSchema,
  neonSnapshotSchema,
  neonStudentAttendanceSchema,
  neonTeacherSchema,
} from '../shared/neon'
import { attendanceScopeKey, eventSchema, projectEvents } from '../shared/ledger'
import { offlineAttendanceSyncSchema } from '../shared/offlineAttendance'
import {
  editableProfileSchema,
  offlineStudentSyncSchema,
  profileConflicts,
  profileFields,
} from '../shared/offlineStudent'
import { validateAssignedPayloads } from '../shared/roster'
import { gradeOperationSchema, gradePath, gradeRecoverySchema } from '../shared/gradeSync'

const teacherRow = z.object({
  id: z.uuid(),
  name: z.string(),
  active: z.boolean(),
  access_mode: z.enum(['read_write', 'read_only', 'write_only']),
  expires_at: z.date().nullable(),
})
const studentRow = z.object({
  id: z.uuid(),
  name: z.string(),
  group_name: z.string(),
  assigned_group_name: z.string().optional(),
  active: z.boolean(),
})
const eventRow = z.object({
  id: z.uuid(),
  actor: z.string(),
  client_time: z.date(),
  received_at: z.date(),
  payload: z.unknown(),
})
const studentContactPhoneColumns = {
  personalPhone: 'personal_phone',
  fatherPhone: 'father_phone',
  motherPhone: 'mother_phone',
  otherPhone: 'other_phone',
  otherPhoneLabel: 'other_phone_label',
}
const phoneColumns = studentContactPhoneFields.map((field) => studentContactPhoneColumns[field])
const selectStudentContactPhones = (prefix = '') =>
  studentContactPhoneFields
    .map((field) => `${prefix}${studentContactPhoneColumns[field]} AS "${field}"`)
    .join(', ')

function populatedContactPhones(student: z.infer<typeof studentContactPhoneSchema>) {
  return Object.fromEntries(
    studentContactPhoneFields.flatMap((field) =>
      student[field] == null ? [] : [[field, student[field]]],
    ),
  )
}
// Memorization has its own projection. Contact retry receipts are also internal.
const visibleLedgerEvent = `(e.payload->>'kind' = 'contact_receipt'
  AND e.payload = jsonb_build_object('kind', 'contact_receipt', 'fingerprint', e.payload->>'fingerprint')
  AND e.payload->>'fingerprint' ~ '^[a-f0-9]{64}$') IS NOT TRUE
  AND (e.payload->>'kind' IN ('memorization', 'memorization_receipt', 'memorization_correction', 'manual_points', 'cst')) IS NOT TRUE`

class HttpError extends Error {
  constructor(public status: number) {
    super()
  }
}

async function courseBoard(
  db: PoolClient,
  teacher: z.infer<typeof neonTeacherSchema>,
  includeInactiveStudents = false,
) {
  const scope =
    teacher.role === 'administrator'
      ? includeInactiveStudents
        ? 'true'
        : 's.active'
      : 's.teacher_id = $1 AND s.active'
  const values = teacher.role === 'administrator' ? [] : [teacher.id]
  const enrollments = (
    await db.query(
      `SELECT ce.id, ${teacher.role === 'administrator' ? 'COALESCE(ce.edit_xid,0)::text AS revision,' : ''} ce.course_id AS "courseId", ce.student_id AS "studentId", ce.level,
    ${teacher.role === 'administrator' ? 'ce.practical::float8' : 'NULL::float8'} AS practical,
    ${teacher.role === 'administrator' ? 'ce.theory::float8' : 'NULL::float8'} AS theory,
    ${teacher.role === 'administrator' ? 'ce.notes' : "''::text"} AS notes, ce.active, ce.handbook_received AS "handbookReceived",
    ce.folder_received_on::text AS "folderReceivedOn", ce.quran_juz_received_on::text AS "quranJuzReceivedOn",
    ce.teacher_id AS "teacherId", (SELECT name FROM teachers WHERE id = ce.teacher_id) AS "teacherName",
    ${teacher.role === 'administrator' ? 'ce.grade_decisions' : "'[]'::jsonb"} AS "gradeDecisions"
    FROM course_enrollments ce JOIN students s ON s.id = ce.student_id WHERE ${scope} ORDER BY ce.id FOR SHARE OF ce`,
      values,
    )
  ).rows
  const courses =
    teacher.role === 'administrator'
      ? (
          await db.query(
            'SELECT id, COALESCE(edit_xid,0)::text AS revision, name, open, attendance_minimum AS "attendanceMinimum", practical_minimum AS "practicalMinimum", theory_minimum AS "theoryMinimum" FROM courses ORDER BY id FOR SHARE',
          )
        ).rows
      : (
          await db.query(
            'SELECT c.id, c.name, c.open FROM courses c WHERE EXISTS (SELECT 1 FROM course_enrollments ce JOIN students s ON s.id = ce.student_id WHERE ce.course_id = c.id AND s.teacher_id = $1 AND s.active) ORDER BY c.id FOR SHARE OF c',
            [teacher.id],
          )
        ).rows
  const board = courseBoardSchema.parse({ courses, enrollments })
  board.courses.sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id))
  return board
}

async function snapshot(
  db: PoolClient,
  teacher: z.infer<typeof neonTeacherSchema>,
  includeInactiveStudents = false,
) {
  const scope =
    teacher.role === 'administrator'
      ? includeInactiveStudents
        ? 'true'
        : 's.active'
      : 's.teacher_id = $1 AND s.active'
  const values = teacher.role === 'administrator' ? [] : [teacher.id]
  const students = z
    .array(
      studentRow.extend({
        first_name: z.string().nullable().optional(),
        last_name: z.string().nullable().optional(),
        whatsapp: z.string().nullable().optional(),
        location: z.string().nullable().optional(),
        birth_year: z.number().int().nullable().optional(),
        ...studentContactPhoneSchema.shape,
      }),
    )
    .parse(
      (
        await db.query(
          `SELECT s.id, s.name, s.group_name, s.active, s.first_name, s.last_name, s.whatsapp, s.location, s.birth_year, ${selectStudentContactPhones('s.')}, COALESCE((SELECT g.name FROM groups g WHERE g.id=s.group_id),'') AS assigned_group_name FROM students s WHERE ${scope} ORDER BY s.name, s.id FOR SHARE`,
          values,
        )
      ).rows,
    )
    .map((s) => ({
      kind: 'student' as const,
      studentId: s.id,
      name: s.name,
      group: s.group_name,
      groupName: s.assigned_group_name,
      active: s.active,
      firstName: s.first_name ?? s.name,
      lastName: s.last_name ?? '',
      whatsapp: s.whatsapp ?? null,
      location: s.location ?? null,
      birthYear: s.birth_year ?? null,
      ...populatedContactPhones(s),
    }))
  const events = z
    .array(eventRow)
    .parse(
      (
        await db.query(
          `SELECT e.id, e.actor, e.client_time, e.received_at, wartaq_event_payload(e.payload, e.payload_packed, e.student_id, e.enrollment_id) AS payload FROM events e JOIN students s ON s.id = e.student_id WHERE ${scope} AND ${visibleLedgerEvent} ORDER BY e.sequence`,
          values,
        )
      ).rows,
    )
    .map((e) =>
      eventSchema.parse({
        id: e.id,
        actor: e.actor,
        clientTime: e.client_time.toISOString(),
        receivedAt: e.received_at.toISOString(),
        payload: e.payload,
      }),
    )
  return neonSnapshotSchema.parse({
    teacher,
    students,
    events,
    ...(await courseBoard(db, teacher, includeInactiveStudents)),
  })
}

async function readBody(request: Request) {
  if (!request.body) throw new HttpError(400)
  const reader = request.body.getReader()
  const chunks: Uint8Array[] = []
  let size = 0
  while (true) {
    const { done, value } = await reader.read()
    if (done) break
    size += value.length
    if (size > 2 * 1024 * 1024) {
      await reader.cancel()
      throw new HttpError(413)
    }
    chunks.push(value)
  }
  const bytes = new Uint8Array(size)
  let offset = 0
  for (const chunk of chunks) {
    bytes.set(chunk, offset)
    offset += chunk.length
  }
  try {
    return JSON.parse(new TextDecoder().decode(bytes)) as unknown
  } catch {
    throw new HttpError(400)
  }
}

const accountRow = z.object({
  role: z.enum(['teacher', 'administrator', 'student']),
  teacher_id: z.uuid().nullable(),
  student_id: z.uuid().nullable(),
  active: z.boolean(),
  expires_at: z.date().nullable(),
})
const live = (active: boolean, expires: Date | null) =>
  active && (!expires || expires.getTime() > Date.now())

async function adminBoard(db: PoolClient) {
  // ponytail: bounded to 1000 accounts; add pagination when that ceiling matters.
  const accounts = (
    await db.query(`SELECT u.id AS "authUserId", u.name AS "profileName", COALESCE(t.name, s.name, u.name, '') AS name,
    a.verified_phone AS "verifiedPhone", (a.invitation_request_id IS NOT NULL OR a.invitation_username IS NOT NULL) AS invited,
    a.role, COALESCE(a.active, false) AS active, a.expires_at AS "expiresAt", a.teacher_id AS "teacherId", a.student_id AS "studentId"
    FROM neon_auth."user" u LEFT JOIN app_accounts a ON a.auth_user_id = u.id::text
    LEFT JOIN teachers t ON t.id = a.teacher_id LEFT JOIN students s ON s.id = a.student_id
    ORDER BY u.id LIMIT 1000`)
  ).rows.map((row) => ({
    ...row,
    expiresAt: row.expiresAt instanceof Date ? row.expiresAt.toISOString() : null,
  }))
  const teachers = (
    await db.query(`SELECT t.id AS "teacherId", t.name,
      COALESCE((t.active AND a.role = 'teacher' AND a.active AND (t.expires_at IS NULL OR t.expires_at > now())
        AND (a.expires_at IS NULL OR a.expires_at > now())), false) AS active
      FROM teachers t LEFT JOIN app_accounts a ON a.teacher_id = t.id
      WHERE a.role = 'teacher' OR EXISTS (SELECT 1 FROM students s WHERE s.teacher_id = t.id) ORDER BY t.name, t.id`)
  ).rows
  const students = (
    await db.query(
      `SELECT id AS "studentId", COALESCE(edit_xid,0)::text AS revision, name, COALESCE(first_name, name) AS "firstName", COALESCE(last_name, '') AS "lastName", group_name AS "group", COALESCE((SELECT g.name FROM groups g WHERE g.id=students.group_id), '') AS "groupName", active, teacher_id AS "teacherId", whatsapp, location, birth_year AS "birthYear", ${selectStudentContactPhones()} FROM students ORDER BY name, id`,
    )
  ).rows
  const board = neonAdminBoardSchema.parse({ accounts, teachers, students })
  for (const student of board.students)
    for (const field of studentContactPhoneFields)
      if (student[field] === null) delete student[field]
  return board
}

function generateTemporaryPassword() {
  return Buffer.from(crypto.getRandomValues(new Uint8Array(12))).toString('base64url')
}

async function checkRevisions(db: PoolClient, path: string, body: unknown, base: string) {
  const table =
    path === '/api/admin/students'
      ? 'students'
      : path.startsWith('/api/admin/courses')
        ? 'courses'
        : path.startsWith('/api/admin/enrollments')
          ? 'course_enrollments'
          : null
  if (!table) throw new HttpError(400)
  const input = z
    .object({
      id: z.uuid().optional(),
      studentId: z.uuid().optional(),
      ids: z.array(z.uuid()).optional(),
    })
    .parse(body)
  const ids = input.ids ?? [z.uuid().parse(table === 'students' ? input.studentId : input.id)]
  const revisions = z.array(z.string().regex(/^\d+$/)).length(ids.length).parse(base.split(','))
  const result = await db.query(
    `SELECT 1 FROM unnest($1::uuid[], $2::text[]) AS expected(id,revision)
    LEFT JOIN ${table} AS saved ON saved.id=expected.id
    WHERE saved.id IS NULL OR COALESCE(saved.edit_xid,0)::text<>expected.revision LIMIT 1`,
    [ids, revisions],
  )
  if (result.rowCount) throw new HttpError(409)
}

async function manage(db: PoolClient, path: string, body: unknown, subject: string) {
  if (path === '/api/admin/accounts/invite') {
    const { requestId, people } = invitationRequestSchema.parse(body)
    await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [requestId])
    if (
      (
        await db.query('SELECT 1 FROM app_accounts WHERE invitation_request_id = $1 LIMIT 1', [
          requestId,
        ])
      ).rowCount
    )
      throw new HttpError(409)
    const invitations = []
    for (const person of people) {
      const userId = crypto.randomUUID()
      const name = `${person.firstName} ${person.lastName}`
      await db.query(
        'INSERT INTO neon_auth."user" (id, name, email, "emailVerified") VALUES ($1, $2, $3, true)',
        [userId, name, `${userId}@invitation.invalid`],
      )
      await db.query(
        `INSERT INTO neon_auth.account ("accountId", "providerId", "userId") VALUES ($1::text, 'credential', $1::text::uuid)`,
        [userId],
      )
      const recordId = crypto.randomUUID()
      if (person.role === 'student') {
        await db.query(
          'INSERT INTO students (id, name, first_name, last_name, teacher_id) VALUES ($1, $2, $3, $4, NULL)',
          [recordId, name, person.firstName, person.lastName],
        )
        await db.query(
          'INSERT INTO app_accounts (auth_user_id, role, student_id, invitation_request_id, verified_phone) VALUES ($1, $2, $3, $4, $5)',
          [userId, person.role, recordId, requestId, person.phone],
        )
      } else {
        await db.query(
          "INSERT INTO teachers (id, auth_user_id, name, access_mode) VALUES ($1, $2, $3, 'read_write')",
          [recordId, userId, name],
        )
        await db.query(
          'INSERT INTO app_accounts (auth_user_id, role, teacher_id, invitation_request_id, verified_phone) VALUES ($1, $2, $3, $4, $5)',
          [userId, person.role, recordId, requestId, person.phone],
        )
      }
      invitations.push({
        firstName: person.firstName,
        lastName: person.lastName,
        role: person.role,
        phone: person.phone,
        code: await issueInvitation(db, userId),
      })
    }
    return { invitations }
  } else if (path === '/api/admin/accounts/reissue-invitation') {
    const { authUserId } = z.strictObject({ authUserId: z.uuid() }).parse(body)
    if (authUserId === subject) throw new HttpError(403)
    const result = await db.query(
      `SELECT u.name, a.role, a.verified_phone FROM app_accounts a
       JOIN neon_auth."user" u ON u.id::text = a.auth_user_id
       WHERE a.auth_user_id = $1 AND a.verified_phone IS NOT NULL AND ${signInEligibility}
         AND (a.invitation_request_id IS NOT NULL OR a.invitation_username IS NOT NULL)
       FOR UPDATE OF a`,
      [authUserId],
    )
    if (!result.rowCount) throw new HttpError(400)
    const {
      name,
      role,
      verified_phone: phone,
    } = z
      .object({ name: z.string(), role: accountRow.shape.role, verified_phone: z.string() })
      .parse(result.rows[0])
    const updated = await db.query(
      `UPDATE neon_auth.account SET password = NULL, "updatedAt" = now()
       WHERE "userId"::text = $1 AND "providerId" = 'credential' AND "accountId" = $1`,
      [authUserId],
    )
    if (updated.rowCount !== 1) throw new HttpError(400)
    await db.query(
      'UPDATE app_accounts SET invitation_requires_setup = false WHERE auth_user_id = $1',
      [authUserId],
    )
    await db.query('DELETE FROM neon_auth.session WHERE "userId"::text = $1', [authUserId])
    await revokeTelegramGrants(db, authUserId)
    return {
      invitations: [
        { firstName: name, lastName: '', role, phone, code: await issueInvitation(db, authUserId) },
      ],
    }
  } else if (path === '/api/admin/accounts/verify-phone') {
    const input = verifiedPhoneInputSchema.parse(body)
    if (input.authUserId === subject) throw new HttpError(403)
    const previous = await db.query(
      'SELECT verified_phone FROM app_accounts WHERE auth_user_id = $1 FOR UPDATE',
      [input.authUserId],
    )
    const updated = await db.query(
      `UPDATE app_accounts a SET verified_phone = $2 WHERE auth_user_id = $1 AND active AND (expires_at IS NULL OR expires_at > now()) AND ((role = 'student' AND EXISTS (SELECT 1 FROM students s WHERE s.id = a.student_id AND s.active)) OR (role IN ('teacher', 'administrator') AND EXISTS (SELECT 1 FROM teachers t WHERE t.id = a.teacher_id AND t.active AND (t.expires_at IS NULL OR t.expires_at > now())))) RETURNING auth_user_id`,
      [input.authUserId, input.phone],
    )
    if (!updated.rowCount) throw new HttpError(400)
    if (previous.rows[0]?.verified_phone !== input.phone) {
      await db.query('DELETE FROM neon_auth.session WHERE "userId"::text = $1', [input.authUserId])
      await revokeInvitation(db, input.authUserId)
      await revokeTelegramGrants(db, input.authUserId)
    }
    return adminBoard(db)
  } else if (path === '/api/admin/accounts/grant') {
    const legacyGrant = z
      .object({
        role: z.string(),
        mode: z.enum(['read_write', 'read_only', 'write_only']).optional(),
      })
      .passthrough()
      .parse(body)
    const { mode: _mode, ...grantBody } = legacyGrant
    const grant = neonAdminGrantSchema.parse(grantBody)
    if (grant.authUserId === subject) throw new HttpError(403)
    await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [grant.authUserId])
    const user = await db.query('SELECT id FROM neon_auth."user" WHERE id::text = $1 FOR SHARE', [
      grant.authUserId,
    ])
    if (!user.rows.length) throw new HttpError(400)
    await db.query('SELECT auth_user_id FROM app_accounts WHERE auth_user_id = $1 FOR UPDATE', [
      grant.authUserId,
    ])
    if (grant.role === 'student') {
      const student = await db.query('SELECT id FROM students WHERE id = $1 FOR SHARE', [
        grant.studentId,
      ])
      if (!student.rows.length) throw new HttpError(400)
      await db.query(
        `INSERT INTO app_accounts (auth_user_id, role, student_id, active, expires_at) VALUES ($1, 'student', $2, true, $3)
        ON CONFLICT (auth_user_id) DO UPDATE SET role = EXCLUDED.role, teacher_id = NULL, student_id = EXCLUDED.student_id, active = true, expires_at = EXCLUDED.expires_at`,
        [grant.authUserId, grant.studentId, grant.expiresAt],
      )
    } else {
      const mode = 'read_write'
      const expiry = grant.role === 'teacher' ? grant.expiresAt : null
      const staff = await db.query(
        `INSERT INTO teachers (id, auth_user_id, name, active, access_mode, expires_at) VALUES ($1, $2, $3, true, $4, $5)
        ON CONFLICT (auth_user_id) DO UPDATE SET name = EXCLUDED.name, active = true, access_mode = EXCLUDED.access_mode, expires_at = EXCLUDED.expires_at RETURNING id`,
        [crypto.randomUUID(), grant.authUserId, grant.name, mode, expiry],
      )
      const staffId = z.object({ id: z.uuid() }).parse(staff.rows[0]).id
      await db.query(
        `INSERT INTO app_accounts (auth_user_id, role, teacher_id, active, expires_at) VALUES ($1, $2, $3, true, $4)
        ON CONFLICT (auth_user_id) DO UPDATE SET role = EXCLUDED.role, teacher_id = EXCLUDED.teacher_id, student_id = NULL, active = true, expires_at = EXCLUDED.expires_at`,
        [grant.authUserId, grant.role, staffId, expiry],
      )
    }
    await revokeTelegramGrants(db, grant.authUserId)
  } else if (path === '/api/admin/courses') {
    const course = courseInputSchema.parse(body)
    await db.query(
      'INSERT INTO courses (id, name) VALUES ($1, $2) ON CONFLICT (id) DO UPDATE SET name = EXCLUDED.name',
      [course.id, course.name],
    )
    return { saved: true }
  } else if (path === '/api/admin/courses/settings') {
    const settings = courseSettingsSchema.parse(body)
    const result = await db.query(
      'UPDATE courses SET attendance_minimum = $2, practical_minimum = $3, theory_minimum = $4 WHERE id = $1 RETURNING id',
      [settings.id, settings.attendanceMinimum, settings.practicalMinimum, settings.theoryMinimum],
    )
    if (!result.rowCount) throw new HttpError(400)
    return { saved: true }
  } else if (path === '/api/admin/courses/status') {
    const status = courseStatusSchema.parse(body)
    await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [status.id])
    const result = await db.query('UPDATE courses SET open = $2 WHERE id = $1 RETURNING id', [
      status.id,
      status.open,
    ])
    if (!result.rowCount) throw new HttpError(400)
    return { saved: true }
  } else if (path === '/api/admin/enrollments/materials') {
    const value = enrollmentMaterialsSchema.parse(body)
    const column = value.item === 'folder' ? 'folder_received_on' : 'quran_juz_received_on'
    const current = await db.query(
      `SELECT ${column} IS NOT NULL AS received, COALESCE(edit_id::text=current_setting('wartaq.edit_id',true) AND edit_xid<>txid_current(),false) AS reused FROM course_enrollments WHERE id = $1 FOR UPDATE`,
      [value.id],
    )
    if (!current.rowCount) throw new HttpError(400)
    if (z.boolean().parse(current.rows[0].received) !== value.received) {
      if (z.boolean().parse(current.rows[0].reused)) throw new HttpError(409)
      await db.query(
        `UPDATE course_enrollments SET ${column} = CASE WHEN $2 THEN (clock_timestamp() AT TIME ZONE 'Asia/Damascus')::date ELSE NULL END WHERE id = $1`,
        [value.id, value.received],
      )
    }
    return { saved: true }
  } else if (path === '/api/admin/enrollments/handbook') {
    const value = enrollmentHandbookSchema.parse(body)
    const result = await db.query(
      'UPDATE course_enrollments SET handbook_received = $2 WHERE id = $1 RETURNING id',
      [value.id, value.handbookReceived],
    )
    if (!result.rowCount) throw new HttpError(400)
    return { saved: true }
  } else if (path === '/api/admin/enrollments/decision') {
    const decision = gradeDecisionInputSchema.parse(body)
    const row = await db.query(
      'SELECT grade_decisions FROM course_enrollments WHERE id = $1 FOR UPDATE',
      [decision.id],
    )
    if (!row.rowCount) throw new HttpError(400)
    const history = z.array(gradeDecisionSchema).parse(row.rows[0].grade_decisions)
    const existing = history.find((item) => item.requestId === decision.requestId)
    if (existing) {
      if (
        existing.result !== decision.result ||
        existing.note !== decision.note ||
        existing.actor !== subject
      )
        throw new HttpError(409)
    } else {
      await db.query(
        `UPDATE course_enrollments SET grade_decisions = grade_decisions || jsonb_build_array(jsonb_build_object(
          'requestId', $2::text, 'result', $3::text, 'note', $4::text, 'actor', $5::text,
          'at', to_char(clock_timestamp() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'))) WHERE id = $1`,
        [decision.id, decision.requestId, decision.result, decision.note, subject],
      )
    }
    return { saved: true }
  } else if (path === '/api/admin/enrollments/grades') {
    const grades = enrollmentGradesSchema.parse(body)
    const result = await db.query(
      'UPDATE course_enrollments SET practical = $2, theory = $3, notes = COALESCE($4, notes) WHERE id = $1 RETURNING id',
      [grades.id, grades.practical, grades.theory, grades.notes ?? null],
    )
    if (!result.rowCount) throw new HttpError(400)
    return { saved: true }
  } else if (path === '/api/admin/enrollments/assignment') {
    const assignment = enrollmentAssignmentSchema.parse(body)
    const bulk = assignment.kind === 'group'
    const ids = bulk ? assignment.ids : [assignment.id]
    await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [assignment.courseId])
    if (assignment.teacherId) {
      const teacher = await db.query('SELECT id FROM teachers WHERE id = $1 FOR SHARE', [
        assignment.teacherId,
      ])
      if (!teacher.rowCount) throw new HttpError(400)
    }
    const result = await db.query(
      `UPDATE course_enrollments
       SET teacher_id = CASE WHEN $3 THEN $4::uuid ELSE teacher_id END,
           active = COALESCE($5, active)
       WHERE course_id = $1 AND id = ANY($2::uuid[]) AND (NOT $6::boolean OR active)`,
      [
        assignment.courseId,
        ids,
        assignment.teacherId !== undefined,
        assignment.teacherId ?? null,
        bulk ? null : (assignment.active ?? null),
        bulk,
      ],
    )
    if (result.rowCount !== ids.length) throw new HttpError(409)
    return { saved: true }
  } else if (
    path === '/api/admin/enrollments' ||
    path === '/api/admin/enrollments/membership' ||
    path === '/api/admin/enrollments/save'
  ) {
    const legacy = path === '/api/admin/enrollments'
    const enrollment = legacy
      ? enrollmentSchema
          .extend({ active: z.boolean().optional(), teacherId: z.uuid().nullable().optional() })
          .parse(body)
      : enrollmentMembershipSchema.parse(body)
    await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [enrollment.courseId])
    const student = await db.query('SELECT id FROM students WHERE id = $1 FOR UPDATE', [
      enrollment.studentId,
    ])
    if (!student.rows.length) throw new HttpError(400)
    const explicitLevel = path === '/api/admin/enrollments/save' ? enrollment.level : undefined
    const level = explicitLevel ?? ''
    const course = await db.query('SELECT id FROM courses WHERE id = $1 FOR SHARE', [
      enrollment.courseId,
    ])
    if (!course.rows.length) throw new HttpError(400)
    const existing = await db.query(
      'SELECT id, student_id, course_id FROM course_enrollments WHERE id = $1 OR (student_id = $2 AND course_id = $3) FOR UPDATE',
      [enrollment.id, enrollment.studentId, enrollment.courseId],
    )
    if (
      existing.rows.some(
        (row) =>
          row.id !== enrollment.id ||
          row.student_id !== enrollment.studentId ||
          row.course_id !== enrollment.courseId,
      )
    )
      throw new HttpError(409)
    if (enrollment.teacherId) {
      const teacher = await db.query('SELECT id FROM teachers WHERE id = $1 FOR SHARE', [
        enrollment.teacherId,
      ])
      if (!teacher.rowCount) throw new HttpError(400)
    }
    if (legacy && 'practical' in enrollment) {
      await db.query(
        `INSERT INTO course_enrollments (id, course_id, student_id, level, practical, theory, active, teacher_id)
        VALUES ($1, $2, $3, $4, $5, $6, COALESCE($7, true), $8) ON CONFLICT (course_id, student_id)
        DO UPDATE SET practical = EXCLUDED.practical, theory = EXCLUDED.theory, active = COALESCE($7, course_enrollments.active), teacher_id = CASE WHEN $9 THEN EXCLUDED.teacher_id ELSE course_enrollments.teacher_id END`,
        [
          enrollment.id,
          enrollment.courseId,
          enrollment.studentId,
          level,
          enrollment.practical,
          enrollment.theory,
          enrollment.active ?? null,
          enrollment.teacherId ?? null,
          enrollment.teacherId !== undefined,
        ],
      )
    } else {
      await db.query(
        `INSERT INTO course_enrollments (id, course_id, student_id, level, active, teacher_id)
        VALUES ($1, $2, $3, $4, $5, $6) ON CONFLICT (course_id, student_id)
        DO UPDATE SET active = EXCLUDED.active, teacher_id = CASE WHEN $7 THEN EXCLUDED.teacher_id ELSE course_enrollments.teacher_id END, level = COALESCE($8, course_enrollments.level)`,
        [
          enrollment.id,
          enrollment.courseId,
          enrollment.studentId,
          level,
          enrollment.active,
          enrollment.teacherId ?? null,
          enrollment.teacherId !== undefined,
          explicitLevel ?? null,
        ],
      )
    }
    return { saved: true }
  } else if (
    path === '/api/admin/accounts/reset-password' ||
    path === '/api/admin/accounts/reset-password-generated'
  ) {
    const generated = path === '/api/admin/accounts/reset-password-generated'
    const input = generated
      ? {
          ...neonAdminGeneratedPasswordResetSchema.parse(body),
          password: generateTemporaryPassword(),
        }
      : neonAdminPasswordResetSchema.parse(body)
    const { authUserId, password } = input
    if (authUserId === subject) throw new HttpError(403)
    let verifiedPhone: string | undefined
    const result = await db.query(
      'SELECT verified_phone FROM app_accounts WHERE auth_user_id = $1 FOR UPDATE',
      [authUserId],
    )
    if (generated) {
      const phone = z.string().min(1).safeParse(result.rows[0]?.verified_phone)
      if (!phone.success) throw new HttpError(400)
      verifiedPhone = phone.data
    }
    const hash = await hashPassword(password)
    const updated = await db.query(
      `UPDATE neon_auth.account SET password = $2, "updatedAt" = now()
      WHERE "userId"::text = $1 AND "providerId" = 'credential' RETURNING id`,
      [authUserId, hash],
    )
    if (updated.rowCount !== 1) throw new HttpError(400)
    await db.query('DELETE FROM neon_auth.session WHERE "userId"::text = $1', [authUserId])
    await revokeInvitation(db, authUserId)
    await revokeTelegramGrants(db, authUserId)
    if (generated) {
      return { loginIdentifier: verifiedPhone, loginMethod: 'phone', temporaryPassword: password }
    }
  } else if (path === '/api/admin/accounts/disable') {
    const { authUserId } = neonAdminDisableSchema.parse(body)
    if (authUserId === subject) throw new HttpError(403)
    await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [authUserId])
    await db.query('UPDATE app_accounts SET active = false WHERE auth_user_id = $1', [authUserId])
    await revokeInvitation(db, authUserId)
    await revokeTelegramGrants(db, authUserId)
  } else {
    const combined =
      path === '/api/admin/students/enroll' ? neonAdminStudentEnrollSchema.parse(body) : null
    if (combined)
      await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [
        combined.enrollment.courseId,
      ])
    const student = combined ? combined.student : neonAdminStudentSchema.parse(body)
    const firstName = 'firstName' in student ? student.firstName : null
    const lastName = 'lastName' in student ? student.lastName : null
    const name =
      'name' in student
        ? student.name
        : [student.firstName, student.lastName].filter(Boolean).join(' ')
    await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [student.studentId])
    const current = await db.query('SELECT teacher_id FROM students WHERE id = $1 FOR UPDATE', [
      student.studentId,
    ])
    if (student.teacherId && current.rows[0]?.teacher_id !== student.teacherId) {
      const teacher = await db.query(
        `SELECT t.id FROM teachers t JOIN app_accounts a ON a.teacher_id = t.id
        WHERE t.id = $1 AND a.role = 'teacher' AND a.active AND (a.expires_at IS NULL OR a.expires_at > now())
        AND t.active AND (t.expires_at IS NULL OR t.expires_at > now()) FOR SHARE OF t, a`,
        [student.teacherId],
      )
      if (!teacher.rows.length) throw new HttpError(400)
    }
    await db.query(
      `INSERT INTO students (id, teacher_id, name, group_name, active, first_name, last_name, whatsapp, location, birth_year, ${phoneColumns.join(', ')})
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, ${phoneColumns.map((_, index) => `$${14 + index}`).join(', ')})
      ON CONFLICT (id) DO UPDATE SET teacher_id = EXCLUDED.teacher_id, name = EXCLUDED.name, active = EXCLUDED.active,
        first_name = CASE WHEN EXCLUDED.first_name IS NULL AND students.name = EXCLUDED.name THEN students.first_name ELSE EXCLUDED.first_name END,
        last_name = CASE WHEN EXCLUDED.first_name IS NULL AND students.name = EXCLUDED.name THEN students.last_name ELSE EXCLUDED.last_name END,
        whatsapp = CASE WHEN $11 THEN EXCLUDED.whatsapp ELSE students.whatsapp END,
        location = CASE WHEN $12 THEN EXCLUDED.location ELSE students.location END,
        birth_year = CASE WHEN $13 THEN EXCLUDED.birth_year ELSE students.birth_year END,
        ${phoneColumns
          .map(
            (column, index) =>
              `${column} = CASE WHEN $${14 + phoneColumns.length + index} THEN EXCLUDED.${column} ELSE students.${column} END`,
          )
          .join(', ')}`,
      [
        student.studentId,
        student.teacherId,
        name,
        student.group,
        student.active,
        firstName,
        lastName,
        student.whatsapp || null,
        student.location || null,
        student.birthYear ?? null,
        student.whatsapp !== undefined,
        student.location !== undefined,
        student.birthYear !== undefined,
        ...studentContactPhoneFields.map((field) => student[field] ?? null),
        ...studentContactPhoneFields.map((field) => student[field] !== undefined),
      ],
    )
    if (combined) {
      await manage(
        db,
        '/api/admin/enrollments/membership',
        {
          ...combined.enrollment,
          studentId: student.studentId,
          active: true,
        },
        subject,
      )
    }
  }
  return adminBoard(db)
}

async function studentAttendance(
  db: PoolClient,
  student: z.infer<typeof studentRow>,
  inferAbsences = false,
) {
  const rows = z
    .array(eventRow)
    .parse(
      (
        await db.query(
          `SELECT e.id, e.actor, e.client_time, e.received_at, wartaq_event_payload(e.payload, e.payload_packed, e.student_id, e.enrollment_id) AS payload FROM events e WHERE e.student_id = $1 AND ${visibleLedgerEvent} ORDER BY e.sequence`,
          [student.id],
        )
      ).rows,
    )
  const events = rows.map((e) =>
    eventSchema.parse({
      id: e.id,
      actor: e.actor,
      clientTime: e.client_time.toISOString(),
      receivedAt: e.received_at.toISOString(),
      payload: e.payload,
    }),
  )
  const courseRows = z
    .array(z.object({ id: z.uuid(), name: z.string() }))
    .parse(
      (
        await db.query(
          'SELECT ce.id, c.name FROM course_enrollments ce JOIN courses c ON c.id = ce.course_id WHERE ce.student_id = $1',
          [student.id],
        )
      ).rows,
    )
  const courseNames = new Map(courseRows.map(({ id, name }) => [id, name]))
  const projected = projectEvents(events)
  const attendance: z.infer<typeof neonStudentAttendanceSchema>['attendance'] =
    projected.attendance.map(({ value }) => ({
      date: value.date,
      status: value.status,
      ...(value.enrollmentId
        ? {
            enrollmentId: value.enrollmentId,
            course: courseNames.get(value.enrollmentId) ?? null,
          }
        : {}),
    }))
  if (inferAbsences) {
    // Keep clears in the sequence fold and filter them only after selecting the latest mark.
    const peers = await db.query(
      `WITH own AS MATERIALIZED (
         SELECT ce.id, ce.course_id FROM course_enrollments ce JOIN students s ON s.id=ce.student_id
         WHERE ce.student_id=$1 AND ce.active AND s.active AND s.deleted_at IS NULL
       ), latest AS (
         SELECT DISTINCT ON (ce.id, e.payload->>'date')
           ce.course_id, e.payload->>'date' AS day, e.payload->>'status' AS status
         FROM own JOIN course_enrollments ce ON ce.course_id=own.course_id
         JOIN events e ON e.enrollment_id=ce.id AND e.student_id=ce.student_id
         WHERE ce.student_id <> $1 AND e.payload->>'kind'='attendance' AND NOT EXISTS (
           SELECT 1 FROM events r WHERE r.student_id=e.student_id
             AND r.payload->>'kind'='reversal' AND r.payload->>'targetId'=e.id::text
             AND r.sequence > e.sequence
         )
         ORDER BY ce.id, e.payload->>'date', e.sequence DESC
       )
       SELECT DISTINCT own.id AS enrollment_id, latest.day
       FROM latest JOIN own ON own.course_id=latest.course_id
       WHERE latest.status IN ('present','absent','excused','early','late')
       ORDER BY 1, 2`,
      [student.id],
    )
    const dates = z.array(z.object({ enrollment_id: z.uuid(), day: z.string().nullable() }))
    const isoDate = z.iso.date()
    for (const { enrollment_id: enrollmentId, day } of dates.parse(peers.rows)) {
      if (!isoDate.safeParse(day).success || day === null) continue
      const course = courseNames.get(enrollmentId)
      const mark = projected.attendanceVersions.get(
        attendanceScopeKey({ studentId: student.id, enrollmentId, date: day }),
      )?.value
      if (course !== undefined && !mark)
        attendance.push({ date: day, status: 'absent', enrollmentId, course })
    }
  }
  return neonStudentAttendanceSchema.parse({
    student: {
      studentId: student.id,
      name: student.name,
      group: student.group_name,
      groupName: student.assigned_group_name,
    },
    attendance,
  })
}

export function createHandler(
  pool: Pool,
  verify: (token: string) => Promise<string>,
  origins: string[],
  verifyRequest?: (request: Request) => Promise<{ subject: string; sessionId?: string }>,
  invitationReceipt?:
    | {
        kind: 'save'
        save: (db: PoolClient, subject: string, requestId: string, value: unknown) => Promise<void>
      }
    | {
        kind: 'reveal'
        reveal: (db: PoolClient, subject: string, requestId: string) => Promise<unknown | null>
      },
  telegramCredential?: { identifier: string; role: 'student' | 'teacher' | 'roster-student' },
) {
  return async (request: Request): Promise<Response> => {
    const origin = request.headers.get('origin')
    const path = new URL(request.url).pathname
    const cors: Record<string, string> =
      origin && origins.includes(origin)
        ? { 'Access-Control-Allow-Origin': origin, Vary: 'Origin' }
        : {}
    const privateResponse =
      path === '/api/admin/accounts/invite' ||
      path === '/api/admin/accounts/reissue-invitation' ||
      path === '/api/admin/accounts/invite-message' ||
      path === '/api/admin/accounts/reset-password-generated'
    const reply = (body: unknown, status = 200) =>
      Response.json(body, {
        status,
        headers: privateResponse ? { ...cors, 'Cache-Control': 'no-store' } : cors,
      })
    if (origin && !origins.includes(origin)) return reply({ error: 'Forbidden' }, 403)
    if (path === '/api/mcp/profile' && telegramCredential?.role !== 'teacher')
      return reply({ error: 'Not found' }, 404)
    if (path === '/api/mcp/profile' && !['GET', 'POST'].includes(request.method))
      return reply({ error: 'Method not allowed' }, 405)
    if (request.method === 'OPTIONS')
      return new Response(null, {
        status: 204,
        headers: {
          ...cors,
          'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
          'Access-Control-Allow-Headers': 'Authorization, Content-Type',
        },
      })
    if (path === '/health' && request.method === 'GET') return reply({ ok: true })
    if (
      ![
        '/api/me',
        '/api/mcp/profile',
        '/api/me/invitation-profile',
        '/api/notebook',
        '/api/events',
        '/api/attendance/sync',
        '/api/student/sync',
        '/api/student/update',
        '/api/student/attendance',
        '/api/admin',
        '/api/admin/accounts/invite',
        '/api/admin/accounts/reissue-invitation',
        '/api/admin/accounts/invite-message',
        '/api/admin/accounts/verify-phone',
        '/api/admin/accounts/grant',
        '/api/admin/accounts/disable',
        '/api/admin/accounts/reset-password',
        '/api/admin/accounts/reset-password-generated',
        '/api/admin/students',
        '/api/admin/courses',
        '/api/admin/courses/status',
        '/api/admin/courses/settings',
        '/api/admin/enrollments',
        '/api/admin/enrollments/assignment',
        '/api/admin/enrollments/membership',
        '/api/admin/enrollments/save',
        '/api/admin/enrollments/grades',
        '/api/admin/enrollments/decision',
        '/api/admin/enrollments/handbook',
        '/api/admin/enrollments/materials',
        '/api/admin/students/enroll',
      ].includes(path)
    )
      return reply({ error: 'Not found' }, 404)
    if (
      ([
        '/api/events',
        '/api/attendance/sync',
        '/api/student/sync',
        '/api/student/update',
        '/api/me/invitation-profile',
        '/api/admin/accounts/invite',
        '/api/admin/accounts/reissue-invitation',
        '/api/admin/accounts/invite-message',
        '/api/admin/accounts/verify-phone',
        '/api/admin/accounts/grant',
        '/api/admin/accounts/disable',
        '/api/admin/accounts/reset-password',
        '/api/admin/accounts/reset-password-generated',
        '/api/admin/students',
        '/api/admin/courses',
        '/api/admin/courses/status',
        '/api/admin/courses/settings',
        '/api/admin/enrollments',
        '/api/admin/enrollments/assignment',
        '/api/admin/enrollments/membership',
        '/api/admin/enrollments/save',
        '/api/admin/enrollments/grades',
        '/api/admin/enrollments/decision',
        '/api/admin/enrollments/handbook',
        '/api/admin/enrollments/materials',
        '/api/admin/students/enroll',
      ].includes(path) &&
        request.method !== 'POST') ||
      (![
        '/api/mcp/profile',
        '/api/events',
        '/api/attendance/sync',
        '/api/student/sync',
        '/api/student/update',
        '/api/me/invitation-profile',
        '/api/admin/accounts/invite',
        '/api/admin/accounts/reissue-invitation',
        '/api/admin/accounts/invite-message',
        '/api/admin/accounts/verify-phone',
        '/api/admin/accounts/grant',
        '/api/admin/accounts/disable',
        '/api/admin/accounts/reset-password',
        '/api/admin/accounts/reset-password-generated',
        '/api/admin/students',
        '/api/admin/courses',
        '/api/admin/courses/status',
        '/api/admin/courses/settings',
        '/api/admin/enrollments',
        '/api/admin/enrollments/assignment',
        '/api/admin/enrollments/membership',
        '/api/admin/enrollments/save',
        '/api/admin/enrollments/grades',
        '/api/admin/enrollments/decision',
        '/api/admin/enrollments/handbook',
        '/api/admin/enrollments/materials',
        '/api/admin/students/enroll',
      ].includes(path) &&
        request.method !== 'GET')
    )
      return reply({ error: 'Method not allowed' }, 405)
    const bearer = request.headers.get('authorization')?.match(/^Bearer (\S+)$/i)
    if (!bearer && !verifyRequest) return reply({ error: 'Unauthorized' }, 401)
    let subject: string
    let sessionId: string | undefined
    try {
      if (verifyRequest) ({ subject, sessionId } = await verifyRequest(request))
      else if (bearer) subject = await verify(bearer[1])
      else return reply({ error: 'Unauthorized' }, 401)
    } catch {
      return reply({ error: 'Unauthorized' }, 401)
    }
    try {
      const db = await pool.connect()
      try {
        if (telegramCredential?.role === 'roster-student') {
          if (path !== '/api/student/attendance') throw new HttpError(403)
          await db.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY')
          const credential = await db.query(
            `SELECT s.id, s.name, s.group_name, s.active, s.whatsapp, v.value AS binding
             FROM neon_auth.verification v JOIN students s ON s.id = $2
             WHERE v.identifier = $1 AND v."expiresAt" > now() AND s.active`,
            [telegramCredential.identifier, subject],
          )
          const student = studentRow
            .extend({ whatsapp: rosterPhoneSchema, binding: z.string() })
            .safeParse(credential.rows[0])
          if (
            !student.success ||
            student.data.binding !== rosterGrantBinding(subject, student.data.whatsapp) ||
            (await rosterStudentForPhone(db, student.data.whatsapp)) !== subject
          )
            throw new HttpError(403)
          const response = await studentAttendance(db, student.data)
          await db.query('COMMIT')
          return reply(response)
        }
        const base = request.headers.get('x-edit-base')
        await db.query(
          base === null && path !== '/api/student/attendance'
            ? 'BEGIN'
            : 'BEGIN ISOLATION LEVEL REPEATABLE READ',
        )
        const editTime = request.headers.get('x-edit-time')
        const editId = request.headers.get('x-edit-id')
        if (editTime !== null || editId !== null) {
          const edit = z.strictObject({ time: z.iso.datetime(), id: z.uuid() }).parse({
            time: editTime,
            id: editId,
          })
          await db.query("SELECT set_config('wartaq.edit_id', $1, true)", [edit.id])
        }
        if (
          [
            '/api/me/invitation-profile',
            '/api/admin/accounts/invite',
            '/api/admin/accounts/reissue-invitation',
            '/api/admin/accounts/verify-phone',
            '/api/admin/accounts/disable',
            '/api/admin/accounts/reset-password',
            '/api/admin/accounts/reset-password-generated',
          ].includes(path)
        )
          await db.query("SELECT pg_advisory_xact_lock(hashtextextended('auth-mutations', 0))")
        const result = await db.query(
          `SELECT role, teacher_id, student_id, active, expires_at,
            invitation_request_id, invitation_username IS NOT NULL AS "hasLegacyInvitation", verified_phone AS "verifiedPhone", invitation_phone AS phone,
            invitation_requires_setup AS "requiresSetup", EXISTS (SELECT 1 FROM neon_auth.account
              WHERE "userId"::text = $1 AND "providerId" = 'credential' AND "accountId" = $1 AND password IS NOT NULL) AS "hasPassword"
           FROM app_accounts WHERE auth_user_id = $1 FOR UPDATE`,
          [subject],
        )
        if (!result.rows.length) throw new HttpError(403)
        const account = accountRow.parse(result.rows[0])
        if (!live(account.active, account.expires_at)) throw new HttpError(403)
        if (telegramCredential) {
          const phone = z.string().min(1).safeParse(result.rows[0].verifiedPhone)
          const isStudent = telegramCredential.role === 'student'
          if (
            !phone.success ||
            account.role !== telegramCredential.role ||
            (isStudent && (!account.student_id || path !== '/api/student/attendance')) ||
            (!isStudent && (!account.teacher_id || path === '/api/me/invitation-profile'))
          )
            throw new HttpError(403)
          const binding =
            isStudent && account.student_id
              ? telegramGrantBinding(subject, phone.data, account.student_id)
              : account.teacher_id &&
                telegramTeacherGrantBinding(subject, phone.data, account.teacher_id)
          const credential = await db.query(
            `SELECT 1 FROM neon_auth.verification
               WHERE identifier = $1 AND value = $2 AND "expiresAt" > now()
                 AND EXISTS (SELECT 1 FROM neon_auth."user" WHERE id = $3)
               FOR SHARE`,
            [telegramCredential.identifier, binding, subject],
          )
          if (!credential.rowCount) throw new HttpError(403)
        }
        const invitationProfile =
          result.rows[0].hasLegacyInvitation || result.rows[0].invitation_request_id
            ? invitationProfileSchema.parse(result.rows[0])
            : undefined
        if (path === '/api/me/invitation-profile') {
          const eligible =
            account.role === 'student'
              ? await db.query('SELECT 1 FROM students WHERE id = $1 AND active', [
                  account.student_id,
                ])
              : await db.query(
                  'SELECT 1 FROM teachers WHERE id = $1 AND active AND (expires_at IS NULL OR expires_at > now())',
                  [account.teacher_id],
                )
          if (!eligible.rowCount) throw new HttpError(403)
          if (!invitationProfile) throw new HttpError(403)
          if ((invitationProfile.requiresSetup || !invitationProfile.hasPassword) && !sessionId)
            throw new HttpError(403)
          if (sessionId) {
            // A reset or sign-out may revoke this session while the request waits for the lock.
            const session = await db.query(
              'SELECT 1 FROM neon_auth.session WHERE id = $1 AND "userId" = $2 AND "expiresAt" > statement_timestamp()',
              [sessionId, subject],
            )
            if (!session.rowCount) throw new HttpError(401)
          }
          const body = await readBody(request)
          const credential = await db.query(
            `SELECT password FROM neon_auth.account WHERE "userId"::text = $1 AND "providerId" = 'credential' AND "accountId" = $1 FOR UPDATE`,
            [subject],
          )
          const password = z.string().nullable().parse(credential.rows[0]?.password)
          const edit = invitationProfile.requiresSetup
            ? invitationSetupInputSchema.parse(body)
            : password
              ? invitationProfileInputSchema.parse(body)
              : invitationPasswordlessProfileInputSchema.parse(body)
          const { newPassword } = edit
          if (
            (invitationProfile.requiresSetup && !password) ||
            ('currentPassword' in edit &&
              typeof edit.currentPassword === 'string' &&
              (!password ||
                !(await verifyPassword({ hash: password, password: edit.currentPassword })))) ||
            (password &&
              newPassword &&
              (await verifyPassword({ hash: password, password: newPassword })))
          )
            throw new HttpError(400)
          await db.query(
            'UPDATE app_accounts SET invitation_phone = $2, invitation_requires_setup = false WHERE auth_user_id = $1',
            [
              subject,
              'phone' in edit && typeof edit.phone === 'string'
                ? edit.phone
                : invitationProfile.phone,
            ],
          )
          if (newPassword) {
            const hash = await hashPassword(newPassword)
            await db.query(
              `UPDATE neon_auth.account SET password = $2, "updatedAt" = now() WHERE "userId"::text = $1 AND "providerId" = 'credential' AND "accountId" = $1`,
              [subject, hash],
            )
            await db.query(
              'DELETE FROM neon_auth.session WHERE "userId"::text = $1 AND id IS DISTINCT FROM $2::uuid',
              [subject, sessionId ?? null],
            )
            await revokeTelegramGrants(db, subject)
            await revokeInvitation(db, subject)
          }
          await db.query('COMMIT')
          return reply({ saved: true, sessionRevoked: !!newPassword && !sessionId })
        }
        if (invitationProfile?.requiresSetup && path !== '/api/me' && !telegramCredential)
          throw new HttpError(403)
        if (account.role === 'student') {
          if (!account.student_id) throw new HttpError(403)
          const result = await db.query(
            `SELECT s.id, s.name, s.group_name, s.active, COALESCE((SELECT g.name FROM groups g WHERE g.id=s.group_id),'') AS assigned_group_name FROM students s WHERE s.id = $1 AND s.deleted_at IS NULL FOR SHARE`,
            [account.student_id],
          )
          if (!result.rows.length) throw new HttpError(403)
          const student = studentRow.parse(result.rows[0])
          if (!student.active) throw new HttpError(403)
          const profile = {
            role: 'student',
            id: student.id,
            name: student.name,
            canRead: true,
            canWrite: false,
            expiresAt: account.expires_at?.toISOString() ?? null,
            ...(invitationProfile ? { invitationProfile } : {}),
          }
          if (path === '/api/me') {
            await db.query('COMMIT')
            return reply({ account: profile })
          }
          if (path !== '/api/student/attendance') throw new HttpError(403)
          const response = await studentAttendance(
            db,
            {
              ...student,
              assigned_group_name: telegramCredential ? undefined : student.assigned_group_name,
            },
            !telegramCredential,
          )
          await db.query('COMMIT')
          return reply(response)
        }
        if (!account.teacher_id) throw new HttpError(403)
        const staff = await db.query(
          'SELECT id, name, active, access_mode, expires_at FROM teachers WHERE id = $1 FOR UPDATE',
          [account.teacher_id],
        )
        if (!staff.rows.length) throw new HttpError(403)
        const row = teacherRow.parse(staff.rows[0])
        if (!live(row.active, row.expires_at)) throw new HttpError(403)
        const teacher = neonTeacherSchema.parse({
          role: account.role,
          id: row.id,
          name: row.name,
          canRead: account.role === 'teacher' || row.access_mode !== 'write_only',
          canWrite: account.role === 'teacher' || row.access_mode !== 'read_only',
          expiresAt:
            [row.expires_at, account.expires_at]
              .filter((v): v is Date => v !== null)
              .sort((a, b) => a.getTime() - b.getTime())[0]
              ?.toISOString() ?? null,
        })
        if (path === '/api/mcp/profile' && telegramCredential?.role === 'teacher') {
          let result
          if (request.method === 'GET') {
            result = await db.query('SELECT name, image FROM neon_auth."user" WHERE id = $1', [
              subject,
            ])
          } else {
            const body = await readBody(request)
            if (!validProfileUpdate(body)) throw new HttpError(400)
            const { name, image } = profileUpdateSchema.parse(body)
            result = await db.query(
              'UPDATE neon_auth."user" SET name = $2, image = CASE WHEN $3 THEN $4::text ELSE image END, "updatedAt" = now() WHERE id = $1 RETURNING name, image',
              [subject, name, image !== undefined, image ?? null],
            )
          }
          await db.query('COMMIT')
          return reply(result.rows[0])
        }
        if (path === '/api/me') {
          await db.query('COMMIT')
          return reply({
            account: {
              ...teacher,
              // The phone grant does not expose website credential setup to the bot.
              ...(invitationProfile && telegramCredential?.role !== 'teacher'
                ? { invitationProfile }
                : {}),
            },
            teacher,
          })
        }
        if (path === '/api/student/update') {
          if (!teacher.canWrite) throw new HttpError(403)
          const student = teacherStudentUpdateSchema.parse(await readBody(request))
          const current = await db.query(
            `SELECT COALESCE(first_name, name) AS "firstName", COALESCE(last_name, '') AS "lastName", group_name AS "group", whatsapp, location, birth_year AS "birthYear", ${selectStudentContactPhones()} FROM students WHERE id = $1 AND active AND ($2::boolean OR teacher_id = $3) FOR UPDATE`,
            [student.studentId, teacher.role === 'administrator', teacher.id],
          )
          if (!current.rows.length) throw new HttpError(403)
          const currentStudent = studentProfileVersionSchema.parse(current.rows[0])
          if (
            studentProfileVersionSchema
              .keyof()
              .options.some(
                (field) =>
                  student.expected[field] !== undefined &&
                  (currentStudent[field] ?? null) !== student.expected[field],
              )
          )
            throw new HttpError(409)
          const updatedPhones = studentContactPhoneFields.filter(
            (field) => student[field] !== undefined,
          )
          const result = await db.query(
            `UPDATE students SET first_name = $2, last_name = $3, name = $4, whatsapp = $5, location = $6, birth_year = $7${updatedPhones.map((field, index) => `, ${studentContactPhoneColumns[field]} = $${10 + index}`).join('')}
             WHERE id = $1 AND active AND ($8::boolean OR teacher_id = $9)`,
            [
              student.studentId,
              student.firstName,
              student.lastName,
              [student.firstName, student.lastName].filter(Boolean).join(' '),
              student.whatsapp,
              student.location,
              student.birthYear,
              teacher.role === 'administrator',
              teacher.id,
              ...updatedPhones.map((field) => student[field]),
            ],
          )
          if (!result.rowCount) throw new HttpError(403)
          await db.query('COMMIT')
          return reply({ saved: true })
        }
        if (path.startsWith('/api/admin')) {
          if (teacher.role !== 'administrator' || !teacher.canRead || !teacher.canWrite)
            throw new HttpError(403)
          let response: unknown
          if (path === '/api/admin/accounts/invite-message') {
            if (invitationReceipt?.kind !== 'reveal') throw new HttpError(404)
            const { requestId } = z
              .strictObject({ requestId: z.uuid() })
              .parse(await readBody(request))
            const receipt = invitationResponseSchema.safeParse(
              await invitationReceipt.reveal(db, subject, requestId),
            )
            if (!receipt.success) throw new HttpError(404)
            response = receipt.data
          } else if (path === '/api/admin') response = await adminBoard(db)
          else {
            const body = await readBody(request)
            if (base !== null) await checkRevisions(db, path, body, base)
            const gradeEdit = path === gradePath ? gradeOperationSchema.safeParse(body) : undefined
            const recovery =
              path === gradePath && !gradeEdit?.success
                ? gradeRecoverySchema.safeParse(body)
                : undefined
            if (gradeEdit?.success)
              response = await saveGradeEdit(db, subject, teacher, gradeEdit.data)
            else if (recovery?.success)
              response = await saveGradeEdit(
                db,
                subject,
                teacher,
                recovery.data.operation,
                recovery.data.grant,
              )
            else response = await manage(db, path, body, subject)
            if (
              base !== null &&
              (path === '/api/admin/enrollments/assignment' ||
                path === '/api/admin/enrollments/materials')
            ) {
              const input = z
                .object({ id: z.uuid().optional(), ids: z.array(z.uuid()).optional() })
                .parse(body)
              const saved = await db.query(
                'SELECT COALESCE(edit_xid,0)::text AS revision FROM course_enrollments WHERE id=$1',
                [input.id ?? input.ids?.[0]],
              )
              response = { saved: true, revision: z.string().parse(saved.rows[0].revision) }
            }
            if (path === '/api/admin/accounts/invite' && invitationReceipt?.kind === 'save') {
              const { requestId } = invitationRequestSchema.parse(body)
              await invitationReceipt.save(db, subject, requestId, response)
              response = { requestId }
            }
          }
          await db.query('COMMIT')
          return reply(response)
        }
        if (
          (path === '/api/events' ||
            path === '/api/attendance/sync' ||
            path === '/api/student/sync') &&
          !teacher.canWrite
        )
          throw new HttpError(403)
        if ((path === '/api/attendance/sync' || path === '/api/student/sync') && !teacher.canRead)
          throw new HttpError(403)
        const batch = path === '/api/events' ? neonBatchSchema.parse(await readBody(request)) : null
        if (
          path === '/api/student/attendance' ||
          (path === '/api/notebook' && !teacher.canRead) ||
          (batch && !teacher.canWrite)
        )
          throw new HttpError(403)
        const sync =
          path === '/api/attendance/sync'
            ? offlineAttendanceSyncSchema.parse(await readBody(request))
            : null
        const studentSync =
          path === '/api/student/sync'
            ? offlineStudentSyncSchema.parse(await readBody(request))
            : null
        if (
          (sync && sync.accountId !== subject) ||
          (studentSync && studentSync.accountId !== subject)
        )
          throw new HttpError(403)
        if (batch || sync || studentSync) {
          const op = studentSync?.operation
          const writes = op
            ? [op.kind === 'note' ? op.event : { id: op.id, payload: op }]
            : (batch?.events ?? sync?.records.map(({ event }) => event) ?? [])
          const targets = writes.flatMap(({ payload }) =>
            'targetId' in payload ? [payload.targetId] : [],
          )
          const ids = [...writes.map(({ id }) => id), ...targets]
          const students = writes.flatMap(({ payload }) =>
            'studentId' in payload ? [payload.studentId] : [],
          )
          const lock = async (keys: string[], namespace: string) => {
            await db.query(
              `SELECT pg_advisory_xact_lock((key >> 32)::int, ((key << 32) >> 32)::int)
               FROM (SELECT DISTINCT (hashtextextended(id::uuid::text,0) & 9223372036854775807) | $2::bigint AS key
                     FROM unnest($1::text[]) AS ids(id) ORDER BY key) locks`,
              [keys, namespace],
            )
          }
          await lock(ids, '-9223372036854775808')
          if (targets.length) {
            const result = await db.query(
              'SELECT student_id FROM events WHERE id=ANY($1::uuid[])',
              [targets],
            )
            students.push(
              ...z
                .array(z.object({ student_id: z.uuid() }))
                .parse(result.rows)
                .map((row) => row.student_id),
            )
          }
          await lock(students, '0')
        }
        if (studentSync) {
          const operation = studentSync.operation
          const studentId =
            operation.kind === 'note' ? operation.event.payload.studentId : operation.studentId
          const id = operation.kind === 'note' ? operation.event.id : operation.id
          const { rows } = await db.query(
            operation.kind === 'profile-v1'
              ? `SELECT COALESCE(first_name, name) AS "firstName", COALESCE(last_name, '') AS "lastName",
                 whatsapp, location, birth_year AS "birthYear", ${selectStudentContactPhones()}
               FROM students WHERE id = $1 AND active AND ($2::boolean OR teacher_id = $3) FOR UPDATE`
              : 'SELECT whatsapp FROM students WHERE id = $1 AND active AND ($2::boolean OR teacher_id = $3) FOR UPDATE',
            [studentId, teacher.role === 'administrator', teacher.id],
          )
          const student = z.object({ whatsapp: z.string().nullable() }).optional().parse(rows[0])
          if (!student) {
            await db.query('COMMIT')
            return reply({ id, kind: 'forbidden', currentWhatsapp: null })
          }
          const currentWhatsapp = student.whatsapp?.trim() || null
          const currentProfile =
            operation.kind === 'profile-v1'
              ? editableProfileSchema.parse(
                  Object.fromEntries(profileFields.map((field) => [field, rows[0][field] ?? null])),
                )
              : null
          const clientTime =
            operation.kind === 'note' ? operation.event.clientTime : operation.clientTime
          const payload =
            operation.kind === 'note'
              ? operation.event.payload
              : {
                  kind: 'contact_receipt',
                  fingerprint: createHash('sha256')
                    .update(JSON.stringify({ subject, operation }))
                    .digest('hex'),
                }
          const existing = await db.query('SELECT 1 FROM events WHERE id = $1', [id])
          if (existing.rowCount) {
            const same = await db.query(
              'SELECT 1 FROM events WHERE id = $1 AND teacher_id = $2 AND student_id = $3 AND client_time = $4 AND wartaq_event_payload(payload, payload_packed, student_id, enrollment_id) = $5::jsonb',
              [id, teacher.id, studentId, clientTime, JSON.stringify(payload)],
            )
            await db.query('COMMIT')
            return reply({
              id,
              kind: same.rowCount ? 'saved' : 'id_conflict',
              currentWhatsapp,
              ...(currentProfile ? { profile: currentProfile } : {}),
            })
          }
          let savedProfile = currentProfile
          if (operation.kind === 'profile-v1' && currentProfile) {
            const fields = profileConflicts(currentProfile, operation)
            const nextProfile = { ...currentProfile, ...operation.changes }
            savedProfile = nextProfile
            const name = [nextProfile.firstName, nextProfile.lastName].filter(Boolean).join(' ')
            if (name.length > 200)
              for (const field of profileFields)
                if (
                  (field === 'firstName' || field === 'lastName') &&
                  operation.changes[field] !== undefined &&
                  !fields.includes(field)
                )
                  fields.push(field)
            if (fields.length) {
              await db.query('COMMIT')
              return reply({
                id,
                kind: 'conflict',
                currentWhatsapp,
                profile: currentProfile,
                profileConflicts: fields,
              })
            }
            const changed = profileFields.filter(
              (field) => currentProfile[field] !== nextProfile[field],
            )
            if (changed.length) {
              const columns = {
                firstName: 'first_name',
                lastName: 'last_name',
                whatsapp: 'whatsapp',
                location: 'location',
                birthYear: 'birth_year',
                ...studentContactPhoneColumns,
              }
              const updates = changed.map((field, index) => `${columns[field]} = $${index + 2}`)
              const values = changed.map((field) => nextProfile[field])
              if (changed.includes('firstName') || changed.includes('lastName')) {
                values.push(name)
                updates.push(`name = $${values.length + 1}`)
              }
              await db.query(`UPDATE students SET ${updates.join(', ')} WHERE id = $1`, [
                studentId,
                ...values,
              ])
            }
          }
          if (operation.kind === 'contact' && currentWhatsapp !== operation.expectedWhatsapp) {
            await db.query('COMMIT')
            return reply({ id, kind: 'conflict', currentWhatsapp })
          }
          if (operation.kind === 'contact')
            await db.query('UPDATE students SET whatsapp = $2 WHERE id = $1', [
              studentId,
              operation.whatsapp,
            ])
          await db.query(
            'INSERT INTO events (id, teacher_id, student_id, actor, client_time, payload, enrollment_id) VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7)',
            [id, teacher.id, studentId, teacher.name, clientTime, JSON.stringify(payload), null],
          )
          await db.query('COMMIT')
          return reply({
            id,
            kind: 'saved',
            currentWhatsapp:
              operation.kind === 'contact'
                ? operation.whatsapp
                : savedProfile
                  ? savedProfile.whatsapp
                  : currentWhatsapp,
            ...(savedProfile ? { profile: savedProfile } : {}),
          })
        }
        const current = await snapshot(db, teacher, !batch && !sync)
        if (sync) {
          const outcomes = []
          for (const { event, expectedEventId, expectedRevision, editTime } of sync.records) {
            const payload = event.payload
            const latest = projectEvents(current.events).attendanceVersions.get(
              attendanceScopeKey(payload),
            )
            const version = latest
              ? { eventId: latest.event.id, status: latest.value?.status ?? null }
              : null
            try {
              validateAssignedPayloads(
                [payload],
                current.students,
                current.events,
                current.enrollments,
                current.courses,
              )
            } catch {
              outcomes.push({ id: event.id, kind: 'forbidden', current: null })
              continue
            }
            const existing = await db.query('SELECT 1 FROM events WHERE id = $1', [event.id])
            if (existing.rowCount) {
              const same = await db.query(
                'SELECT 1 FROM events WHERE id = $1 AND teacher_id = $2 AND student_id = $3 AND client_time = $4 AND wartaq_event_payload(payload, payload_packed, student_id, enrollment_id) = $5::jsonb AND edit_time IS NOT DISTINCT FROM $6::timestamptz',
                [
                  event.id,
                  teacher.id,
                  payload.studentId,
                  event.clientTime,
                  JSON.stringify(payload),
                  editTime ?? null,
                ],
              )
              outcomes.push({
                id: event.id,
                kind: same.rowCount ? 'saved' : 'id_conflict',
                current: version,
              })
              continue
            }
            if (
              (expectedRevision === 'unknown'
                ? version !== null
                : (version?.eventId ?? null) !== expectedEventId) &&
              (version?.status ?? null) !== payload.status
            ) {
              outcomes.push({ id: event.id, kind: 'conflict', current: version })
              continue
            }
            await db.query(
              'INSERT INTO events (id, teacher_id, student_id, actor, client_time, payload, enrollment_id, edit_time) VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7, $8)',
              [
                event.id,
                teacher.id,
                payload.studentId,
                teacher.name,
                event.clientTime,
                JSON.stringify(payload),
                payload.enrollmentId,
                editTime ?? null,
              ],
            )
            current.events.push(event)
            outcomes.push({
              id: event.id,
              kind: 'saved',
              current: { eventId: event.id, status: payload.status },
            })
          }
          await db.query('COMMIT')
          return reply({ outcomes })
        }
        if (batch) {
          if (batch.events.some((e) => e.actor !== teacher.name)) throw new HttpError(403)
          const existingIds = new Set(current.events.map((event) => event.id))
          const newEvents = batch.events.filter((event) => !existingIds.has(event.id))
          try {
            validateAssignedPayloads(
              newEvents.map((e) => e.payload),
              current.students,
              current.events,
              current.enrollments,
              current.courses,
            )
          } catch {
            throw new HttpError(403)
          }
          for (const event of batch.events) {
            const payload = event.payload
            const studentId =
              payload.kind === 'reversal'
                ? current.events.find((e) => e.id === payload.targetId)?.payload
                : payload
            if (!studentId || !('studentId' in studentId)) throw new HttpError(403)
            if (event.editTime && payload.kind === 'attendance' && !existingIds.has(event.id)) {
              const previous = await db.query(
                `SELECT 1 FROM events WHERE student_id=$1 AND enrollment_id=$2
                   AND payload->>'kind'='attendance' AND payload->>'date'=$3 AND id<>$4 LIMIT 1`,
                [payload.studentId, payload.enrollmentId, payload.date, event.id],
              )
              if (previous.rowCount) throw new HttpError(409)
            }
            const inserted = await db.query(
              'INSERT INTO events (id, teacher_id, student_id, actor, client_time, payload, enrollment_id, edit_time) VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7, $8) ON CONFLICT (id) DO NOTHING RETURNING id',
              [
                event.id,
                teacher.id,
                studentId.studentId,
                teacher.name,
                event.clientTime,
                JSON.stringify(payload),
                studentId.kind === 'attendance' ? (studentId.enrollmentId ?? null) : null,
                event.editTime ?? null,
              ],
            )
            if (!inserted.rowCount) {
              const same = await db.query(
                'SELECT 1 FROM events WHERE id = $1 AND teacher_id = $2 AND student_id = $3 AND actor = $4 AND client_time = $5 AND wartaq_event_payload(payload, payload_packed, student_id, enrollment_id) = $6::jsonb AND (edit_time IS NULL OR edit_time IS NOT DISTINCT FROM $7::timestamptz)',
                [
                  event.id,
                  teacher.id,
                  studentId.studentId,
                  teacher.name,
                  event.clientTime,
                  JSON.stringify(payload),
                  event.editTime ?? null,
                ],
              )
              if (!same.rowCount) throw new HttpError(409)
            }
          }
        }
        const response =
          batch && (batch.returnMinimal || !teacher.canRead)
            ? { saved: batch.events.length }
            : batch
              ? await snapshot(db, teacher, true)
              : current
        await db.query('COMMIT')
        return reply(response)
      } catch (error) {
        await db.query('ROLLBACK')
        throw error
      } finally {
        db.release()
      }
    } catch (error) {
      const status =
        error instanceof HttpError
          ? error.status
          : error instanceof z.ZodError
            ? 400
            : error instanceof Error &&
                'code' in error &&
                ['23505', 'W0001', '40001'].includes(String(error.code))
              ? 409
              : 500
      return reply(
        {
          error:
            (
              {
                400: 'Invalid request',
                403: 'Forbidden',
                409: 'Conflict',
                413: 'Request too large',
              } as Record<number, string>
            )[status] ?? 'Server error',
        },
        status,
      )
    }
  }
}
