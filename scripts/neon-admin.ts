import { readdir, readFile } from 'node:fs/promises'
import { hashPassword } from 'better-auth/crypto'
import { Pool, type PoolClient } from 'pg'
import { z } from 'zod'
import { phoneSchema } from '../shared/invitations'
import { fatherNamesCompatible, normalizeNameKey } from '../shared/studentNameKey'
import { revokeTelegramGrants } from '../shared/telegram-grants'
import { revokeInvitation } from '../server/invitation-links'

const teacherFields = {
  id: z.uuid().default(() => crypto.randomUUID()),
  name: z.string().trim().min(1).max(100),
  expiresAt: z.iso.datetime().nullable().default(null),
}
const identity = z.union([
  z.strictObject({ authUserId: z.string().trim().min(1).max(200) }),
  z.strictObject({ email: z.email() }),
])
const confirmedPhone = { phone: phoneSchema, phoneConfirmed: z.literal(true) }
const phoneInput = z.union([
  identity.options[0].extend(confirmedPhone),
  identity.options[1].extend(confirmedPhone),
])
const bootstrapInput = z.strictObject({
  ...confirmedPhone,
  name: teacherFields.name,
  password: z.string().min(8).max(128),
})
const teacherInput = z.union([
  z.strictObject({ ...teacherFields, authUserId: z.string().trim().min(1).max(200) }),
  z.strictObject({ ...teacherFields, email: z.email() }),
])
const accountInput = z.union([
  ...(['administrator', 'teacher', 'student'] as const).flatMap((role) => {
    const fields =
      role === 'student'
        ? {
            role: z.literal(role),
            studentId: z.uuid(),
            expiresAt: z.iso.datetime().nullable().default(null),
          }
        : role === 'teacher'
          ? {
              role: z.literal(role),
              name: teacherFields.name,
              expiresAt: teacherFields.expiresAt,
            }
          : { role: z.literal(role), name: teacherFields.name }
    return [
      z.strictObject({ ...fields, email: z.email() }),
      z.strictObject({ ...fields, authUserId: z.string().trim().min(1).max(200) }),
    ]
  }),
])
const studentInput = z
  .array(
    z.strictObject({
      id: z.uuid(),
      teacherId: z.uuid().nullable(),
      name: z.string().trim().min(1).max(200),
      group: z.string().trim().max(100),
      active: z.boolean(),
      whatsapp: z.string().trim().max(40).nullable().optional(),
      location: z.string().trim().max(200).nullable().optional(),
      birthYear: z.number().int().min(1900).max(new Date().getFullYear()).nullable().optional(),
      fatherName: z.string().trim().max(200).nullable().optional(),
      allowDuplicate: z.boolean().optional(),
    }),
  )
  .max(10000)

class StudentCollision extends Error {}

async function lockStudentNames(client: PoolClient, students: z.infer<typeof studentInput>) {
  const ids = [...new Set(students.map(({ id }) => id.toLowerCase()))].sort()
  for (const id of ids)
    await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [id])
  const current = await client.query<{
    id: string
    name: string
    active: boolean
    split_name_key: string | null
    father_name: string | null
  }>(
    'SELECT id::text, name, active, split_name_key, father_name FROM students WHERE id = ANY($1::uuid[])',
    [ids],
  )
  const rows = new Map(current.rows.map((row) => [row.id, row]))
  const keysFor = (student: (typeof students)[number]) => {
    const existing = rows.get(student.id.toLowerCase())
    return [
      normalizeNameKey(student.name),
      ...(existing?.name === student.name && existing.split_name_key
        ? [existing.split_name_key]
        : []),
    ].filter(Boolean)
  }
  // Match Rust's UTF-8 order when transactions share more than one candidate key.
  const keys = [...new Set(students.flatMap(keysFor))].sort((a, b) =>
    Buffer.compare(Buffer.from(a), Buffer.from(b)),
  )
  for (const key of keys)
    await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 35))', [key])
  return { rows, keysFor }
}

