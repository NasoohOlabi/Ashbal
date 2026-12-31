import { createHash, randomUUID } from 'node:crypto'
import { link, open, readFile, unlink } from 'node:fs/promises'
import { resolve, relative, isAbsolute } from 'node:path'
import { Pool, type PoolClient } from 'pg'
import { z } from 'zod'

// Provider sessions and signing keys deliberately stay on the old host.
const baseTables = [
  {
    name: 'neon_auth.user',
    columns: ['id', 'name', 'email', 'emailVerified', 'image', 'createdAt', 'updatedAt'],
  },
  {
    name: 'neon_auth.account',
    columns: ['id', 'accountId', 'providerId', 'userId', 'password', 'createdAt', 'updatedAt'],
  },
  {
    name: 'public.teachers',
    columns: ['id', 'auth_user_id', 'name', 'active', 'access_mode', 'expires_at'],
  },
  { name: 'public.students', columns: ['id', 'name', 'teacher_id', 'group_name', 'active'] },
  {
    name: 'public.app_accounts',
    columns: ['auth_user_id', 'role', 'teacher_id', 'student_id', 'active', 'expires_at'],
  },
  {
    name: 'public.events',
    columns: [
      'id',
      'sequence',
      'teacher_id',
      'student_id',
      'actor',
      'client_time',
      'received_at',
      'payload',
    ],
  },
] as const
const courseTables = [
  { name: 'public.courses', columns: ['id', 'name'] },
  {
    name: 'public.course_enrollments',
    columns: ['id', 'course_id', 'student_id', 'level', 'practical', 'theory'],
  },
] as const
const rosterGroupTable = {
  name: 'public.groups',
  columns: ['id', 'name', 'teacher_id', 'course_id'],
} as const
const invitationColumns = [
  'invitation_request_id',
  'invitation_username',
  'invitation_phone',
  'invitation_birth_date',
  'invitation_requires_setup',
] as const
const gradeReceiptTable = {
  name: 'public.grade_sync_receipts',
  columns: ['request_id', 'fingerprint'],
} as const
const studentFlagTable = {
  name: 'public.student_flags',
  columns: ['flag', 'student_id'],
} as const
const materialReceiptColumns = ['folder_received_on', 'quran_juz_received_on']
const contactPhoneColumns = [
  'personal_phone',
  'father_phone',
  'mother_phone',
  'other_phone',
  'other_phone_label',
]
const qrColumns = ['qr_token', 'qr_revision', 'qr_rotation_id', 'qr_rotation_previous']
const maxEventSequence = 9223372036854775807n
const importedRosterCourse = 'f496b5a5-6fd8-4c21-8c1b-7301e27b6f80'
type Version = Backup['version']
function tablesFor(version: Version) {
  if (version >= 22) {
    const [users, credentials, teachers, students, grants, events] = baseTables
    return [
      users,
      credentials,
      teachers,
      courseTables[0],
      rosterGroupTable,
      students,
      grants,
      courseTables[1],
      events,
      gradeReceiptTable,
      studentFlagTable,
    ]
  }
  if (version < 3) return [...baseTables]
  return [
    ...baseTables.slice(0, -1),
    ...courseTables,
    baseTables[baseTables.length - 1],
    ...(version >= 14 ? [gradeReceiptTable] : []),
    ...(version >= 20 ? [studentFlagTable] : []),
  ]
}
function columnsFor(
  table: ReturnType<typeof tablesFor>[number],
  version: Version,
): readonly string[] {
  const editColumns = version >= 15 ? ['edit_time', 'edit_id'] : []
  if (table.name === 'public.app_accounts' && version >= 12)
    return [
      ...table.columns,
      ...invitationColumns,
      ...(version >= 13 ? ['verified_phone'] : []),
      ...(version >= 23 ? ['roster_provisioned'] : []),
      ...(version >= 25 ? ['roster_sign_in_phone'] : []),
    ]
  const photoColumns = version >= 28 ? ['roster_photo'] : []
  if (table.name === 'public.teachers' && version >= 23)
    return [...table.columns, 'phone', 'email', 'notes', 'archived_at', ...photoColumns]
  if (table.name === 'public.students' && version >= 2)
    return [
      ...table.columns,
      'first_name',
      'last_name',
      ...(version >= 6 ? ['whatsapp', 'location', 'birth_year'] : []),
      ...editColumns,
      ...(version >= 18 ? qrColumns : []),
      ...(version >= 19 ? ['father_name'] : []),
      ...(version >= 21 ? ['deleted_at'] : []),
      ...(version >= 22 ? ['group_id'] : []),
      ...(version >= 24 ? contactPhoneColumns : []),
      ...(version >= 29 ? ['unspecified_phone'] : []),
      ...photoColumns,
    ]
  if (table.name === 'public.courses' && version >= 5)
    return [
      ...table.columns,
      'open',
      ...(version >= 7 ? ['attendance_minimum', 'practical_minimum', 'theory_minimum'] : []),
      ...editColumns,
      ...(version >= 17 ? ['requires_enrollment'] : []),
      ...(version >= 27 ? ['points_enabled'] : []),
      ...(version >= 30 ? ['visible_to_parents'] : []),
    ]
  if (table.name === 'public.course_enrollments' && version >= 4)
    return [
      ...table.columns,
      'active',
      ...(version >= 6 ? ['handbook_received'] : []),
      ...(version >= 9 ? ['notes'] : []),
      ...(version >= 10 ? ['grade_decisions'] : []),
      ...(version >= 11 ? ['teacher_id'] : []),
      ...(version >= 16 ? materialReceiptColumns : []),
      ...(version >= 26 ? ['group_id'] : []),
      ...editColumns,
    ]
  if (table.name === 'public.events' && version >= 3)
    return [...table.columns, 'enrollment_id', ...(version >= 15 ? ['edit_time'] : [])]
  return table.columns
}
const rowSchema = z.record(z.string(), z.json())
const backupSchema = z.strictObject({
  version: z.union([
    z.literal(1),
    z.literal(2),
    z.literal(3),
    z.literal(4),
    z.literal(5),
    z.literal(6),
    z.literal(7),
    z.literal(8),
    z.literal(9),
    z.literal(10),
    z.literal(11),
    z.literal(12),
    z.literal(13),
    z.literal(14),
    z.literal(15),
    z.literal(16),
    z.literal(17),
    z.literal(18),
    z.literal(19),
    z.literal(20),
    z.literal(21),
    z.literal(22),
    z.literal(23),
    z.literal(24),
    z.literal(25),
    z.literal(26),
    z.literal(27),
    z.literal(28),
    z.literal(29),
    z.literal(30),
  ]),
  createdAt: z.iso.datetime(),
  tables: z.array(z.strictObject({ name: z.string(), rows: z.array(rowSchema) })),
})
type Backup = z.infer<typeof backupSchema>
const quote = (name: string) => '"' + name.replaceAll('"', '""') + '"'
const sqlTable = (name: string) => name.split('.').map(quote).join('.')
function privateFile(path: string) {
  const result = resolve(path)
  const part = relative(resolve('.local'), result)
  if (!part || part.startsWith('..') || isAbsolute(part))
    throw new Error('Backup must be inside ignored .local/')
  return result
}
async function publishBackup(file: string, content: string) {
  const pending = `${file}.${randomUUID()}.partial`
  const output = await open(pending, 'wx', 0o600)
  try {
    try {
      await output.writeFile(content)
      await output.sync()
    } finally {
      await output.close()
    }
    // Link the complete sibling file into place without replacing an earlier backup.
    await link(pending, file)
  } finally {
    await unlink(pending)
  }
}
function canonical(value: unknown): string {
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']'
  if (value !== null && typeof value === 'object')
    return (
      '{' +
      Object.entries(value)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([key, item]) => JSON.stringify(key) + ':' + canonical(item))
        .join(',') +
      '}'
    )
  return JSON.stringify(value)
}
function digest(rows: Backup['tables'][number]['rows']) {
  return createHash('sha256').update(rows.map(canonical).sort().join('\n')).digest('hex')
}
async function snapshot(db: PoolClient, version: Version): Promise<Backup> {
  const data: Backup = {
    version,
    createdAt: new Date().toISOString(),
    tables: [],
  }
  const packedColumn = await db.query(`SELECT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'events' AND column_name = 'payload_packed'
  ) AS present`)
  const packed = z.object({ present: z.boolean() }).parse(packedColumn.rows[0]).present
  for (const table of tablesFor(version)) {
    const columns = columnsFor(table, version).map((column) =>
      (table.name === 'public.events' && column === 'sequence') ||
      (version >= 22 &&
        table.name === 'public.course_enrollments' &&
        ['practical', 'theory'].includes(column)) ||
      (table.name === 'public.students' && ['qr_revision', 'qr_rotation_previous'].includes(column))
        ? quote(column) + '::text AS ' + quote(column)
        : table.name === 'public.events' && column === 'payload' && packed
          ? 'wartaq_event_payload(payload, payload_packed, student_id, enrollment_id) AS payload'
          : quote(column),
    )
    const result = await db.query(
      `SELECT row_to_json(item) AS row FROM (SELECT ${columns.join(',')} FROM ${sqlTable(table.name)}) item`,
    )
    data.tables.push({
      name: table.name,
      rows: z
        .array(z.object({ row: rowSchema }))
        .parse(result.rows)
        .map((entry) => entry.row),
    })
  }
  return data
}
function validateBackup(backup: Backup) {
  const tables = tablesFor(backup.version)
  if (backup.tables.length !== tables.length) throw new Error('Unexpected backup tables')
  for (const [index, table] of tables.entries()) {
    const saved = backup.tables[index]
    if (
      !saved ||
      saved.name !== table.name ||
      saved.rows.some((row) => {
        const columns = Object.keys(row).sort()
        const expected = columnsFor(table, backup.version)
        return canonical(columns) !== canonical([...expected].sort())
      })
    )
      throw new Error('Unexpected backup columns')
  }
  if (backup.version >= 22) {
    const decimal = z
      .string()
      .regex(/^\d+(?:\.\d+)?$/)
      .nullable()
    const grades = z.object({ practical: decimal, theory: decimal })
    for (const row of backup.tables.find((table) => table.name === 'public.course_enrollments')
      ?.rows ?? [])
      grades.parse(row)
  }
  if (backup.version >= 23) {
    const rosterGrant = z.object({
      roster_provisioned: z.boolean(),
      ...(backup.version >= 25 ? { roster_sign_in_phone: z.string().nullable() } : {}),
    })
    for (const row of backup.tables.find((table) => table.name === 'public.app_accounts')?.rows ??
      [])
      rosterGrant.parse(row)
  }
  for (const row of backup.tables.find((table) => table.name === 'public.events')?.rows ?? []) {
    const sequence = row.sequence
    if (typeof sequence === 'number' && Number.isSafeInteger(sequence) && sequence > 0)
      row.sequence = String(sequence)
    else if (
      typeof sequence !== 'string' ||
      !/^[1-9]\d*$/.test(sequence) ||
      BigInt(sequence) > maxEventSequence
    )
      throw new Error('Invalid event sequence in backup')
  }
  if (
    backup.version < 8 &&
    backup.tables
      .find((table) => table.name === 'public.students')
      ?.rows.some((row) => row.teacher_id === null)
  )
    throw new Error('Unassigned students require backup version 8')
  const accounts = backup.tables.find((table) => table.name === 'neon_auth.account')
  if (
    accounts?.rows.some(
      (row) =>
        row.providerId !== 'credential' ||
        (backup.version >= 23 && row.password === null
          ? row.accountId !== row.userId
          : typeof row.password !== 'string' || !/^[a-f0-9]+:[a-f0-9]+$/.test(row.password)),
    )
  )
    throw new Error('Unsupported credential provider or hash; migration stopped')
}
async function schemaVersion(db: PoolClient): Promise<Version> {
  const rosterSchema = await db.query(
    `SELECT
    EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public'
      AND table_name = 'students' AND column_name = 'unspecified_phone'
      AND is_nullable = 'YES' AND data_type = 'text') AS unspecified,
    EXISTS(SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'courses' AND column_name = 'visible_to_parents') AS parent_visibility,
    (SELECT count(*)::int FROM information_schema.columns WHERE table_schema = 'public'
      AND table_name = 'students' AND column_name = ANY($1::text[])) AS contacts,
    (SELECT count(*)::int FROM information_schema.columns WHERE table_schema = 'public'
      AND table_name = 'students' AND column_name = ANY($1::text[]) AND is_nullable = 'YES'
      AND data_type = 'text') AS contact_fields,
    EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public'
      AND table_name = 'app_accounts' AND column_name = 'roster_provisioned') AS marker,
    to_regprocedure('public.ashbal_backfill_roster_accounts()') IS NOT NULL AS backfill,
    EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public'
      AND table_name = 'app_accounts' AND column_name = 'roster_sign_in_phone') AS phones,
    to_regprocedure('public.ashbal_refresh_roster_sign_in(text[])') IS NOT NULL AS refresh`,
    [contactPhoneColumns],
  )
  const roster = z
    .object({
      marker: z.boolean(),
      backfill: z.boolean(),
      phones: z.boolean(),
      refresh: z.boolean(),
      contacts: z.number(),
      unspecified: z.boolean(),
      parent_visibility: z.boolean(),
      contact_fields: z.number(),
    })
    .parse(rosterSchema.rows[0])
  if (roster.marker !== roster.backfill) throw new Error('Incomplete roster account migration')
  if (roster.phones !== roster.refresh || (roster.phones && !roster.contacts))
    throw new Error('Incomplete roster sign-in migration')
  if (roster.contacts && (!roster.marker || roster.contact_fields !== contactPhoneColumns.length))
    throw new Error('Incomplete student phone migration')
  const editSchema = await db.query(
    `SELECT count(*)::int AS count FROM information_schema.columns WHERE table_schema = 'public'
     AND ((table_name IN ('students', 'courses', 'course_enrollments') AND column_name IN ('edit_time', 'edit_id', 'edit_xid'))
       OR (table_name = 'events' AND column_name = 'edit_time'))`,
  )
  const editColumnCount = z
    .object({ count: z.union([z.literal(0), z.literal(10)]) })
    .parse(editSchema.rows[0]).count
  const result = await db.query(
    `SELECT
    (SELECT count(*)::int FROM information_schema.columns WHERE table_schema='public' AND table_name='students' AND column_name = ANY($3::text[])) AS qr_columns,
    (SELECT count(*)::int FROM information_schema.columns WHERE table_schema='public' AND table_name='students' AND ((column_name='qr_token' AND data_type='text' AND is_nullable='YES') OR (column_name='qr_revision' AND data_type='bigint' AND is_nullable='NO' AND column_default='0') OR (column_name='qr_rotation_id' AND data_type='uuid' AND is_nullable='YES') OR (column_name='qr_rotation_previous' AND data_type='bigint' AND is_nullable='YES'))) AS qr_fields,
    (SELECT count(*)::int FROM information_schema.columns WHERE table_schema='public' AND table_name='students' AND column_name = 'father_name') AS father_name_column,
    (SELECT count(*)::int FROM information_schema.columns WHERE table_schema='public' AND table_name='students' AND column_name = 'father_name' AND data_type='text' AND is_nullable='YES' AND column_default IS NULL) AS father_name_field,
    to_regclass('public.student_flags') IS NOT NULL AS student_flags,
    (SELECT count(*)::int FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'student_flags') AS student_flag_columns,
    (SELECT count(*)::int FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'student_flags' AND is_nullable = 'NO' AND column_default IS NULL AND ((column_name = 'flag' AND data_type = 'text') OR (column_name = 'student_id' AND data_type = 'uuid'))) AS student_flag_fields,
    (SELECT count(*)::int FROM information_schema.columns WHERE table_schema='public' AND table_name='students' AND column_name = 'deleted_at') AS student_trash_column,
    (SELECT count(*)::int FROM information_schema.columns WHERE table_schema='public' AND table_name='students' AND column_name = 'deleted_at' AND data_type = 'timestamp with time zone' AND is_nullable = 'YES' AND column_default IS NULL) AS student_trash_field,
    to_regclass('public.grade_sync_receipts') IS NOT NULL AS grade_receipts,
    (SELECT count(*)::int FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'grade_sync_receipts') AS grade_receipt_columns,
    (SELECT count(*)::int FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'grade_sync_receipts' AND is_nullable = 'NO' AND ((column_name = 'request_id' AND data_type = 'uuid') OR (column_name = 'fingerprint' AND data_type = 'text'))) AS grade_receipt_fields,
    (SELECT count(*)::int FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'app_accounts' AND column_name = 'verified_phone' AND data_type = 'text' AND is_nullable = 'YES') AS verified_phone,
    (SELECT count(*)::int FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'app_accounts' AND column_name = ANY($1::text[])) AS invitation_columns,
    (SELECT count(*)::int FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'app_accounts' AND (
      (is_nullable = 'YES' AND ((column_name = 'invitation_request_id' AND data_type = 'uuid')
       OR (column_name IN ('invitation_username', 'invitation_phone') AND data_type = 'text')
       OR (column_name = 'invitation_birth_date' AND data_type = 'date')))
      OR (column_name = 'invitation_requires_setup' AND data_type = 'boolean' AND is_nullable = 'NO' AND column_default = 'false')
    )) AS invitation_fields,
    (SELECT count(*)::int FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'course_enrollments' AND column_name = ANY($2::text[])) AS material_columns,
    (SELECT count(*)::int FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'course_enrollments' AND column_name = ANY($2::text[]) AND data_type = 'date' AND is_nullable = 'YES' AND column_default IS NULL) AS material_dates,
    (SELECT count(*)::int FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'course_enrollments' AND column_name = 'teacher_id') AS teacher_column,
    (SELECT count(*)::int FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'course_enrollments' AND column_name = 'teacher_id' AND data_type = 'uuid' AND is_nullable = 'YES') AS enrollment_teacher,
    (SELECT count(*)::int FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'course_enrollments' AND column_name = 'grade_decisions' AND data_type = 'jsonb' AND is_nullable = 'NO' AND column_default = '''[]''::jsonb') AS decisions,
    (SELECT count(*)::int FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'course_enrollments' AND column_name = 'grade_decisions') AS decisions_column,
    (SELECT count(*)::int FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'course_enrollments' AND column_name = 'notes' AND data_type = 'text' AND is_nullable = 'NO' AND column_default = '''''::text') AS notes,
    (SELECT count(*)::int FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'course_enrollments' AND column_name = 'notes') AS notes_column,
    (SELECT count(*)::int FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'students' AND column_name = 'teacher_id' AND is_nullable = 'YES') AS unassigned,
    (SELECT count(*)::int FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'students' AND column_name IN ('first_name', 'last_name')) AS names,
    (SELECT count(*)::int FROM information_schema.tables WHERE table_schema = 'public' AND table_name IN ('courses', 'course_enrollments')) AS courses,
    (SELECT count(*)::int FROM information_schema.columns WHERE table_schema = 'public' AND ((table_name = 'courses' AND column_name IN ('id', 'name')) OR (table_name = 'course_enrollments' AND column_name IN ('id', 'course_id', 'student_id', 'level', 'practical', 'theory')))) AS course_columns,
    (SELECT count(*)::int FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'events' AND column_name = 'enrollment_id') AS enrollment,
    (SELECT count(*)::int FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'course_enrollments' AND column_name = 'active' AND data_type = 'boolean' AND is_nullable = 'NO' AND column_default = 'true') AS membership,
    (SELECT count(*)::int FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'course_enrollments' AND column_name = 'active') AS membership_column,
    (SELECT count(*)::int FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'courses' AND column_name = 'open' AND data_type = 'boolean' AND is_nullable = 'NO' AND column_default = 'true') AS course_open,
    (SELECT count(*)::int FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'courses' AND column_name = 'open') AS course_open_column,
    (SELECT count(*)::int FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'courses' AND column_name = 'requires_enrollment' AND data_type = 'boolean' AND is_nullable = 'NO' AND column_default = 'true') AS enrollment_mode,
    (SELECT count(*)::int FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'courses' AND column_name = 'requires_enrollment') AS enrollment_mode_column,
    (SELECT count(*)::int FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'courses' AND column_name = 'points_enabled' AND data_type = 'boolean' AND is_nullable = 'NO' AND column_default = 'true') AS points_visibility,
    (SELECT count(*)::int FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'courses' AND column_name = 'points_enabled') AS points_visibility_column,
    (SELECT count(*)::int FROM information_schema.columns WHERE table_schema = 'public' AND table_name IN ('teachers','students') AND column_name = 'roster_photo') AS photo_columns,
    (SELECT count(*)::int FROM information_schema.columns WHERE table_schema = 'public' AND table_name IN ('teachers','students') AND column_name = 'roster_photo' AND data_type = 'text' AND is_nullable = 'YES' AND column_default IS NULL) AS photo_fields,
    (SELECT count(*)::int FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'students' AND ((column_name IN ('whatsapp', 'location') AND data_type = 'text' AND is_nullable = 'YES') OR (column_name = 'birth_year' AND data_type = 'integer' AND is_nullable = 'YES'))) AS profile,
    (SELECT count(*)::int FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'students' AND column_name IN ('whatsapp', 'location', 'birth_year')) AS profile_columns,
    (SELECT count(*)::int FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'course_enrollments' AND column_name = 'handbook_received' AND data_type = 'boolean' AND is_nullable = 'NO' AND column_default = 'false') AS handbook,
    (SELECT count(*)::int FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'course_enrollments' AND column_name = 'handbook_received') AS handbook_column,
    (SELECT count(*)::int FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'courses' AND column_name IN ('attendance_minimum', 'practical_minimum', 'theory_minimum') AND data_type = 'double precision' AND is_nullable = 'NO') AS grading,
    (SELECT count(*)::int FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'courses' AND column_name IN ('attendance_minimum', 'practical_minimum', 'theory_minimum')) AS grading_columns`,
    [invitationColumns, materialReceiptColumns, qrColumns],
  )
  const {
    qr_columns,
    qr_fields,
    father_name_column,
    father_name_field,
    student_flags,
    student_flag_columns,
    student_flag_fields,
    student_trash_column,
    student_trash_field,
    grade_receipts,
    grade_receipt_columns,
    grade_receipt_fields,
    verified_phone,
    invitation_columns,
    invitation_fields,
    material_columns,
    material_dates,
    teacher_column,
    enrollment_teacher,
    decisions,
    decisions_column,
    notes,
    notes_column,
    unassigned,
    names,
    courses,
    enrollment,
    course_columns,
    membership,
    membership_column,
    course_open,
    course_open_column,
    enrollment_mode,
    enrollment_mode_column,
    points_visibility,
    points_visibility_column,
    photo_columns,
    photo_fields,
    profile,
    profile_columns,
    handbook,
    handbook_column,
    grading,
    grading_columns,
  } = z
    .object({
      qr_columns: z.number(),
      qr_fields: z.number(),
      father_name_column: z.number(),
      father_name_field: z.number(),
      student_flags: z.boolean(),
      student_flag_columns: z.number(),
      student_flag_fields: z.number(),
      student_trash_column: z.number(),
      student_trash_field: z.number(),
      grade_receipts: z.boolean(),
      grade_receipt_columns: z.number(),
      grade_receipt_fields: z.number(),
      verified_phone: z.number(),
      invitation_columns: z.number(),
      invitation_fields: z.number(),
      material_columns: z.number(),
      material_dates: z.number(),
      teacher_column: z.number(),
      enrollment_teacher: z.number(),
      decisions: z.number(),
      decisions_column: z.number(),
      notes: z.number(),
      notes_column: z.number(),
      unassigned: z.number(),
      names: z.number(),
      courses: z.number(),
      enrollment: z.number(),
      course_columns: z.number(),
      membership: z.number(),
      membership_column: z.number(),
      course_open: z.number(),
      course_open_column: z.number(),
      enrollment_mode: z.number(),
      enrollment_mode_column: z.number(),
      points_visibility: z.number(),
      points_visibility_column: z.number(),
      photo_columns: z.number(),
      photo_fields: z.number(),
      profile: z.number(),
      profile_columns: z.number(),
      handbook: z.number(),
      handbook_column: z.number(),
      grading: z.number(),
      grading_columns: z.number(),
    })
    .parse(result.rows[0])
  if (
    (names !== 0 && names !== 2) ||
    !(
      (courses === 0 && enrollment === 0 && course_columns === 0) ||
      (courses === 2 && enrollment === 1 && course_columns === 8)
    )
  )
    throw new Error('Incomplete application migration')
  if (
    profile !== profile_columns ||
    handbook !== handbook_column ||
    !((profile === 0 && handbook === 0) || (profile === 3 && handbook === 1 && course_open === 1))
  )
    throw new Error('Incomplete application migration')
  if (grading !== grading_columns || ![0, 3].includes(grading) || (grading && profile !== 3))
    throw new Error('Incomplete application migration')
  if (course_open !== course_open_column || (course_open && !membership))
    throw new Error('Incomplete application migration')
  if (membership !== membership_column) throw new Error('Incomplete application migration')
  if (membership && courses !== 2) throw new Error('Incomplete application migration')
  if (decisions !== decisions_column || (decisions && !notes))
    throw new Error('Incomplete application migration')
  if (notes !== notes_column || (notes && !unassigned))
    throw new Error('Incomplete application migration')
  if (unassigned && grading !== 3) throw new Error('Incomplete application migration')
  if (courses === 2 && names !== 2)
    throw new Error('Student name migration required for course backup')
  if (enrollment_teacher !== teacher_column || (enrollment_teacher && !decisions))
    throw new Error('Incomplete enrollment teacher migration')
  if (
    grade_receipts &&
    (grade_receipt_columns !== gradeReceiptTable.columns.length ||
      grade_receipt_fields !== gradeReceiptTable.columns.length ||
      !verified_phone ||
      !invitation_columns)
  )
    throw new Error('Incomplete grade receipt migration')
  if (
    material_columns &&
    (material_dates !== materialReceiptColumns.length || !grade_receipts || !editColumnCount)
  )
    throw new Error('Incomplete material receipt migration')
  if (enrollment_mode !== enrollment_mode_column || (enrollment_mode && !material_dates))
    throw new Error('Incomplete course enrollment mode migration')
  if (
    points_visibility !== points_visibility_column ||
    (points_visibility &&
      !(roster.contacts && roster.phones && student_trash_column && invitation_columns))
  )
    throw new Error('Incomplete course points visibility migration')
  if (roster.parent_visibility && (!photo_columns || !roster.unspecified))
    throw new Error('Incomplete parent visibility migration')
  if (photo_columns && (photo_fields !== 2 || !points_visibility))
    throw new Error('Incomplete roster photo migration')
  if (
    qr_columns !== qr_fields ||
    ![0, qrColumns.length].includes(qr_columns) ||
    (qr_columns && !enrollment_mode)
  )
    throw new Error('Incomplete QR identity migration')
  if (father_name_column !== father_name_field || (father_name_column && !qr_columns))
    throw new Error('Incomplete student father name migration')
  if (
    student_flags &&
    (student_flag_columns !== studentFlagTable.columns.length ||
      student_flag_fields !== studentFlagTable.columns.length ||
      !father_name_column)
  )
    throw new Error('Incomplete student flag migration')
  if (student_trash_column !== student_trash_field || (student_trash_column && !student_flags))
    throw new Error('Incomplete student trash migration')
  if (invitation_columns > 0) {
    if (!enrollment_teacher || invitation_fields !== invitationColumns.length)
      throw new Error('Incomplete account invitation migration')
    if (student_trash_column) {
      const groups = await hasCourseOwnedGroups(db)
      if (roster.marker && !groups) throw new Error('Incomplete roster accounts schema')
      if (roster.contacts && roster.phones) {
        const column = await db.query(
          "SELECT data_type, is_nullable FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'course_enrollments' AND column_name = 'group_id'",
        )
        if (!column.rowCount) {
          if (points_visibility) throw new Error('Incomplete course points visibility migration')
          return 25
        }
        z.object({ data_type: z.literal('uuid'), is_nullable: z.literal('YES') }).parse(
          column.rows[0],
        )
        if (roster.parent_visibility) return 30
        if (photo_columns) return roster.unspecified ? 29 : 28
        return points_visibility ? 27 : 26
      }
      if (roster.contacts) return 24
      return groups ? (roster.marker ? 23 : 22) : 21
    }
    if (student_flags) return 20
    if (father_name_column) return 19
    if (qr_columns) return 18
    if (enrollment_mode) return 17
    if (material_dates) return 16
    return grade_receipts ? (editColumnCount ? 15 : 14) : verified_phone ? 13 : 12
  }
  if (enrollment_teacher) return 11
  return courses === 2
    ? membership
      ? course_open
        ? profile === 3
          ? grading === 3
            ? unassigned
              ? notes
                ? decisions
                  ? 10
                  : 9
                : 8
              : 7
            : 6
          : 5
        : 4
      : 3
    : names === 2
      ? 2
      : 1
}
async function hasCourseOwnedGroups(db: PoolClient) {
  const result = await db.query(
    `SELECT to_regclass('public.groups') IS NOT NULL AS groups,
      count(*) FILTER (WHERE table_name = 'groups')::int AS group_columns,
      count(*) FILTER (WHERE table_name = 'groups' AND (
        (column_name IN ('id', 'course_id') AND data_type = 'uuid' AND is_nullable = 'NO') OR
        (column_name = 'teacher_id' AND data_type = 'uuid' AND is_nullable = 'YES') OR
        (column_name = 'name' AND data_type = 'text' AND is_nullable = 'NO')))::int AS group_fields,
      count(*) FILTER (WHERE table_name = 'students')::int AS student_group_columns,
      count(*) FILTER (WHERE table_name = 'students' AND data_type = 'uuid' AND is_nullable = 'YES')::int AS student_group_fields
    FROM information_schema.columns WHERE table_schema = 'public'
      AND (table_name = 'groups' OR (table_name = 'students' AND column_name = 'group_id'))`,
  )
  const grouping = z
    .object({
      groups: z.boolean(),
      group_columns: z.number(),
      group_fields: z.number(),
      student_group_columns: z.number(),
      student_group_fields: z.number(),
    })
    .parse(result.rows[0])
  if (
    (grouping.groups || grouping.student_group_columns) &&
    (!grouping.groups ||
      grouping.group_columns !== rosterGroupTable.columns.length ||
      grouping.group_fields !== rosterGroupTable.columns.length ||
      grouping.student_group_fields !== 1)
  )
    throw new Error('Incomplete roster group migration')
  return grouping.groups
}
async function main() {
  const [command, path] = process.argv.slice(2)
  if (!path || !['export', 'import', 'compare'].includes(command ?? ''))
    throw new Error(
      'Usage: bun x --no-install tsx scripts/railway-transfer.ts export|import|compare .local/backup.json',
    )
  const file = privateFile(path)
  const connectionString =
    command === 'export'
      ? process.env.DATABASE_URL_UNPOOLED
      : process.env.MIGRATION_TARGET_DATABASE_URL
  if (!connectionString) throw new Error('Explicit source or target database URL required')
  const pool = new Pool({
    connectionString,
    max: 1,
    connectionTimeoutMillis: 15000,
    statement_timeout: 30000,
  })
  const db = await pool.connect()
  let exported: string | undefined
  let report: string
  try {
    await db.query(
      command === 'import' ? 'BEGIN' : 'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY',
    )
    if (command === 'export') {
      const banned = await db.query(
        `SELECT count(*)::int AS count FROM neon_auth."user" u WHERE COALESCE((to_jsonb(u)->>'banned')::boolean, false)`,
      )
      if (z.object({ count: z.literal(0) }).safeParse(banned.rows[0]).success === false)
        throw new Error('Banned identities need explicit migration handling')
      const backup = await snapshot(db, await schemaVersion(db))
      validateBackup(backup)
      exported = JSON.stringify(backup)
      report = JSON.stringify({
        exported: backup.tables.map((table) => ({ table: table.name, rows: table.rows.length })),
      })
    } else {
      const backup = backupSchema.parse(JSON.parse(await readFile(file, 'utf8')))
      validateBackup(backup)
      const targetVersion = await schemaVersion(db)
      if (targetVersion < backup.version) throw new Error('Target schema is older than backup')
      const targetTables = tablesFor(targetVersion)
      const needsLegacyGroups = command === 'import' && targetVersion >= 22 && backup.version < 22
      const versionedTables = ['students', 'courses', 'course_enrollments']
      if (command === 'import') {
        await db.query("SELECT pg_advisory_xact_lock(hashtextextended('railway-transfer', 0))")
        await db.query(
          `LOCK TABLE ${targetTables.map((table) => sqlTable(table.name)).join(',')} IN ACCESS EXCLUSIVE MODE`,
        )
        for (const table of targetTables) {
          const result = await db.query(
            `SELECT count(*)::int AS count FROM ${sqlTable(table.name)}`,
          )
          if (!z.object({ count: z.literal(0) }).safeParse(result.rows[0]).success)
            throw new Error('Target must be empty; existing records were preserved')
        }
        if (targetVersion >= 15)
          for (const table of versionedTables)
            await db.query(`ALTER TABLE public.${quote(table)} DISABLE TRIGGER wartaq_edit_version`)
        if (needsLegacyGroups)
          await db.query('ALTER TABLE public.students DISABLE TRIGGER sync_student_group')
        // Load all explicit reservations before assigning any roster phone. The
        // source snapshot must compare exactly, including intentional blanks.
        if (targetVersion >= 29 && backup.version < 29)
          await db.query('ALTER TABLE public.students DISABLE TRIGGER ashbal_choose_primary_phone')
        if (targetVersion >= 25)
          await db.query(
            'ALTER TABLE public.app_accounts DISABLE TRIGGER ashbal_roster_account_phone_changed',
          )
        for (const table of backup.tables) {
          for (const row of table.rows) {
            const columns = Object.keys(row)
            await db.query(
              `INSERT INTO ${sqlTable(table.name)} (${columns.map(quote).join(',')}) ${table.name === 'public.events' ? 'OVERRIDING SYSTEM VALUE ' : ''}VALUES (${columns.map((_, index) => '$' + (index + 1)).join(',')})`,
              columns.map((column) =>
                column === 'grade_decisions' ? JSON.stringify(row[column]) : row[column],
              ),
            )
          }
        }
      }
      if (backup.version < 3 && targetVersion >= 3) {
        for (const table of courseTables) {
          const result = await db.query(
            `SELECT count(*)::int AS count FROM ${sqlTable(table.name)}`,
          )
          if (!z.object({ count: z.literal(0) }).safeParse(result.rows[0]).success)
            throw new Error('Legacy backup cannot represent target courses')
        }
      }
      if (backup.version < 4 && targetVersion >= 4) {
        const inactive = await db.query('SELECT 1 FROM course_enrollments WHERE NOT active LIMIT 1')
        if (inactive.rowCount) throw new Error('Legacy backup cannot represent inactive enrollment')
      }
      if (backup.version < 5 && targetVersion >= 5) {
        const closed = await db.query('SELECT 1 FROM courses WHERE NOT open LIMIT 1')
        if (closed.rowCount) throw new Error('Legacy backup cannot represent closed courses')
      }
      if (backup.version < 6 && targetVersion >= 6) {
        const extras = await db.query(
          'SELECT 1 FROM students WHERE whatsapp IS NOT NULL OR location IS NOT NULL OR birth_year IS NOT NULL UNION ALL SELECT 1 FROM course_enrollments WHERE handbook_received LIMIT 1',
        )
        if (extras.rowCount)
          throw new Error('Legacy backup cannot represent student profiles or handbooks')
      }
      if (backup.version < 7 && targetVersion >= 7) {
        const thresholds = await db.query(
          'SELECT 1 FROM courses WHERE attendance_minimum <> 70 OR practical_minimum <> 80 OR theory_minimum <> 80 LIMIT 1',
        )
        if (thresholds.rowCount)
          throw new Error('Legacy backup cannot represent course grading thresholds')
      }
      if (backup.version < 8 && targetVersion >= 8) {
        const unassigned = await db.query('SELECT 1 FROM students WHERE teacher_id IS NULL LIMIT 1')
        if (unassigned.rowCount)
          throw new Error('Legacy backup cannot represent unassigned students')
      }
      if (backup.version < 9 && targetVersion >= 9) {
        const notes = await db.query("SELECT 1 FROM course_enrollments WHERE notes <> '' LIMIT 1")
        if (notes.rowCount) throw new Error('Legacy backup cannot represent enrollment notes')
      }
      if (backup.version < 10 && targetVersion >= 10) {
        const decisions = await db.query(
          "SELECT 1 FROM course_enrollments WHERE grade_decisions <> '[]'::jsonb LIMIT 1",
        )
        if (decisions.rowCount) throw new Error('Legacy backup cannot represent grade decisions')
      }
      if (backup.version < 11 && targetVersion >= 11) {
        const assigned = await db.query(
          'SELECT 1 FROM course_enrollments WHERE teacher_id IS NOT NULL LIMIT 1',
        )
        if (assigned.rowCount) throw new Error('Legacy backup cannot represent enrollment teachers')
      }
      if (backup.version < 12 && targetVersion >= 12) {
        const invited = await db.query(
          'SELECT 1 FROM app_accounts WHERE invitation_request_id IS NOT NULL OR invitation_username IS NOT NULL OR invitation_phone IS NOT NULL OR invitation_birth_date IS NOT NULL OR invitation_requires_setup LIMIT 1',
        )
        if (invited.rowCount) throw new Error('Legacy backup cannot represent invited accounts')
      }
      if (backup.version < 13 && targetVersion >= 13) {
        const phones = await db.query(
          'SELECT 1 FROM app_accounts WHERE verified_phone IS NOT NULL LIMIT 1',
        )
        if (phones.rowCount) throw new Error('Legacy backup cannot represent verified phones')
      }
      if (backup.version < 14 && targetVersion >= 14) {
        const receipts = await db.query('SELECT 1 FROM public.grade_sync_receipts LIMIT 1')
        if (receipts.rowCount) throw new Error('Legacy backup cannot represent grade receipts')
      }
      if (backup.version < 15 && targetVersion >= 15) {
        const versions = await db.query(
          `SELECT 1 FROM students WHERE edit_time IS NOT NULL
           UNION ALL SELECT 1 FROM courses WHERE edit_time IS NOT NULL
           UNION ALL SELECT 1 FROM course_enrollments WHERE edit_time IS NOT NULL
           UNION ALL SELECT 1 FROM events WHERE edit_time IS NOT NULL LIMIT 1`,
        )
        if (versions.rowCount) throw new Error('Legacy backup cannot represent edit versions')
      }
      if (backup.version < 16 && targetVersion >= 16) {
        const materials = await db.query(
          'SELECT 1 FROM course_enrollments WHERE folder_received_on IS NOT NULL OR quran_juz_received_on IS NOT NULL LIMIT 1',
        )
        if (materials.rowCount) throw new Error('Legacy backup cannot represent material receipts')
      }
      if (backup.version < 17 && targetVersion >= 17) {
        const automaticCourses = await db.query(
          'SELECT 1 FROM courses WHERE NOT requires_enrollment LIMIT 1',
        )
        if (automaticCourses.rowCount)
          throw new Error('Legacy backup cannot represent automatic course enrollment')
      }
      if (backup.version < 18 && targetVersion >= 18) {
        const qr = await db.query(
          'SELECT 1 FROM students WHERE qr_token IS NOT NULL OR qr_revision <> 0 OR qr_rotation_id IS NOT NULL OR qr_rotation_previous IS NOT NULL LIMIT 1',
        )
        if (qr.rowCount) throw new Error('Legacy backup cannot represent QR identities')
      }
      if (backup.version < 19 && targetVersion >= 19) {
        const names = await db.query('SELECT 1 FROM students WHERE father_name IS NOT NULL LIMIT 1')
        if (names.rowCount) throw new Error('Legacy backup cannot represent student father names')
      }
      if (backup.version < 20 && targetVersion >= 20) {
        const flags = await db.query('SELECT 1 FROM public.student_flags LIMIT 1')
        if (flags.rowCount) throw new Error('Legacy backup cannot represent student flags')
      }
      if (backup.version < 21 && targetVersion >= 21) {
        const trash = await db.query(
          'SELECT 1 FROM public.students WHERE deleted_at IS NOT NULL LIMIT 1',
        )
        if (trash.rowCount) throw new Error('Legacy backup cannot represent deleted students')
      }
      if (command === 'compare' && backup.version < 22 && targetVersion >= 22) {
        const groups = await db.query('SELECT 1 FROM public.groups LIMIT 1')
        if (groups.rowCount) throw new Error('Legacy backup cannot represent roster groups')
      }
      if (command === 'compare' && backup.version < 23 && targetVersion >= 23) {
        const extra = await db.query(`SELECT 1 FROM app_accounts WHERE roster_provisioned
            OR (teacher_id IS NOT NULL AND student_id IS NOT NULL)
          UNION ALL SELECT 1 FROM teachers WHERE phone IS NOT NULL OR email IS NOT NULL
            OR notes IS NOT NULL OR archived_at IS NOT NULL LIMIT 1`)
        if (extra.rowCount) throw new Error('Legacy backup cannot represent roster account state')
      }
      if (command === 'compare' && backup.version < 24 && targetVersion >= 24) {
        const populated = contactPhoneColumns
          .map((column) => `${quote(column)} IS NOT NULL`)
          .join(' OR ')
        const extra = await db.query(`SELECT 1 FROM students WHERE ${populated} LIMIT 1`)
        if (extra.rowCount)
          throw new Error('Legacy backup cannot represent additional student phones')
      }
      if (command === 'compare' && backup.version < 25 && targetVersion >= 25) {
        const extra = await db.query(
          'SELECT 1 FROM app_accounts WHERE roster_sign_in_phone IS NOT NULL LIMIT 1',
        )
        if (extra.rowCount) throw new Error('Legacy backup cannot represent roster sign-in phones')
      }
      if (command === 'compare' && backup.version < 26 && targetVersion >= 26) {
        const extra = await db.query(
          'SELECT 1 FROM course_enrollments WHERE group_id IS NOT NULL LIMIT 1',
        )
        if (extra.rowCount) throw new Error('Legacy backup cannot represent enrollment groups')
      }
      if (backup.version < 27 && targetVersion >= 27) {
        const hiddenPoints = await db.query(
          'SELECT 1 FROM courses WHERE NOT points_enabled LIMIT 1',
        )
        if (hiddenPoints.rowCount)
          throw new Error('Legacy backup cannot represent hidden course points')
      }
      if (backup.version < 28 && targetVersion >= 28) {
        const photos = await db.query(
          'SELECT 1 FROM students WHERE roster_photo IS NOT NULL UNION ALL SELECT 1 FROM teachers WHERE roster_photo IS NOT NULL LIMIT 1',
        )
        if (photos.rowCount) throw new Error('Legacy backup cannot represent roster photos')
      }
      if (backup.version < 29 && targetVersion >= 29) {
        const extra = await db.query(
          'SELECT 1 FROM students WHERE unspecified_phone IS NOT NULL LIMIT 1',
        )
        if (extra.rowCount) throw new Error('Legacy backup cannot represent unspecified phones')
      }
      if (backup.version < 30 && targetVersion >= 30) {
        const hidden = await db.query('SELECT 1 FROM courses WHERE NOT visible_to_parents LIMIT 1')
        if (hidden.rowCount)
          throw new Error('Legacy backup cannot represent courses hidden from parents')
      }
      const actual = await snapshot(db, backup.version)
      for (const [index, table] of backup.tables.entries()) {
        const other = actual.tables[index]
        if (!other || digest(table.rows) !== digest(other.rows))
          throw new Error('Backup comparison failed for ' + table.name)
      }
      if (command === 'import') {
        if (needsLegacyGroups) {
          // Recreate only the fallback assignments an older backup can identify by teacher.
          await db.query(
            `INSERT INTO public.courses (id, name, open)
             SELECT $1, 'Imported roster', false WHERE EXISTS (
               SELECT 1 FROM public.students WHERE teacher_id IS NOT NULL
             ) ON CONFLICT (id) DO NOTHING`,
            [importedRosterCourse],
          )
          await db.query(
            `WITH fallback AS (
               INSERT INTO public.groups (id, name, teacher_id, course_id)
               SELECT gen_random_uuid(), t.name, t.id, $1 FROM public.teachers t
               WHERE EXISTS (SELECT 1 FROM public.students s WHERE s.teacher_id = t.id)
               RETURNING id, teacher_id
             )
             UPDATE public.students s SET group_id = fallback.id
             FROM fallback WHERE s.teacher_id = fallback.teacher_id`,
            [importedRosterCourse],
          )
          await db.query('ALTER TABLE public.students ENABLE TRIGGER sync_student_group')
        }
        if (targetVersion >= 15)
          for (const table of versionedTables)
            await db.query(`ALTER TABLE public.${quote(table)} ENABLE TRIGGER wartaq_edit_version`)
        if (targetVersion >= 25)
          await db.query(
            'ALTER TABLE public.app_accounts ENABLE TRIGGER ashbal_roster_account_phone_changed',
          )
        if (targetVersion >= 29 && backup.version < 29) {
          await db.query('ALTER TABLE public.students ENABLE TRIGGER ashbal_choose_primary_phone')
          await db.query(
            "UPDATE students SET whatsapp = whatsapp WHERE nullif(btrim(whatsapp), '') IS NULL AND coalesce(personal_phone,mother_phone,father_phone,other_phone) IS NOT NULL",
          )
        }
        if (targetVersion >= 23 && backup.version < 23)
          await db.query('SELECT public.ashbal_backfill_roster_accounts()')
        if (targetVersion >= 25 && backup.version < 25)
          await db.query('SELECT public.ashbal_refresh_roster_sign_in()')
        const result = await db.query(
          'SELECT COALESCE(max(sequence), 0)::text AS latest FROM events',
        )
        const latest = BigInt(
          z.object({ latest: z.string().regex(/^\d+$/) }).parse(result.rows[0]).latest,
        )
        const exhausted = latest === maxEventSequence
        // RESTART participates in the import transaction, unlike setval.
        await db.query(
          `ALTER SEQUENCE public.events_sequence_seq RESTART WITH ${exhausted ? latest : latest + 1n}`,
        )
        if (exhausted)
          await db.query("SELECT nextval(pg_get_serial_sequence('public.events', 'sequence'))")
      }
      report = JSON.stringify({
        verified: backup.tables.map((table) => ({
          table: table.name,
          rows: table.rows.length,
          sha256: digest(table.rows),
        })),
      })
    }
    await db.query('COMMIT')
  } catch (error) {
    await db.query('ROLLBACK')
    throw error
  } finally {
    db.release()
    await pool.end()
  }
  if (exported !== undefined) await publishBackup(file, exported)
  console.log(report)
}
main().catch(() => {
  console.error(
    'Database transfer failed; no credentials or records were logged. Check configuration, schema and backup compatibility.',
  )
  process.exitCode = 1
})
