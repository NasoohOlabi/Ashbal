import { readFile } from 'node:fs/promises'
import { Client } from 'pg'
import { z } from 'zod'
import { payloadSchema } from '../shared/ledger'
import { fatherNamesCompatible, normalizeNameKey, studentNameKeys } from '../shared/studentNameKey'

const id = z.uuid().transform((value) => value.toLowerCase())
const date = z.iso.date()
const text = (max: number) => z.string().trim().max(max)
const required = (max: number) => text(max).min(1)
const teacher = z.strictObject({
  id,
  name: required(100),
  phone: text(40).nullable().optional(),
  email: text(200).nullable().optional(),
  notes: z.string().nullable().optional(),
})
const group = z.strictObject({
  id,
  name: required(100),
  teacherId: id.nullable(),
  courseId: id.optional(),
})
const student = z.strictObject({
  id,
  firstName: required(200),
  lastName: text(200),
  group: text(100),
  groupId: id.nullable(),
  active: z.boolean(),
  whatsapp: text(40).nullable(),
  location: text(200).nullable(),
  birthYear: z.number().int().min(1900).max(new Date().getFullYear()).nullable(),
  fatherName: text(200).nullable().optional(),
})
const course = z.strictObject({ id, name: required(200), open: z.boolean() })
const enrollment = z.strictObject({
  id,
  studentId: id,
  courseId: id,
  teacherId: id.nullable(),
  level: text(200),
  active: z.boolean(),
  handbookReceived: z.boolean(),
  practical: z.number().min(0).max(100).nullable(),
  theory: z.number().min(0).max(100).nullable(),
  notes: z.string(),
})
const attendance = z.strictObject({
  id,
  kind: z.literal('attendance'),
  studentId: id,
  enrollmentId: id.nullable(),
  date,
  status: z.enum(['present', 'absent', 'excused', 'early', 'late']),
})
const note = z.strictObject({
  id,
  kind: z.literal('note'),
  studentId: id,
  date,
  text: required(10000),
  tags: z.array(required(60)).min(1).max(20),
})
const memorization = z.strictObject({
  id,
  kind: z.literal('memorization'),
  studentId: id,
  enrollmentId: id.nullable(),
  teacherId: id.nullable().default(null),
  memorizedOn: date,
  page: z.number().int().min(1).max(604),
})
const cst = z.strictObject({
  id,
  kind: z.literal('cst'),
  studentId: id,
  date,
  sabr: z.string(),
  mark: z.string().nullable(),
})
const manualPoints = z.strictObject({
  id,
  kind: z.literal('manual_points'),
  studentId: id,
  teacherId: id.nullable(),
  date,
  points: z.number().int().positive().safe(),
  reason: z.string(),
})
const schema = z.strictObject({
  version: z.literal(1),
  teachers: z.array(teacher),
  groups: z.array(group),
  students: z.array(student).min(1),
  courses: z.array(course),
  enrollments: z.array(enrollment),
  events: z.array(
    z.discriminatedUnion('kind', [attendance, note, memorization, cst, manualPoints]),
  ),
})
export type SeedPlan = z.infer<typeof schema>

class SeedError extends Error {}

function duplicateStudents(students: SeedPlan['students']) {
  const activeByName = new Map<string, Set<string>>()
  const duplicates = new Set<string>()
  for (const student of students) {
    if (!student.active) continue
    const father = normalizeNameKey(student.fatherName ?? '')
    for (const key of studentNameKeys(
      `${student.firstName} ${student.lastName}`,
      student.firstName,
      student.lastName,
    )) {
      const fathers = activeByName.get(key) ?? new Set<string>()
      if ([...fathers].some((other) => fatherNamesCompatible(other, father))) duplicates.add(key)
      fathers.add(father)
      activeByName.set(key, fathers)
    }
  }
  return duplicates.size
}