async function transaction<T>(pool: Pool, action: (client: PoolClient) => Promise<T>) {
  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    const result = await action(client)
    await client.query('COMMIT')
    return result
  } catch (error) {
    await client.query('ROLLBACK')
    throw error
  } finally {
    client.release()
  }
}
async function resolveIdentity(client: PoolClient, input: z.infer<typeof identity>) {
  const result =
    'authUserId' in input
      ? await client.query('SELECT id FROM neon_auth."user" WHERE id::text = $1', [
          input.authUserId,
        ])
      : await client.query('SELECT id FROM neon_auth."user" WHERE lower(email) = lower($1)', [
          input.email,
        ])
  if (result.rows.length !== 1) throw new Error('Auth user not found or ambiguous')
  return z.object({ id: z.string().min(1) }).parse(result.rows[0]).id
}
async function grant(client: PoolClient, raw: unknown, requestedId: string = crypto.randomUUID()) {
  const input = z
    .object({ email: z.email().optional(), authUserId: z.string().optional() })
    .parse(raw)
  const authUserId = await resolveIdentity(
    client,
    identity.parse(input.email ? { email: input.email } : { authUserId: input.authUserId }),
  )
  const account = accountInput.parse(raw)
  const { rows } = await client.query<{ migrated: boolean }>(
    "SELECT to_regprocedure('public.ashbal_backfill_roster_accounts()') IS NOT NULL AS migrated",
  )
  const migrated = rows[0].migrated
  if (migrated) {
    await client.query("SELECT pg_advisory_xact_lock(hashtextextended('auth-mutations', 0))")
    await client.query("SELECT pg_advisory_xact_lock(hashtextextended('ashbal:teacher-group', 0))")
  }
  await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [authUserId])
  if (account.role === 'student') {
    if (migrated) {
      const { rows } = await client.query<{ available: boolean }>(
        `SELECT EXISTS (SELECT 1 FROM students WHERE id = $1 AND deleted_at IS NULL)
            AND NOT EXISTS (SELECT 1 FROM app_accounts WHERE auth_user_id = $2
              AND student_id IS NOT NULL AND student_id <> $1) AS available`,
        [account.studentId, authUserId],
      )
      if (!rows[0].available) throw new Error('Student profile unavailable for this account')
      const released = await client.query<{ available: boolean }>(
        'SELECT public.ashbal_release_unused_roster_student($1, $2) AS available',
        [account.studentId, authUserId],
      )
      if (!released.rows[0].available) throw new Error('Student profile already has an account')
    }
    await client.query(
      `INSERT INTO app_accounts (auth_user_id, role, student_id, active, expires_at) VALUES ($1, 'student', $2, true, $3)
      ON CONFLICT (auth_user_id) DO UPDATE SET role = EXCLUDED.role, ${migrated ? '' : 'teacher_id = NULL, '}student_id = EXCLUDED.student_id, active = true, expires_at = EXCLUDED.expires_at`,
      [authUserId, account.studentId, account.expiresAt],
    )
  } else {
    const mode = 'read_write'
    const expiry = account.role === 'teacher' ? account.expiresAt : null
    const existing = migrated
      ? await client.query<{ teacher_id: string }>(
          'SELECT teacher_id FROM app_accounts WHERE auth_user_id = $1 AND teacher_id IS NOT NULL FOR UPDATE',
          [authUserId],
        )
      : undefined
    const staff = existing?.rows[0]
      ? await client.query(
          `UPDATE teachers SET name = $2, active = true, access_mode = $3, expires_at = $4
           WHERE id = $1 AND archived_at IS NULL RETURNING id`,
          [existing.rows[0].teacher_id, account.name, mode, expiry],
        )
      : await client.query(
          `INSERT INTO teachers (id, auth_user_id, name, active, access_mode, expires_at) VALUES ($1, $2, $3, true, $4, $5)
          ON CONFLICT (auth_user_id) DO UPDATE SET name = EXCLUDED.name, active = true, access_mode = EXCLUDED.access_mode, expires_at = EXCLUDED.expires_at RETURNING id`,
          [requestedId, authUserId, account.name, mode, expiry],
        )
    const staffId = z.object({ id: z.uuid() }).parse(staff.rows[0]).id
    await client.query(
      `INSERT INTO app_accounts (auth_user_id, role, teacher_id, active, expires_at) VALUES ($1, $2, $3, true, $4)
      ON CONFLICT (auth_user_id) DO UPDATE SET role = EXCLUDED.role, teacher_id = EXCLUDED.teacher_id, ${migrated ? '' : 'student_id = NULL, '}active = true, expires_at = EXCLUDED.expires_at`,
      [authUserId, account.role, staffId, expiry],
    )
  }
  await revokeTelegramGrants(client, authUserId)
}
async function setSignInPhone(client: PoolClient, authUserId: string, phone: string) {
  await client.query("SELECT pg_advisory_xact_lock(hashtextextended('auth-mutations', 0))")
  await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [authUserId])
  const account = await client.query(
    `SELECT a.verified_phone FROM app_accounts a WHERE a.auth_user_id = $1 AND EXISTS (
      SELECT 1 FROM neon_auth.account c WHERE c."userId"::text = $1
        AND c."providerId" = 'credential'
        AND (c.password IS NOT NULL OR a.invitation_request_id IS NOT NULL OR a.invitation_username IS NOT NULL
          OR to_jsonb(a)->>'roster_provisioned' = 'true')
    ) FOR UPDATE`,
    [authUserId],
  )
  const previous = z.object({ verified_phone: z.string().nullable() }).parse(account.rows[0])
  await client.query(
    `UPDATE app_accounts SET verified_phone = $2, invitation_username = NULL,
       invitation_request_id = CASE WHEN invitation_username IS NOT NULL
         THEN COALESCE(invitation_request_id, gen_random_uuid()) ELSE invitation_request_id END
     WHERE auth_user_id = $1`,
    [authUserId, phone],
  )
  await client.query(
    'UPDATE neon_auth."user" SET email = $2, "updatedAt" = now() WHERE id::text = $1 AND email IS DISTINCT FROM $2',
    [authUserId, `${authUserId}@invitation.invalid`],
  )
  if (previous.verified_phone !== phone) {
    await client.query('DELETE FROM neon_auth.session WHERE "userId"::text = $1', [authUserId])
    await revokeInvitation(client, authUserId)
    await revokeTelegramGrants(client, authUserId)
  }
}

