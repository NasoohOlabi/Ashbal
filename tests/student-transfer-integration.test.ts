import { expect, test } from 'vitest-runner'
import { spawnSync } from 'node:child_process'
import { mkdir, mkdtemp, readFile, readdir, rm } from 'node:fs/promises'
import { isAbsolute, relative, resolve } from 'node:path'
import { Pool } from 'pg'
import { z } from 'zod'

// The database user must be allowed to create disposable databases on a synthetic-only server.
const url = process.env.TEST_STUDENT_TRANSFER_DATABASE_URL
const integration = url ? test : test.skip

integration(
  'versioned backups round-trip roster accounts, receipts, edit versions, flags, trash, groups and exact grades',
  async () => {
    if (!url) throw new Error('Disposable database required')
    const admin = new Pool({ connectionString: url })
    const names = Array.from(
      { length: 22 },
      () => `transfer_${crypto.randomUUID().replaceAll('-', '')}`,
    )
    const pools: Pool[] = []
    await mkdir(resolve('.local'), { recursive: true })
    const directory = await mkdtemp(resolve('.local/transfer-test-'))
    const localPath = relative(resolve('.local'), directory)
    if (
      isAbsolute(localPath) ||
      localPath.startsWith('..') ||
      !localPath.startsWith('transfer-test-')
    )
      throw new Error('Refusing cleanup outside the disposable transfer directory')
    const files = Array.from({ length: names.length - 1 }, (_, index) =>
      resolve(directory, `v${index + 1}.json`),
    )
    const run = (command: string, file: string, dbUrl: string, succeeds = true) => {
      const result = spawnSync(
        process.execPath,
        ['--import', 'tsx', 'scripts/railway-transfer.ts', command, file],
        {
          env: {
            ...process.env,
            DATABASE_URL_UNPOOLED: dbUrl,
            MIGRATION_TARGET_DATABASE_URL: dbUrl,
          },
          encoding: 'utf8',
        },
      )
      if (result.error) throw result.error
      if (succeeds) expect(result.status, result.stderr).toBe(0)
      else expect(result.status, result.stderr).toBe(1)
      return result.stdout
    }
    const migrate = async (pool: Pool, file: string) =>
      pool.query((await readFile(file, 'utf8')).replace(/^\uFEFF/, ''))
    try {
      for (const name of names) await admin.query(`CREATE DATABASE "${name}"`)
      const urls = names.map((name) => {
        const target = new URL(url)
        target.pathname = `/${name}`
        return target.toString()
      })
      for (const dbUrl of urls) pools.push(new Pool({ connectionString: dbUrl }))
      for (const pool of pools) {
        for (const file of [
          'railway/001-auth.sql',
          'neon/001-notebook.sql',
          'neon/002-application-roles.sql',
        ])
          await migrate(pool, file)
      }
      const [source, ...targets] = pools
      const teacher = crypto.randomUUID(),
        student = crypto.randomUUID()
      const courseA = crypto.randomUUID(),
        courseB = crypto.randomUUID()
      const enrollmentA = crypto.randomUUID(),
        enrollmentB = crypto.randomUUID()
      await source.query(
        "INSERT INTO teachers (id, auth_user_id, name, access_mode) VALUES ($1, 'synthetic', 'Synthetic teacher', 'read_write')",
        [teacher],
      )
      await source.query(
        "INSERT INTO students (id, teacher_id, name, group_name) VALUES ($1, $2, 'Legacy name', 'Level')",
        [student, teacher],
      )
      run('export', files[0], urls[0])
      const saved = await readFile(files[0], 'utf8')
      expect(run('export', files[0], urls[0], false)).toBe('')
      expect(await readFile(files[0], 'utf8')).toBe(saved)
      expect(await readdir(directory)).toEqual(['v1.json'])
      await migrate(source, 'neon/004-student-names.sql')
      await source.query(
        "UPDATE students SET name = 'First Last', first_name = 'First', last_name = 'Last' WHERE id = $1",
        [student],
      )
      run('export', files[1], urls[0])
      await source.query('CREATE TABLE courses (id uuid PRIMARY KEY, name text NOT NULL)')
      run('export', resolve(directory, 'partial.json'), urls[0], false)
      await source.query('DROP TABLE courses')
      await migrate(source, 'neon/003-courses.sql')
      await source.query(
        "INSERT INTO courses (id, name) VALUES ($1, 'Course A'), ($2, 'Course B')",
        [courseA, courseB],
      )
      await source.query(
        "INSERT INTO course_enrollments (id, course_id, student_id, level, practical, theory) VALUES ($1, $2, $3, 'One', 87.5, 92), ($4, $5, $3, 'Two', 71, 81.5)",
        [enrollmentA, courseA, student, enrollmentB, courseB],
      )
      await source.query(
        "SELECT setval(pg_get_serial_sequence('events', 'sequence'), 9007199254740993, false)",
      )
      for (const enrollment of [enrollmentA, enrollmentB]) {
        const event = crypto.randomUUID()
        await source.query(
          "INSERT INTO events (id, teacher_id, student_id, enrollment_id, actor, client_time, payload) VALUES ($1, $2, $3, $4, 'Synthetic teacher', now(), $5)",
          [
            event,
            teacher,
            student,
            enrollment,
            JSON.stringify({
              kind: 'attendance',
              studentId: student,
              enrollmentId: enrollment,
              date: '2026-11-16',
              status: 'present',
            }),
          ],
        )
      }
      run('export', files[2], urls[0])
      await source.query('ALTER TABLE course_enrollments ADD COLUMN active text')
      run('export', resolve(directory, 'partial-active.json'), urls[0], false)
      await source.query('ALTER TABLE course_enrollments DROP COLUMN active')
      await migrate(source, 'neon/005-active-enrollments.sql')
      await source.query('UPDATE course_enrollments SET active = false WHERE id = $1', [
        enrollmentA,
      ])
      run('export', files[3], urls[0])
      run('compare', files[2], urls[0], false)
      await migrate(source, 'neon/006-closed-courses.sql')
      await migrate(source, 'neon/006-closed-courses.sql')
      expect(
        (await source.query('SELECT bool_and(open) AS all_open FROM courses')).rows[0].all_open,
      ).toBe(true)
      await source.query('UPDATE courses SET open = false WHERE id = $1', [courseA])
      run('export', files[4], urls[0])
      run('compare', files[3], urls[0], false)
      await migrate(source, 'neon/007-student-profiles-handbooks.sql')
      await migrate(source, 'neon/007-student-profiles-handbooks.sql')
      await source.query(
        "UPDATE students SET whatsapp = '+123', location = 'Area', birth_year = 2000",
      )
      await source.query('UPDATE course_enrollments SET handbook_received = true WHERE id = $1', [
        enrollmentA,
      ])
      run('export', files[5], urls[0])
      run('compare', files[4], urls[0], false)
      await migrate(source, 'neon/008-course-grading.sql')
      await migrate(source, 'neon/008-course-grading.sql')
      await source.query(
        'UPDATE courses SET attendance_minimum = 60, practical_minimum = 75.5, theory_minimum = 90 WHERE id = $1',
        [courseA],
      )
      run('export', files[6], urls[0])
      run('compare', files[5], urls[0], false)
      await migrate(source, 'neon/009-unassigned-students.sql')
      await migrate(source, 'neon/009-unassigned-students.sql')
      const unassigned = crypto.randomUUID()
      await source.query(
        "INSERT INTO students (id, teacher_id, name, group_name, active) VALUES ($1, NULL, 'Synthetic unassigned', 'Level', false)",
        [unassigned],
      )
      run('export', files[7], urls[0])
      run('compare', files[6], urls[0], false)
      await migrate(source, 'neon/010-enrollment-notes.sql')
      await migrate(source, 'neon/010-enrollment-notes.sql')
      await source.query("UPDATE course_enrollments SET notes = 'Synthetic note' WHERE id = $1", [
        enrollmentA,
      ])
      run('export', files[8], urls[0])
      run('compare', files[7], urls[0], false)
      await migrate(source, 'neon/011-grade-decisions.sql')
      await migrate(source, 'neon/011-grade-decisions.sql')
      const decision = [
        {
          requestId: crypto.randomUUID(),
          result: 'pass',
          note: 'Synthetic decision',
          actor: 'synthetic',
          at: new Date().toISOString(),
        },
      ]
      await source.query(
        'UPDATE course_enrollments SET grade_decisions = $2::jsonb WHERE id = $1',
        [enrollmentA, JSON.stringify(decision)],
      )
      run('export', files[9], urls[0])
      run('compare', files[8], urls[0], false)
      await migrate(source, 'neon/012-enrollment-teacher.sql')
      run('compare', files[9], urls[0])
      await source.query('UPDATE course_enrollments SET teacher_id = $1 WHERE id = $2', [
        teacher,
        enrollmentA,
      ])
      run('compare', files[9], urls[0], false)
      run('export', files[10], urls[0])
      await source.query('ALTER TABLE app_accounts ADD COLUMN invitation_username text')
      run('export', resolve(directory, 'partial-invitations.json'), urls[0], false)
      await migrate(source, 'neon/013-invitations.sql')
      await migrate(source, 'neon/013-invitations.sql')
      run('compare', files[10], urls[0])
      await source.query(
        `INSERT INTO app_accounts (auth_user_id, role, teacher_id, invitation_request_id,
          invitation_username, invitation_phone, invitation_birth_date)
         VALUES ('synthetic', 'teacher', $1, $2, 'synthetic.teacher', '+12025550100', '2000-01-15')`,
        [teacher, crypto.randomUUID()],
      )
      run('compare', files[10], urls[0], false)
      run('export', files[11], urls[0])
      await migrate(source, 'neon/014-verified-phone.sql')
      await migrate(source, 'neon/014-verified-phone.sql')
      run('compare', files[11], urls[0])
      await source.query(
        "UPDATE app_accounts SET verified_phone = '+12025550140' WHERE auth_user_id = 'synthetic'",
      )
      run('compare', files[11], urls[0], false)
      run('export', files[12], urls[0])
      await migrate(source, 'neon/020-grade-sync-receipts.sql')
      await migrate(source, 'neon/020-grade-sync-receipts.sql')
      run('compare', files[12], urls[0])
      const receipt = { request_id: crypto.randomUUID(), fingerprint: 'a'.repeat(64) }
      await source.query('INSERT INTO grade_sync_receipts VALUES ($1, $2)', [
        receipt.request_id,
        receipt.fingerprint,
      ])
      run('compare', files[12], urls[0], false)
      run('export', files[13], urls[0])
      await migrate(source, 'neon/021-edit-versions.sql')
      await migrate(source, 'neon/021-edit-versions.sql')
      run('compare', files[13], urls[0])
      await source.query('UPDATE course_enrollments SET level = level WHERE id = $1', [enrollmentA])
      run('compare', files[13], urls[0], false)
      await migrate(source, 'neon/023-compact-attendance.sql')
      await migrate(source, 'neon/025-enable-attendance-packing.sql')
      expect(
        (await source.query('SELECT count(*)::int AS count FROM events WHERE payload_packed'))
          .rows[0].count,
      ).toBe(2)
      run('export', files[14], urls[0])
      await migrate(source, 'neon/030-course-material-receipts.sql')
      run('compare', files[14], urls[0])
      await source.query(
        "UPDATE course_enrollments SET folder_received_on = DATE '2026-10-01', quran_juz_received_on = DATE '2026-10-02' WHERE id = $1",
        [enrollmentA],
      )
      await migrate(source, 'neon/030-course-material-receipts.sql')
      run('compare', files[14], urls[0], false)
      run('export', files[15], urls[0])
      await migrate(source, 'neon/031-course-enrollment-mode.sql')
      await migrate(source, 'neon/031-course-enrollment-mode.sql')
      run('compare', files[15], urls[0])
      await source.query('UPDATE courses SET requires_enrollment = false WHERE id = $1', [courseB])
      run('compare', files[15], urls[0], false)
      run('export', files[16], urls[0])
      await migrate(source, 'neon/033-qr-cards.sql')
      run('compare', files[16], urls[0])
      const rotationId = crypto.randomUUID()
      await source.query(
        `UPDATE students SET qr_token = $2, qr_revision = 9007199254740993,
         qr_rotation_id = $3, qr_rotation_previous = 9007199254740992 WHERE id = $1`,
        [student, 'ABQ1.AAAAAAAAAAAAAAAAAAAAAA', rotationId],
      )
      run('compare', files[16], urls[0], false)
      run('export', files[17], urls[0])
      await migrate(source, 'neon/035-student-father-name.sql')
      run('compare', files[17], urls[0])
      await source.query('UPDATE students SET father_name = $2 WHERE id = $1', [student, 'Parent'])
      run('compare', files[17], urls[0], false)
      run('export', files[18], urls[0])
      await source.query('CREATE TABLE public.student_flags (flag text NOT NULL)')
      run('compare', files[18], urls[0], false)
      await source.query('DROP TABLE public.student_flags')
      await migrate(source, 'neon/037-student-flags.sql')
      run('compare', files[18], urls[0])
      const flag = 'بطاقة مطبوعة'
      await source.query('INSERT INTO student_flags (flag, student_id) VALUES ($1, $2), ($1, $3)', [
        flag,
        student,
        unassigned,
      ])
      run('compare', files[18], urls[0], false)
      run('export', files[19], urls[0])
      await migrate(source, 'neon/042-student-trash.sql')
      run('compare', files[19], urls[0])
      await source.query(
        "UPDATE students SET active = false, deleted_at = '2026-11-26T14:15:16.123456Z' WHERE id = $1",
        [student],
      )
      run('compare', files[19], urls[0], false)
      run('export', files[20], urls[0])
      for (let index = 0; index < targets.length; index++) {
        await migrate(targets[index], 'neon/003-courses.sql')
        await migrate(targets[index], 'neon/004-student-names.sql')
        await migrate(targets[index], 'neon/005-active-enrollments.sql')
        await migrate(targets[index], 'neon/006-closed-courses.sql')
        await migrate(targets[index], 'neon/007-student-profiles-handbooks.sql')
        await migrate(targets[index], 'neon/008-course-grading.sql')
        if (index >= 7) {
          run('import', files[index], urls[index + 1], false)
          await migrate(targets[index], 'neon/009-unassigned-students.sql')
        }
        if (index >= 8) {
          run('import', files[index], urls[index + 1], false)
          await migrate(targets[index], 'neon/010-enrollment-notes.sql')
        }
        if (index >= 9) {
          run('import', files[index], urls[index + 1], false)
          await migrate(targets[index], 'neon/011-grade-decisions.sql')
        }
        if (index >= 10) {
          run('import', files[index], urls[index + 1], false)
          await migrate(targets[index], 'neon/012-enrollment-teacher.sql')
        }
        if (index >= 11) {
          run('import', files[index], urls[index + 1], false)
          await migrate(targets[index], 'neon/013-invitations.sql')
          if (index >= 12) run('import', files[index], urls[index + 1], false)
          await migrate(targets[index], 'neon/014-verified-phone.sql')
        }
        if (index >= 12) {
          if (index >= 13) run('import', files[index], urls[index + 1], false)
          await migrate(targets[index], 'neon/020-grade-sync-receipts.sql')
        }
        if (index >= 13) {
          if (index === 14) run('import', files[index], urls[index + 1], false)
          await migrate(targets[index], 'neon/021-edit-versions.sql')
        }
        if (index >= 14) {
          await migrate(targets[index], 'neon/023-compact-attendance.sql')
          await migrate(targets[index], 'neon/025-enable-attendance-packing.sql')
          if (index === 15) run('import', files[index], urls[index + 1], false)
          await migrate(targets[index], 'neon/030-course-material-receipts.sql')
        }
        if (index >= 15) {
          if (index === 16) run('import', files[index], urls[index + 1], false)
          await migrate(targets[index], 'neon/031-course-enrollment-mode.sql')
        }
        if (index >= 16) {
          if (index === 17) run('import', files[index], urls[index + 1], false)
          await migrate(targets[index], 'neon/033-qr-cards.sql')
        }
        if (index >= 17) {
          if (index === 18) run('import', files[index], urls[index + 1], false)
          await migrate(targets[index], 'neon/035-student-father-name.sql')
        }
        if (index >= 18) {
          if (index === 19) run('import', files[index], urls[index + 1], false)
          await migrate(targets[index], 'neon/037-student-flags.sql')
        }
        if (index === 20) {
          run('import', files[index], urls[index + 1], false)
          await migrate(targets[index], 'neon/042-student-trash.sql')
        }
        if (index === 2) {
          const target = targets[index]
          await target.query(`
            SELECT setval(pg_get_serial_sequence('events', 'sequence'), 123, false);
            CREATE SEQUENCE restore_commit_probe;
            CREATE FUNCTION reject_restore() RETURNS trigger LANGUAGE plpgsql
            AS $$ BEGIN
              PERFORM nextval('restore_commit_probe');
              RAISE EXCEPTION 'synthetic commit failure';
            END; $$;
            CREATE CONSTRAINT TRIGGER reject_restore AFTER INSERT ON events
            DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION reject_restore();
          `)
          expect(run('import', files[index], urls[index + 1], false)).toBe('')
          // Sequence advances survive rollback, proving that the deferred trigger ran.
          expect(
            (await target.query('SELECT is_called FROM restore_commit_probe')).rows[0],
          ).toEqual({ is_called: true })
          expect((await target.query('SELECT id FROM events')).rowCount).toBe(0)
          expect(
            (await target.query('SELECT last_value::text, is_called FROM events_sequence_seq'))
              .rows[0],
          ).toEqual({ last_value: '123', is_called: false })
          await target.query(
            'DROP TRIGGER reject_restore ON events; DROP FUNCTION reject_restore(); DROP SEQUENCE restore_commit_probe',
          )
        }
        run('import', files[index], urls[index + 1])
        run('compare', files[index], urls[index + 1])
      }
      expect(
        await Promise.all(
          files.map(
            async (file) =>
              z.object({ version: z.number() }).parse(JSON.parse(await readFile(file, 'utf8')))
                .version,
          ),
        ),
      ).toEqual(Array.from({ length: 21 }, (_, index) => index + 1))
      expect(
        (
          await targets[20].query(
            "SELECT active, deleted_at = '2026-11-26T14:15:16.123456Z'::timestamptz AS archived FROM students WHERE id = $1",
            [student],
          )
        ).rows[0],
      ).toEqual({ active: false, archived: true })
      const flags = async (pool: Pool) =>
        (await pool.query('SELECT flag, student_id FROM student_flags ORDER BY student_id')).rows
      expect(await flags(targets[18])).toEqual([])
      expect(await flags(targets[19])).toEqual(
        [student, unassigned].sort().map((student_id) => ({ flag, student_id })),
      )
      run('compare', files[18], urls[20], false)
      const fatherName = async (pool: Pool) =>
        (await pool.query('SELECT father_name FROM students WHERE id = $1', [student])).rows[0]
      expect(await fatherName(targets[17])).toEqual({ father_name: null })
      expect(await fatherName(targets[18])).toEqual({ father_name: 'Parent' })
      run('compare', files[17], urls[19], false)
      expect(
        (
          await targets[17].query(
            'SELECT qr_token, qr_revision::text, qr_rotation_id::text, qr_rotation_previous::text FROM students WHERE id=$1',
            [student],
          )
        ).rows[0],
      ).toEqual({
        qr_token: 'ABQ1.AAAAAAAAAAAAAAAAAAAAAA',
        qr_revision: '9007199254740993',
        qr_rotation_id: rotationId,
        qr_rotation_previous: '9007199254740992',
      })
      run('compare', files[16], urls[18], false)
      expect(
        (
          await targets[16].query('SELECT qr_token, qr_revision::text FROM students WHERE id=$1', [
            student,
          ])
        ).rows[0],
      ).toEqual({ qr_token: null, qr_revision: '0' })
      const requiresEnrollment = async (pool: Pool) =>
        (await pool.query('SELECT requires_enrollment FROM courses WHERE id = $1', [courseB]))
          .rows[0].requires_enrollment
      expect(await requiresEnrollment(targets[15])).toBe(true)
      expect(await requiresEnrollment(targets[16])).toBe(false)
      const dates = async (pool: Pool) =>
        (
          await pool.query(
            'SELECT folder_received_on::text, quran_juz_received_on::text FROM course_enrollments WHERE id = $1',
            [enrollmentA],
          )
        ).rows[0]
      expect(await dates(targets[14])).toEqual({
        folder_received_on: null,
        quran_juz_received_on: null,
      })
      expect(await dates(targets[15])).toEqual({
        folder_received_on: '2026-10-01',
        quran_juz_received_on: '2026-10-02',
      })
      expect(
        (await targets[14].query('SELECT count(*)::int AS count FROM events WHERE payload_packed'))
          .rows[0].count,
      ).toBe(2)
      expect((await targets[12].query('SELECT * FROM grade_sync_receipts')).rows).toEqual([])
      expect((await targets[13].query('SELECT * FROM grade_sync_receipts')).rows).toEqual([receipt])
      run('compare', files[12], urls[14], false)
      expect(
        (
          await targets[12].query(
            "SELECT verified_phone FROM app_accounts WHERE auth_user_id = 'synthetic'",
          )
        ).rows[0],
      ).toEqual({ verified_phone: '+12025550140' })
      expect(
        (
          await targets[10].query('SELECT teacher_id FROM course_enrollments WHERE id = $1', [
            enrollmentA,
          ])
        ).rows[0].teacher_id,
      ).toBe(teacher)
      expect(
        (
          await targets[9].query('SELECT grade_decisions FROM course_enrollments WHERE id = $1', [
            enrollmentA,
          ])
        ).rows[0].grade_decisions,
      ).toEqual(decision)
      expect(
        (
          await targets[8].query('SELECT notes FROM course_enrollments WHERE id = $1', [
            enrollmentA,
          ])
        ).rows[0].notes,
      ).toBe('Synthetic note')
      expect(
        (
          await targets[7].query('SELECT teacher_id, active FROM students WHERE id = $1', [
            unassigned,
          ])
        ).rows[0],
      ).toEqual({ teacher_id: null, active: false })
      expect(
        (await targets[5].query('SELECT whatsapp, location, birth_year FROM students')).rows[0],
      ).toEqual({ whatsapp: '+123', location: 'Area', birth_year: 2000 })
      expect(
        (
          await targets[5].query('SELECT handbook_received FROM course_enrollments WHERE id = $1', [
            enrollmentA,
          ])
        ).rows[0].handbook_received,
      ).toBe(true)
      expect(
        (
          await targets[6].query(
            'SELECT attendance_minimum, practical_minimum, theory_minimum FROM courses WHERE id = $1',
            [courseA],
          )
        ).rows[0],
      ).toEqual({ attendance_minimum: 60, practical_minimum: 75.5, theory_minimum: 90 })
      expect(
        (
          await targets[5].query(
            'SELECT attendance_minimum, practical_minimum, theory_minimum FROM courses WHERE id = $1',
            [courseA],
          )
        ).rows[0],
      ).toEqual({ attendance_minimum: 70, practical_minimum: 80, theory_minimum: 80 })
      const stored = await targets[2].query(
        'SELECT level, practical::text, theory::text FROM course_enrollments ORDER BY level',
      )
      expect(stored.rows).toEqual([
        { level: 'One', practical: '87.5', theory: '92' },
        { level: 'Two', practical: '71', theory: '81.5' },
      ])
      expect(
        (
          await targets[2].query(
            "SELECT count(*)::int AS count FROM events WHERE enrollment_id::text = payload->>'enrollmentId'",
          )
        ).rows[0].count,
      ).toBe(2)
      expect(
        (
          await targets[2].query('SELECT sequence::text FROM events WHERE enrollment_id = $1', [
            enrollmentA,
          ])
        ).rows[0].sequence,
      ).toBe('9007199254740993')
      expect(
        (
          await targets[2].query(
            "SELECT nextval(pg_get_serial_sequence('events', 'sequence'))::text AS next",
          )
        ).rows[0].next,
      ).toBe('9007199254740995')
      expect(
        (
          await targets[0].query(
            "SELECT nextval(pg_get_serial_sequence('events', 'sequence'))::text AS next",
          )
        ).rows[0].next,
      ).toBe('1')
      expect(
        (await targets[2].query('SELECT first_name, last_name FROM students')).rows[0],
      ).toEqual({ first_name: 'First', last_name: 'Last' })
      expect(
        (
          await targets[3].query('SELECT active FROM course_enrollments WHERE id = $1', [
            enrollmentA,
          ])
        ).rows[0].active,
      ).toBe(false)
      expect(
        (await targets[4].query('SELECT open FROM courses WHERE id = $1', [courseA])).rows[0].open,
      ).toBe(false)
      await targets[0].query("INSERT INTO courses (id, name) VALUES ($1, 'Extra course')", [
        crypto.randomUUID(),
      ])
      run('compare', files[0], urls[1], false)

      const current = [source, targets[0], targets[1], targets[2]]
      for (const target of current.slice(1))
        await target.query('TRUNCATE neon_auth."user", public.teachers, public.courses CASCADE')
      const pointsVisibility = '050-course-points-visibility.sql'
      const rosterPhotos = '051-roster-photos.sql'
      const parentVisibility = '070-parent-course-visibility.sql'
      const contactAdmin = '071-contact-admin.sql'
      const primaryPhone = '068-primary-phone.sql'
      const migrations = (await readdir('neon'))
        .filter(
          (name) =>
            name.endsWith('.sql') &&
            ![
              pointsVisibility,
              rosterPhotos,
              primaryPhone,
              parentVisibility,
              contactAdmin,
            ].includes(name),
        )
        .sort()
      for (const pool of current) {
        await migrate(pool, 'railway/002-mcp-oauth.sql')
        for (const file of migrations) await migrate(pool, `neon/${file}`)
      }
      const assignedGroup = crypto.randomUUID(),
        unassignedGroup = crypto.randomUUID()
      await source.query(
        "INSERT INTO groups (id, name, teacher_id, course_id) VALUES ($1, 'Assigned', $2, $3), ($4, 'No teacher', NULL, $5)",
        [assignedGroup, teacher, courseA, unassignedGroup, courseB],
      )
      for (const [id, group] of [
        [student, assignedGroup],
        [unassigned, unassignedGroup],
      ])
        await source.query('UPDATE students SET group_id = $2 WHERE id = $1', [id, group])
      const exactScore = '87.1234567890123456789'
      await source.query(
        'UPDATE course_enrollments SET practical = $2, theory = NULL, group_id = $3 WHERE id = $1',
        [enrollmentA, exactScore, assignedGroup],
      )
      await source.query(
        `UPDATE students SET whatsapp = '0995120073', personal_phone = '01001', father_phone = '01002',
         mother_phone = '01003', other_phone = '01004', other_phone_label = 'Home' WHERE id = $1`,
        [student],
      )
      const previousFile = resolve(directory, 'v26.json')
      run('export', previousFile, urls[0])
      const pointsEnabled = async (pool: Pool) =>
        (await pool.query('SELECT points_enabled FROM courses WHERE id = $1', [courseB])).rows[0]
          .points_enabled
      for (const pool of current) await migrate(pool, `neon/${pointsVisibility}`)
      expect(await pointsEnabled(source)).toBe(true)
      run('import', previousFile, urls[3])
      run('compare', previousFile, urls[3])
      expect(await pointsEnabled(targets[2])).toBe(true)
      await source.query('ALTER TABLE courses ALTER COLUMN points_enabled DROP DEFAULT')
      run('export', resolve(directory, 'partial-points-visibility.json'), urls[0], false)
      await source.query('ALTER TABLE courses ALTER COLUMN points_enabled SET DEFAULT true')
      await source.query('UPDATE courses SET points_enabled = false WHERE id = $1', [courseB])
      await migrate(source, `neon/${pointsVisibility}`)
      expect(await pointsEnabled(source)).toBe(false)
      run('compare', previousFile, urls[0], false)

      const beforePhotos = resolve(directory, 'v27.json')
      run('export', beforePhotos, urls[0])
      await source.query('ALTER TABLE students ADD COLUMN roster_photo text')
      run('export', resolve(directory, 'partial-photos.json'), urls[0], false)
      await source.query('ALTER TABLE students DROP COLUMN roster_photo')
      for (const pool of current) await migrate(pool, `neon/${rosterPhotos}`)
      run('compare', beforePhotos, urls[0])
      const photo =
        'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='
      await source.query('UPDATE teachers SET roster_photo = $1 WHERE id = $2', [photo, teacher])
      run('compare', beforePhotos, urls[0], false)
      await source.query('UPDATE students SET roster_photo = $1 WHERE id = $2', [photo, student])
      await migrate(source, `neon/${rosterPhotos}`)
      const beforePhones = resolve(directory, 'v28.json')
      run('export', beforePhones, urls[0])
      for (const pool of current) await migrate(pool, `neon/${primaryPhone}`)
      run('compare', beforePhones, urls[0])
      await source.query("UPDATE students SET unspecified_phone = '01005' WHERE id = $1", [student])
      run('compare', beforePhones, urls[0], false)
      for (const pool of current) {
        await migrate(pool, 'neon/' + parentVisibility)
        await migrate(pool, 'neon/' + contactAdmin)
      }
      await source.query('UPDATE courses SET visible_to_parents = false WHERE id = $1', [courseB])
      const currentFile = resolve(directory, 'v30.json')
      run('export', currentFile, urls[0])
      const currentBackup = z
        .object({
          version: z.literal(30),
          tables: z.array(
            z.object({ name: z.string(), rows: z.array(z.record(z.string(), z.json())) }),
          ),
        })
        .parse(JSON.parse(await readFile(currentFile, 'utf8')))
      expect(
        currentBackup.tables.find(({ name }) => name === 'public.course_enrollments')?.rows,
      ).toContainEqual(
        expect.objectContaining({ id: enrollmentA, practical: exactScore, theory: null }),
      )
      expect(
        currentBackup.tables.find(({ name }) => name === 'public.courses')?.rows,
      ).toContainEqual(
        expect.objectContaining({ id: courseB, points_enabled: false, visible_to_parents: false }),
      )
      expect(
        currentBackup.tables.find(({ name }) => name === 'public.app_accounts')?.rows,
      ).toContainEqual(
        expect.objectContaining({
          role: 'student',
          student_id: student,
          roster_provisioned: true,
          verified_phone: '+963995120073',
          roster_sign_in_phone: '+963995120073',
        }),
      )
      expect(
        currentBackup.tables.find(({ name }) => name === 'neon_auth.account')?.rows,
      ).toContainEqual(expect.objectContaining({ providerId: 'credential', password: null }))
      run('import', currentFile, urls[1])
      run('compare', currentFile, urls[1])
      expect(
        (await targets[0].query('SELECT roster_photo FROM students WHERE id = $1', [student]))
          .rows[0].roster_photo,
      ).toBe(photo)
      expect(
        (await targets[0].query('SELECT roster_photo FROM teachers WHERE id = $1', [teacher]))
          .rows[0].roster_photo,
      ).toBe(photo)
      expect(await pointsEnabled(targets[0])).toBe(false)
      expect(
        (
          await targets[0].query(
            'SELECT personal_phone, father_phone, mother_phone, other_phone, other_phone_label, unspecified_phone FROM students WHERE id = $1',
            [student],
          )
        ).rows,
      ).toEqual([
        {
          personal_phone: '01001',
          father_phone: '01002',
          mother_phone: '01003',
          other_phone: '01004',
          other_phone_label: 'Home',
          unspecified_phone: '01005',
        },
      ])
      const groups = await targets[0].query(
        `SELECT s.id, g.id AS group_id, g.name, g.course_id, g.teacher_id
         FROM students s JOIN groups g ON g.id = s.group_id WHERE s.id = ANY($1::uuid[])`,
        [[student, unassigned]],
      )
      expect(groups.rows).toHaveLength(2)
      expect(groups.rows).toEqual(
        expect.arrayContaining([
          {
            id: student,
            group_id: assignedGroup,
            name: 'Assigned',
            course_id: courseA,
            teacher_id: teacher,
          },
          {
            id: unassigned,
            group_id: unassignedGroup,
            name: 'No teacher',
            course_id: courseB,
            teacher_id: null,
          },
        ]),
      )
      expect(
        (
          await targets[0].query(
            'SELECT practical::text, theory::text, group_id FROM course_enrollments WHERE id = $1',
            [enrollmentA],
          )
        ).rows[0],
      ).toEqual({ practical: exactScore, theory: null, group_id: assignedGroup })
      await targets[0].query('UPDATE course_enrollments SET practical = $2 WHERE id = $1', [
        enrollmentA,
        '87.1234567890123456788',
      ])
      run('compare', currentFile, urls[1], false)
      run('compare', files[20], urls[0], false)

      run('import', files[20], urls[2])
      expect(
        (
          await targets[1].query(
            `SELECT g.teacher_id, c.name, c.open
         FROM students s JOIN groups g ON g.id = s.group_id JOIN courses c ON c.id = g.course_id
         WHERE s.id = $1`,
            [student],
          )
        ).rows,
      ).toEqual([{ teacher_id: teacher, name: 'Imported roster', open: false }])
      expect(
        (await targets[1].query('SELECT group_id FROM students WHERE id = $1', [unassigned])).rows,
      ).toEqual([{ group_id: null }])
      expect(
        (
          await targets[1].query(
            `SELECT a.role FROM app_accounts a JOIN neon_auth."user" u ON u.id::text = a.auth_user_id
         WHERE a.student_id = $1`,
            [unassigned],
          )
        ).rows,
      ).toEqual([{ role: 'student' }])
    } finally {
      await Promise.all(pools.map((pool) => pool.end()))
      for (const name of names) await admin.query(`DROP DATABASE IF EXISTS "${name}"`)
      await admin.end()
      await rm(directory, { recursive: true, force: true })
    }
  },
  // Each legacy version starts several CLI processes, which is slower on Windows.
  process.platform === 'win32' ? 300000 : 120000,
)