function unique(values: string[]) {
  if (new Set(values).size !== values.length)
    throw new SeedError('Duplicate identifiers or natural keys in seed plan')
}
const legacyCourseId = 'f496b5a5-6fd8-4c21-8c1b-7301e27b6f80'
export function validateSeed(raw: unknown): SeedPlan {
  const plan = schema.parse(raw)
  if (
    plan.groups.some((group) => !group.courseId) &&
    !plan.courses.some((course) => course.id === legacyCourseId)
  )
    plan.courses.push({ id: legacyCourseId, name: 'Imported roster', open: false })
  plan.groups = plan.groups.map((group) => ({
    ...group,
    courseId: group.courseId ?? legacyCourseId,
  }))
  if (plan.students.some((s) => (s.firstName + ' ' + s.lastName).trim().length > 200))
    throw new SeedError('Invalid student name length')
  for (const rows of [
    plan.teachers,
    plan.groups,
    plan.students,
    plan.courses,
    plan.enrollments,
    plan.events,
  ])
    unique(rows.map((row) => row.id))
  unique(plan.enrollments.map((e) => `${e.studentId}:${e.courseId}`))
  unique(
    plan.events
      .filter((e) => e.kind === 'attendance')
      .map((e) => `${e.studentId}:${e.enrollmentId ?? ''}:${e.date}`),
  )
  unique(
    plan.events.filter((e) => e.kind === 'memorization').map((e) => `${e.studentId}:${e.page}`),
  )
  const teachers = new Set(plan.teachers.map((x) => x.id))
  const groups = new Map(plan.groups.map((x) => [x.id, x]))
  const students = new Set(plan.students.map((x) => x.id))
  const courses = new Set(plan.courses.map((x) => x.id))
  const enrollments = new Map(plan.enrollments.map((x) => [x.id, x]))
  if (
    plan.groups.some(
      (x) =>
        (x.teacherId !== null && !teachers.has(x.teacherId)) ||
        !x.courseId ||
        !courses.has(x.courseId),
    ) ||
    plan.students.some((x) => x.groupId !== null && !groups.has(x.groupId)) ||
    plan.enrollments.some(
      (x) =>
        !students.has(x.studentId) ||
        !courses.has(x.courseId) ||
        (x.teacherId !== null && !teachers.has(x.teacherId)),
    ) ||
    plan.events.some(
      (x) =>
        !students.has(x.studentId) ||
        ((x.kind === 'memorization' || x.kind === 'manual_points') &&
          x.teacherId !== null &&
          !teachers.has(x.teacherId)) ||
        ('enrollmentId' in x &&
          x.enrollmentId !== null &&
          enrollments.get(x.enrollmentId)?.studentId !== x.studentId),
    )
  )
    throw new SeedError('Invalid seed references')
  for (const event of plan.events) {
    if (event.kind === 'note')
      payloadSchema.parse({
        kind: event.kind,
        studentId: event.studentId,
        date: event.date,
        text: event.text,
        tags: event.tags,
      })
    if (event.kind === 'attendance')
      payloadSchema.parse({
        kind: event.kind,
        studentId: event.studentId,
        ...(event.enrollmentId === null ? {} : { enrollmentId: event.enrollmentId }),
        date: event.date,
        status: event.status,
      })
  }
  return plan
}