async function migrate(pool: Pool) {
  const directory = new URL('../neon/', import.meta.url)
  const files = (await readdir(directory)).filter((name) => /^\d+[-_].*\.sql$/.test(name)).sort()
  // Versioned SQL stays repeatable; apply it atomically without hidden schema metadata.
  await transaction(pool, async (client) => {
    await client.query("SELECT pg_advisory_xact_lock(hashtextextended('halaqa-migrations', 0))")
    for (const file of files) await client.query(await readFile(new URL(file, directory), 'utf8'))
  })
}
async function main() {
  const [command, ...args] = process.argv.slice(2)
  if (!process.env.DATABASE_URL_UNPOOLED) throw new Error('Database required')
  const pool = new Pool({
    connectionString: process.env.DATABASE_URL_UNPOOLED,
    max: 1,
    connectionTimeoutMillis: 10000,
    statement_timeout: 30000,
  })
  try {
    if (command === 'migrate' && args.length === 0) {
      await migrate(pool)
      console.log('Migrations applied')
    } else if (command === 'teacher' && args[0] === 'grant' && args.length === 2) {
      const teacher = teacherInput.parse(JSON.parse(await readFile(args[1], 'utf8')))
      const { id, ...fields } = teacher
      await transaction(pool, (client) => grant(client, { ...fields, role: 'teacher' }, id))
      console.log('Teacher granted')
    } else if (command === 'account' && args[0] === 'grant' && args.length === 2) {
      const account = accountInput.parse(JSON.parse(await readFile(args[1], 'utf8')))
      await transaction(pool, (client) => grant(client, account))
      console.log('Account granted')
    } else if (command === 'account' && args[0] === 'phone' && args.length === 2) {
      const input = z
        .union([phoneInput, z.array(phoneInput).min(1).max(1000)])
        .parse(JSON.parse(await readFile(args[1], 'utf8')))
      const mappings = Array.isArray(input) ? input : [input]
      await transaction(pool, async (client) => {
        await client.query("SELECT pg_advisory_xact_lock(hashtextextended('auth-mutations', 0))")
        const seen = new Set<string>()
        for (const { phone, phoneConfirmed: _phoneConfirmed, ...account } of mappings) {
          const authUserId = await resolveIdentity(client, account)
          if (seen.has(authUserId)) throw new Error('Duplicate account mapping')
          seen.add(authUserId)
          await setSignInPhone(client, authUserId, phone)
        }
      })
      console.log(`Sign-in phones saved: ${mappings.length}`)
    } else if (command === 'account' && args[0] === 'bootstrap' && args.length === 2) {
      const input = bootstrapInput.parse(JSON.parse(await readFile(args[1], 'utf8')))
      const passwordHash = await hashPassword(input.password)
      await transaction(pool, async (client) => {
        await client.query("SELECT pg_advisory_xact_lock(hashtextextended('halaqa-bootstrap', 0))")
        await client.query("SELECT pg_advisory_xact_lock(hashtextextended('auth-mutations', 0))")
        if (
          (await client.query("SELECT 1 FROM app_accounts WHERE role = 'administrator'")).rowCount
        )
          throw new Error('Administrator already exists')
        const authUserId = crypto.randomUUID()
        await client.query(
          'INSERT INTO neon_auth."user" (id, name, email, "emailVerified") VALUES ($1, $2, $3, true)',
          [authUserId, input.name, `${authUserId}@invitation.invalid`],
        )
        await client.query(
          `INSERT INTO neon_auth.account ("accountId", "providerId", "userId", password)
           VALUES ($1::text, 'credential', $1::text::uuid, $2)`,
          [authUserId, passwordHash],
        )
        await grant(client, { role: 'administrator', authUserId, name: input.name })
        await setSignInPhone(client, authUserId, input.phone)
      })
      console.log('Administrator created')
    } else if (command === 'account' && args[0] === 'disable' && args.length === 2) {
      const id = z.string().trim().min(1).max(200).parse(args[1])
      await transaction(pool, async (client) => {
        await client.query("SELECT pg_advisory_xact_lock(hashtextextended('auth-mutations', 0))")
        await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [id])
        const result = await client.query(
          'UPDATE app_accounts SET active = false WHERE auth_user_id = $1',
          [id],
        )
        if (!result.rowCount) throw new Error('Account not found')
        await revokeInvitation(client, id)
        await revokeTelegramGrants(client, id)
      })
      console.log('Account disabled')
    } else if (command === 'teacher' && args[0] === 'disable' && args.length === 2) {
      const id = z.uuid().parse(args[1])
      await transaction(pool, async (client) => {
        const row = await client.query(
          `SELECT COALESCE(a.auth_user_id, t.auth_user_id) AS auth_user_id FROM teachers t
           LEFT JOIN app_accounts a ON a.teacher_id = t.id WHERE t.id = $1`,
          [id],
        )
        const authUserId = z.object({ auth_user_id: z.string() }).parse(row.rows[0]).auth_user_id
        await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [authUserId])
        await client.query('UPDATE teachers SET active = false WHERE id = $1', [id])
      })
      console.log('Teacher disabled')
    } else if (command === 'students' && args[0] === 'upsert' && args.length === 2) {
      const students = studentInput.parse(JSON.parse(await readFile(args[1], 'utf8')))
      const historicalMatches = await transaction(pool, async (client) => {
        const { rows, keysFor } = await lockStudentNames(client, students)
        let historical = 0
        for (const [index, student] of students.entries()) {
          const current = rows.get(student.id.toLowerCase())
          const currentFather = normalizeNameKey(current?.father_name ?? '')
          const fatherName =
            student.fatherName === undefined ? current?.father_name : student.fatherName || null
          const fatherKey = normalizeNameKey(fatherName ?? '')
          if (
            !current ||
            current.name !== student.name ||
            currentFather !== fatherKey ||
            (!current.active && student.active)
          ) {
            const matches = await client.query<{ active: boolean; father_name: string | null }>(
              'SELECT active, father_name FROM students WHERE id <> $1 AND deleted_at IS NULL AND (name_key = ANY($2) OR split_name_key = ANY($2))',
              [student.id, keysFor(student)],
            )
            const compatible = matches.rows.filter((row) =>
              fatherNamesCompatible(fatherKey, normalizeNameKey(row.father_name ?? '')),
            )
            const active = compatible.filter((row) => row.active).length
            historical += compatible.length - active
            if (active && !student.allowDuplicate)
              throw new StudentCollision(
                `Student input row ${index + 1} matches ${active} active records. Set allowDuplicate to true after reviewing the roster.`,
              )
          }
          await client.query(
            `INSERT INTO students (id, teacher_id, name, group_name, active, whatsapp, location, birth_year, father_name) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $12)
            ON CONFLICT (id) DO UPDATE SET teacher_id = EXCLUDED.teacher_id, name = EXCLUDED.name, group_name = EXCLUDED.group_name, active = EXCLUDED.active,
              first_name = CASE WHEN students.name = EXCLUDED.name THEN students.first_name ELSE NULL END,
              last_name = CASE WHEN students.name = EXCLUDED.name THEN students.last_name ELSE NULL END,
              whatsapp = CASE WHEN $9 THEN EXCLUDED.whatsapp ELSE students.whatsapp END,
              location = CASE WHEN $10 THEN EXCLUDED.location ELSE students.location END,
              birth_year = CASE WHEN $11 THEN EXCLUDED.birth_year ELSE students.birth_year END,
              father_name = CASE WHEN $13 THEN EXCLUDED.father_name ELSE students.father_name END`,
            [
              student.id,
              student.teacherId,
              student.name,
              student.group,
              student.active,
              student.whatsapp || null,
              student.location || null,
              student.birthYear ?? null,
              student.whatsapp !== undefined,
              student.location !== undefined,
              student.birthYear !== undefined,
              fatherName ?? null,
              student.fatherName !== undefined,
            ],
          )
        }
        const { rows: provision } = await client.query<{ migrated: boolean }>(
          "SELECT to_regprocedure('public.ashbal_provision_roster_student(uuid)') IS NOT NULL AS migrated",
        )
        if (provision[0].migrated)
          await client.query(
            'SELECT public.ashbal_provision_roster_student(id) FROM unnest($1::uuid[]) AS roster(id)',
            [students.map((student) => student.id)],
          )
        return historical
      })
      if (historicalMatches) console.log(`${historicalMatches} inactive name matches found`)
      console.log('Students saved')
    } else throw new Error('Invalid command')
  } finally {
    await pool.end()
  }
}
main().catch((error: unknown) => {
  console.error(
    error instanceof StudentCollision
      ? error.message
      : 'Command failed; check arguments, private input, and database access',
  )
  process.exitCode = 1
})