const authorId = 'f496b5a5-6fd8-4c21-8c1b-7301e27b6f79'
export async function saveSeed(
  client: Client,
  plan: SeedPlan,
  mode: 'dry-run' | 'apply' | 'reset-dev' | 'append-points' | 'append-groups',
  allowDuplicates = false,
) {
  if (plan.teachers.some((teacher) => teacher.id === authorId))
    throw new SeedError('Reserved teacher identifier')
  const teachers = [...plan.teachers, { id: authorId, name: 'Historical import' }]
  await client.query('BEGIN')
  try {
    const schema = await client.query<{ migrated: boolean }>(
      "SELECT to_regprocedure('public.ashbal_backfill_roster_accounts()') IS NOT NULL AS migrated",
    )
    const rosterAccounts = schema.rows[0].migrated
    if (rosterAccounts)
      await client.query("SELECT pg_advisory_xact_lock(hashtextextended('auth-mutations', 0))")
    await client.query(
      'LOCK TABLE app_accounts, grade_sync_receipts, events, course_enrollments, students, groups, courses, teachers IN SHARE ROW EXCLUSIVE MODE',
    )
    const teacherNames = new Map(teachers.map((teacher) => [teacher.id, teacher.name]))
    const events = plan.events.map((e) => {
      const day = e.kind === 'memorization' ? e.memorizedOn : e.date
      const payload =
        e.kind === 'attendance'
          ? {
              kind: e.kind,
              studentId: e.studentId,
              ...(e.enrollmentId === null ? {} : { enrollmentId: e.enrollmentId }),
              date: e.date,
              status: e.status,
            }
          : e.kind === 'note'
            ? { kind: e.kind, studentId: e.studentId, date: e.date, text: e.text, tags: e.tags }
            : e.kind === 'memorization'
              ? { kind: e.kind, page: e.page, memorizedOn: e.memorizedOn }
              : e.kind === 'cst'
                ? { kind: e.kind, date: e.date, sabr: e.sabr, mark: e.mark }
                : { kind: e.kind, date: e.date, points: e.points, reason: e.reason }
      const teacherId =
        e.kind === 'memorization' || e.kind === 'manual_points'
          ? (e.teacherId ?? authorId)
          : authorId
      return {
        id: e.id,
        studentId: e.studentId,
        enrollmentId: 'enrollmentId' in e ? e.enrollmentId : null,
        teacherId,
        actor: teacherNames.get(teacherId) ?? 'Historical import',
        day,
        payload,
      }
    })
    if (mode === 'append-groups') {
      // Only unassigned historical groups may be appended; a later assignment stays authoritative.
      const groups = plan.groups.filter((group) => group.teacherId === null)
      const members = plan.students.filter((student) =>
        groups.some((group) => group.id === student.groupId && group.name === student.group),
      )
      await client.query(
        `INSERT INTO courses(id,name,open)
         SELECT id,name,open FROM jsonb_to_recordset($1::jsonb) AS x(id uuid,name text,open boolean)
         WHERE id = $2 ON CONFLICT(id) DO NOTHING`,
        [JSON.stringify(plan.courses), legacyCourseId],
      )
      const inserted = await client.query(
        `INSERT INTO groups(id,name,teacher_id,course_id)
         SELECT id,name,NULL,"courseId" FROM jsonb_to_recordset($1::jsonb) AS x(id uuid,name text,"courseId" uuid)
         ON CONFLICT(id) DO NOTHING`,
        [JSON.stringify(groups)],
      )
      const assigned = await client.query(
        `UPDATE students s SET group_id=x."groupId"
         FROM jsonb_to_recordset($1::jsonb) AS x(id uuid,"groupId" uuid,"group" text)
         JOIN groups g ON g.id=x."groupId" AND g.name=x."group" AND g.teacher_id IS NULL AND g.course_id=(SELECT (j->>'courseId')::uuid FROM jsonb_array_elements($2::jsonb) j WHERE (j->>'id')::uuid=g.id)
         WHERE s.id=x.id AND s.group_name=x."group" AND s.group_id IS NULL AND s.teacher_id IS NULL`,
        [JSON.stringify(members), JSON.stringify(groups)],
      )
      await client.query('COMMIT')
      return { inserted: inserted.rowCount ?? 0, assigned: assigned.rowCount ?? 0 }
    }
    if (mode === 'append-points') {
      const points = events.filter(
        (event) => event.payload.kind === 'cst' || event.payload.kind === 'manual_points',
      )
      const conflicts = await client.query<{ invalid: boolean }>(
        `SELECT EXISTS (
          SELECT 1 FROM jsonb_to_recordset($1::jsonb) AS x(id uuid,"studentId" uuid,"teacherId" uuid,"enrollmentId" uuid,actor text,day text,payload jsonb)
          LEFT JOIN students s ON s.id=x."studentId"
          LEFT JOIN teachers t ON t.id=x."teacherId"
          LEFT JOIN events e ON e.id=x.id
          WHERE s.id IS NULL OR t.id IS NULL OR (e.id IS NOT NULL AND (
            e.student_id IS DISTINCT FROM x."studentId" OR e.teacher_id IS DISTINCT FROM x."teacherId"
            OR e.enrollment_id IS DISTINCT FROM x."enrollmentId" OR e.actor IS DISTINCT FROM x.actor
            OR e.client_time IS DISTINCT FROM (x.day || 'T00:00:00Z')::timestamptz
            OR e.payload IS DISTINCT FROM x.payload))
        ) AS invalid`,
        [JSON.stringify(points)],
      )
      if (conflicts.rows[0].invalid)
        throw new SeedError('Points seed has missing relationships or conflicting events')
      const result = await client.query(
        `INSERT INTO events(id,teacher_id,student_id,enrollment_id,actor,client_time,payload)
         SELECT id,"teacherId","studentId","enrollmentId",actor,(day || 'T00:00:00Z')::timestamptz,payload
         FROM jsonb_to_recordset($1::jsonb) AS x(id uuid,"teacherId" uuid,"studentId" uuid,"enrollmentId" uuid,actor text,day text,payload jsonb)
         WHERE NOT EXISTS (SELECT 1 FROM events e WHERE e.id=x.id) ORDER BY day,id`,
        [JSON.stringify(points)],
      )
      await client.query('COMMIT')
      return { inserted: result.rowCount ?? 0 }
    }
    if (mode === 'reset-dev') {
      if (rosterAccounts) {
        await client.query(
          `SELECT public.ashbal_release_unused_roster_student(id, '') FROM students`,
        )
        await client.query(
          "UPDATE app_accounts SET student_id = NULL WHERE role <> 'student' AND student_id IS NOT NULL",
        )
      }
      await client.query("DELETE FROM app_accounts WHERE role = 'student'")
      for (const table of [
        'grade_sync_receipts',
        'events',
        'course_enrollments',
        'students',
        'groups',
        'courses',
      ])
        await client.query(`DELETE FROM ${table}`)
      await client.query(
        `DELETE FROM teachers t WHERE auth_user_id LIKE 'ashbal:workbook-seed:%'
         AND NOT EXISTS (SELECT 1 FROM app_accounts a WHERE a.teacher_id = t.id)`,
      )
    }
    const existing = await client.query<{ populated: boolean }>(
      'SELECT EXISTS (SELECT 1 FROM students UNION ALL SELECT 1 FROM groups UNION ALL SELECT 1 FROM courses UNION ALL SELECT 1 FROM course_enrollments UNION ALL SELECT 1 FROM events) AS populated',
    )
    if (existing.rows[0].populated) {
      const seedRows = {
        teachers,
        groups: plan.groups,
        students: plan.students,
        courses: plan.courses,
        course_enrollments: plan.enrollments,
        events: plan.events,
      }
      for (const [table, rows] of Object.entries(seedRows)) {
        if (!rows.length) continue
        const result = await client.query<{ count: number }>(
          `SELECT count(*)::int AS count FROM ${table} WHERE id = ANY($1::uuid[])`,
          [rows.map((row) => row.id)],
        )
        if (result.rows[0].count !== rows.length)
          throw new SeedError('Populated target permits only a complete no-op replay')
      }
      await client.query('ROLLBACK')
      return { inserted: 0 }
    }
    const duplicates = duplicateStudents(plan.students)
    if (duplicates && !allowDuplicates)
      throw new SeedError(
        `${duplicates} normalized names match multiple active students. Review the private seed and use --allow-duplicates to continue.`,
      )
    const teacherCollision = await client.query(
      `SELECT 1 FROM teachers WHERE id = ANY($1::uuid[])
       AND auth_user_id <> 'ashbal:workbook-seed:' || id::text LIMIT 1`,
      [teachers.map((row) => row.id)],
    )
    if (teacherCollision.rowCount) throw new SeedError('Seed teacher conflicts with a staff record')
    let inserted = 0
    async function insert(sql: string, rows: unknown[]) {
      if (!rows.length) return
      const result = await client.query(sql, [JSON.stringify(rows)])
      inserted += result.rowCount ?? 0
    }
    await insert(
      `INSERT INTO teachers(id,auth_user_id,name,active,access_mode,phone,email,notes) SELECT id, 'ashbal:workbook-seed:' || id::text, name, false, 'read_only',phone,email,notes FROM jsonb_to_recordset($1::jsonb) AS x(id uuid,name text,phone text,email text,notes text) ON CONFLICT(id) DO NOTHING`,
      teachers,
    )
    await insert(
      `INSERT INTO courses(id,name,open) SELECT id,name,open FROM jsonb_to_recordset($1::jsonb) AS x(id uuid,name text,open boolean) ON CONFLICT(id) DO NOTHING`,
      plan.courses,
    )
    await insert(
      `INSERT INTO groups(id,name,teacher_id,course_id) SELECT id,name,"teacherId","courseId" FROM jsonb_to_recordset($1::jsonb) AS x(id uuid,name text,"teacherId" uuid,"courseId" uuid) ON CONFLICT(id) DO NOTHING`,
      plan.groups,
    )
    const groupTeachers = new Map(plan.groups.map((row) => [row.id, row.teacherId]))
    const students = plan.students.map((s) => ({
      ...s,
      teacherId: s.groupId === null ? null : groupTeachers.get(s.groupId),
    }))
    await insert(
      `INSERT INTO students(id,name,first_name,last_name,group_name,group_id,teacher_id,active,whatsapp,location,birth_year,father_name) SELECT id,trim("firstName" || ' ' || "lastName"),"firstName","lastName","group","groupId","teacherId",active,whatsapp,location,"birthYear",NULLIF("fatherName", '') FROM jsonb_to_recordset($1::jsonb) AS x(id uuid,"firstName" text,"lastName" text,"group" text,"groupId" uuid,"teacherId" uuid,active boolean,whatsapp text,location text,"birthYear" int,"fatherName" text) ON CONFLICT(id) DO NOTHING`,
      students,
    )
    await insert(
      `INSERT INTO course_enrollments(id,student_id,course_id,teacher_id,level,active,handbook_received,practical,theory,notes) SELECT id,"studentId","courseId","teacherId",level,active,"handbookReceived",practical,theory,notes FROM jsonb_to_recordset($1::jsonb) AS x(id uuid,"studentId" uuid,"courseId" uuid,"teacherId" uuid,level text,active boolean,"handbookReceived" boolean,practical numeric,theory numeric,notes text) ON CONFLICT(id) DO NOTHING`,
      plan.enrollments,
    )
    if (events.length) {
      const result = await client.query(
        `INSERT INTO events(id,teacher_id,student_id,enrollment_id,actor,client_time,payload) SELECT id,"teacherId","studentId","enrollmentId",actor,(day || 'T00:00:00Z')::timestamptz,payload FROM jsonb_to_recordset($1::jsonb) AS x(id uuid,"teacherId" uuid,"studentId" uuid,"enrollmentId" uuid,actor text,day text,payload jsonb) ORDER BY day,id ON CONFLICT(id) DO NOTHING`,
        [JSON.stringify(events)],
      )
      inserted += result.rowCount ?? 0
    }
    if (rosterAccounts) {
      await client.query(
        'SELECT public.ashbal_provision_roster_teacher(id) FROM unnest($1::uuid[]) AS roster(id)',
        [plan.teachers.map((teacher) => teacher.id)],
      )
      await client.query(
        'SELECT public.ashbal_provision_roster_student(id) FROM unnest($1::uuid[]) AS roster(id)',
        [plan.students.map((student) => student.id)],
      )
    }
    await client.query(mode === 'dry-run' ? 'ROLLBACK' : 'COMMIT')
    return { inserted }
  } catch (error) {
    await client.query('ROLLBACK')
    throw error
  }
}

async function main() {
  const [mode, path, ...extra] = process.argv.slice(2)
  if (
    !mode ||
    !['validate', 'dry-run', 'apply', 'reset-dev', 'append-points', 'append-groups'].includes(
      mode,
    ) ||
    !path ||
    (extra.length > 0 && (extra.length !== 1 || extra[0] !== '--allow-duplicates'))
  )
    throw new SeedError(
      'Usage: seed-workbooks <validate|dry-run|apply|reset-dev|append-points|append-groups> <file> [--allow-duplicates]',
    )
  const plan = validateSeed(JSON.parse(await readFile(path, 'utf8')))
  if (mode === 'validate') {
    console.log('Seed plan valid')
    const duplicates = duplicateStudents(plan.students)
    if (duplicates) console.log(`${duplicates} normalized names match multiple active students`)
    return
  }
  let connectionString = process.env.DATABASE_URL_UNPOOLED
  if (mode === 'reset-dev' || mode === 'append-points' || mode === 'append-groups') {
    const settings = await readFile('.local/ashbal-dev.env', 'utf8')
    const password = /^ASHBAL_DEV_DB_PASSWORD=([a-f0-9]{64})\r?$/m.exec(settings)?.[1]
    if (!password) throw new SeedError('Local development database settings unavailable')
    connectionString = `postgres://ashbal:${password}@127.0.0.1:55432/ashbal`
  }
  if (!connectionString) throw new SeedError('Set DATABASE_URL_UNPOOLED for the intended target')
  const client = new Client({ connectionString })
  try {
    await client.connect()
    if (
      mode !== 'dry-run' &&
      mode !== 'apply' &&
      mode !== 'reset-dev' &&
      mode !== 'append-points' &&
      mode !== 'append-groups'
    )
      throw new SeedError('Invalid mode')
    const result = await saveSeed(client, plan, mode, extra.includes('--allow-duplicates'))
    console.log(
      `${mode} complete: ${result.inserted} rows inserted${result.assigned === undefined ? '' : `, ${result.assigned} students assigned`}`,
    )
  } finally {
    await client.end()
  }
}
if (import.meta.main)
  main().catch((error: unknown) => {
    if (error instanceof SeedError) console.error(error.message)
    else if (error instanceof z.ZodError)
      console.error(
        `Seed plan has an invalid field at ${error.issues[0]?.path.join('.') || 'root'}`,
      )
    else console.error('Seed command failed. Check the private input file and database connection.')
    process.exitCode = 1
  })
