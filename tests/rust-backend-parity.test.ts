import { expect, test } from 'vitest-runner'
import { createHash, randomBytes } from 'node:crypto'
import { readdir, readFile } from 'node:fs/promises'
import { Pool } from 'pg'
import { z } from 'zod'
import { listenFetch } from '../server/http'
import { gradeOperationSchema, gradePath, type GradeOperation } from '../shared/gradeSync'
import {
  neonAdminBoardSchema,
  neonSnapshotSchema,
  neonStudentAttendanceSchema,
} from '../shared/neon'
import { createIdentity } from './integration-identity'
import { startNodeIntegrationServer } from './integration-server'
import { startRustBackend } from './rust-backend-server'

const databaseUrl = process.env.TEST_RAILWAY_DATABASE_URL
const binary = process.env.TEST_RUST_SYNC_BINARY
const parity = databaseUrl && binary ? test : test.skip

parity(
  'Node and Rust independently save and replay grades on cloned PostgreSQL fixtures',
  async () => {
    if (!databaseUrl || !binary)
      throw new Error('A disposable database and Rust binary are required')
    const admin = new Pool({ connectionString: databaseUrl })
    const databases: string[] = []
    const prefix = `grade_parity_${randomBytes(8).toString('hex')}`
    const createDatabase = async (suffix: 'template' | 'node' | 'rust') => {
      const name = `${prefix}_${suffix}`
      const source = suffix === 'template' ? '' : ` TEMPLATE "${prefix}_template"`
      await admin.query(`CREATE DATABASE "${name}"${source}`)
      databases.push(name)
      const url = new URL(databaseUrl)
      url.pathname = `/${name}`
      return url.toString()
    }
    const administrator = crypto.randomUUID()
    const student = crypto.randomUUID()
    const course = crypto.randomUUID()
    const enrollment = crypto.randomUUID()
    const password = 'synthetic-grade-parity-password'
    const phone = '+12025550180'
    const secret = randomBytes(32).toString('hex')
    const preciseTheory = '87.1234567890123456789'
    const subject = crypto.randomUUID()
    try {
      const template = new Pool({ connectionString: await createDatabase('template') })
      try {
        for (const dir of ['railway', 'neon']) {
          for (const file of (await readdir(dir)).filter((file) => file.endsWith('.sql')).sort()) {
            const sql = await readFile(`${dir}/${file}`, 'utf8')
            await template.query(sql.replace(/^\uFEFF/u, ''))
          }
        }
        await createIdentity(template, 'Synthetic grade administrator', password, subject)
        await template.query(
          "INSERT INTO teachers (id, auth_user_id, name, access_mode) VALUES ($1,$2,'Synthetic grade administrator','read_write')",
          [administrator, subject],
        )
        await template.query(
          "INSERT INTO app_accounts (auth_user_id, role, teacher_id, verified_phone) VALUES ($1,'administrator',$2,$3)",
          [subject, administrator, phone],
        )
        await template.query("INSERT INTO students (id,name) VALUES ($1,'Synthetic learner')", [
          student,
        ])
        await template.query("INSERT INTO courses (id,name) VALUES ($1,'Synthetic course')", [
          course,
        ])
        await template.query(
          "INSERT INTO course_enrollments (id,course_id,student_id,practical,theory,notes) VALUES ($1,$2,$3,95,$4,'Before edit')",
          [enrollment, course, student, preciseTheory],
        )
      } finally {
        await template.end()
      }

      const baseTime = Date.now() + 100
      const operation = (fields: GradeOperation['fields'], offset: number): GradeOperation =>
        gradeOperationSchema.parse({
          kind: 'grade-edit',
          requestId: crypto.randomUUID(),
          editTime: new Date(baseTime + offset).toISOString(),
          id: enrollment,
          grant: { id: administrator, expiresAt: null },
          fields,
        })
      const note = operation({ notes: { previous: 'Before edit', next: 'After edit' } }, 0)
      const score = operation({ practical: { previous: 95, next: 1e-7 } }, 1)
      const clear = operation({ practical: { previous: 1e-7, next: null } }, 2)
      const stale = operation(
        { practical: { previous: 95, next: 20 }, notes: { previous: 'Before edit', next: 'Lost' } },
        120000,
      )
      const saved = [note, score, clear]
      for (const firstRuntime of ['node', 'rust'] as const) {
        const url = await createDatabase(firstRuntime)
        const pool = new Pool({ connectionString: url })
        let node: Awaited<ReturnType<typeof startNodeIntegrationServer>> | undefined
        let rust: Awaited<ReturnType<typeof startRustBackend>> | undefined
        try {
          node = await startNodeIntegrationServer(url, secret)
          const { origin } = node
          rust = await startRustBackend(binary, url, origin, secret)
          const [first, retry] =
            firstRuntime === 'node' ? [origin, rust.origin] : [rust.origin, origin]
          const login = await fetch(`${first}/api/auth/sign-in/phone`, {
            method: 'POST',
            headers: { origin, 'content-type': 'application/json' },
            body: JSON.stringify({ phone, password }),
          })
          expect(login.status).toBe(200)
          const cookie = login.headers
            .getSetCookie()
            .map((item) => item.split(';')[0])
            .join('; ')
          const send = async (endpoint: string, body: unknown) => {
            const response = await fetch(`${endpoint}${gradePath}`, {
              method: 'POST',
              headers: { origin, cookie, 'x-user-id': subject, 'content-type': 'application/json' },
              body: JSON.stringify(body),
            })
            expect(response.status).toBe(200)
            return response.json()
          }
          const grade = async () =>
            (
              await pool.query(
                'SELECT practical::text, theory::text, notes, edit_time, edit_id, edit_xid::text FROM course_enrollments WHERE id = $1',
                [enrollment],
              )
            ).rows[0]
          const receipts = async () =>
            (
              await pool.query(
                'SELECT request_id, fingerprint FROM grade_sync_receipts ORDER BY request_id',
              )
            ).rows
          expect(await receipts()).toEqual([])
          expect(await grade()).toMatchObject({
            practical: '95',
            theory: preciseTheory,
            notes: 'Before edit',
          })
          for (const [edit, practical] of [
            [note, '95'],
            [score, '0.0000001'],
            [clear, null],
          ] as const) {
            expect(await send(first, edit)).toEqual({ status: 'accepted' })
            expect(await grade(), `${firstRuntime} first write`).toMatchObject({
              practical,
              theory: preciseTheory,
              notes: 'After edit',
              edit_time: expect.any(Date),
              edit_id: edit.requestId,
            })
          }
          const committed = await grade()
          const expectedReceipts = saved
            .map((edit) => ({
              request_id: edit.requestId,
              fingerprint: createHash('sha256')
                .update(JSON.stringify([subject, edit]))
                .digest('hex'),
            }))
            .sort((a, b) => a.request_id.localeCompare(b.request_id))
          expect(await receipts()).toEqual(expectedReceipts)
          for (const edit of saved) expect(await send(retry, edit)).toEqual({ status: 'accepted' })
          expect(
            await send(retry, {
              ...note,
              fields: { notes: { previous: 'Before edit', next: 'Different' } },
            }),
          ).toEqual({ status: 'blocked' })
          expect(await send(first, stale)).toMatchObject({ status: 'conflict' })
          expect(await grade()).toEqual(committed)
          expect(await receipts()).toEqual(expectedReceipts)
        } finally {
          await Promise.all([rust?.close(), node?.close(), pool.end()])
        }
      }
    } finally {
      try {
        for (const name of databases.reverse())
          await admin.query(`DROP DATABASE "${name}" WITH (FORCE)`)
      } finally {
        await admin.end()
      }
    }
  },
  30_000,
)

parity(
  'Rust and Node return identical role-scoped reads and write outcomes',
  async () => {
    if (!databaseUrl || !binary)
      throw new Error('A disposable database and Rust binary are required')
    const pool = new Pool({ connectionString: databaseUrl })
    let node: Awaited<ReturnType<typeof startNodeIntegrationServer>> | undefined
    let rust: Awaited<ReturnType<typeof startRustBackend>> | undefined
    const uuid = () => crypto.randomUUID()
    const teacherId = uuid()
    const adminId = uuid()
    const studentId = uuid()
    const historicalId = uuid()
    const searchAlternate = uuid()
    const courseIds = Array.from({ length: 3 }, uuid)
    const enrollmentIds = Array.from({ length: 3 }, uuid)
    const publicCourseId = uuid()
    const removeQrStations = async () => {
      const stationCourses = [publicCourseId, courseIds[0]]
      await pool.query(
        'DELETE FROM qr_station_activity WHERE station_id IN (SELECT id FROM qr_scan_sessions WHERE course_id = ANY($1::uuid[]))',
        [stationCourses],
      )
      await pool.query('DELETE FROM qr_scan_sessions WHERE course_id = ANY($1::uuid[])', [
        stationCourses,
      ])
    }
    const globalOnlyCourseId = uuid()
    const publicEnrollmentId = uuid()
    const journeyStudents = [uuid(), uuid()].sort()
    const nameChecks = Array.from({ length: 12 }, uuid)
    const nameCheckEnrollment = uuid()
    const quickCourse = uuid()
    const quickLearner = uuid()
    const rejectedQuickLearner = uuid()
    const users: string[] = []
    const receipts: string[] = []
    const telegramGrants: string[] = []
    const trace = randomBytes(9).toString('base64url')
    const password = 'synthetic-parity-password'
    try {
      const secret = randomBytes(32).toString('hex')
      const telegramWorkerSecret = randomBytes(32).toString('hex')
      node = await startNodeIntegrationServer(databaseUrl, secret, telegramWorkerSecret)
      const { origin } = node
      rust = await startRustBackend(
        binary,
        databaseUrl,
        origin,
        secret,
        origin,
        telegramWorkerSecret,
      )
      const endpoints = [origin, rust.origin]
      for (const [role, id, phone] of [
        ['teacher', teacherId, '+12025550181'],
        ['administrator', adminId, '+12025550182'],
        ['student', studentId, '+12025550183'],
      ]) {
        const user = await createIdentity(pool, `Synthetic ${role}`, password)
        users.push(user)
        if (role === 'student') {
          await pool.query(
            "INSERT INTO students (id, teacher_id, name, group_name) VALUES ($1,$2,'Synthetic learner','Roster level')",
            [id, teacherId],
          )
        } else {
          await pool.query(
            "INSERT INTO teachers (id, auth_user_id, name, access_mode) VALUES ($1,$2,$3,'read_write')",
            [id, user, `Synthetic ${role}`],
          )
        }
        await pool.query(
          'INSERT INTO app_accounts (auth_user_id, role, teacher_id, student_id, verified_phone) VALUES ($1,$2,$3,$4,$5)',
          [user, role, role === 'student' ? null : id, role === 'student' ? id : null, phone],
        )
      }
      await pool.query("UPDATE groups SET name = 'Synthetic named group' WHERE teacher_id = $1", [
        teacherId,
      ])
      await pool.query(
        "INSERT INTO students (id,name,active) VALUES ($1,'Historical learner',false)",
        [historicalId],
      )
      for (const [index, name] of ['algebra', 'Álgebra', 'العربية'].entries()) {
        await pool.query('INSERT INTO courses (id,name) VALUES ($1,$2)', [courseIds[index], name])
        await pool.query(
          "INSERT INTO course_enrollments (id,course_id,student_id,level,practical,theory,notes,active) VALUES ($1,$2,$3,'',95,87.5,'Private grade note',$4)",
          [enrollmentIds[index], courseIds[index], studentId, index !== 2],
        )
      }
      const date = '2026-11-20'
      const early = uuid()
      const mark = (status: string | null, enrollmentId: string) => ({
        kind: 'attendance',
        studentId,
        date,
        status,
        enrollmentId,
      })
      const events = [
        { id: early, enrollment: enrollmentIds[0], payload: mark('early', enrollmentIds[0]) },
        { id: uuid(), enrollment: enrollmentIds[0], payload: mark(null, enrollmentIds[0]) },
        { id: uuid(), enrollment: enrollmentIds[1], payload: mark('excused', enrollmentIds[1]) },
        {
          id: uuid(),
          enrollment: null,
          payload: {
            kind: 'note',
            studentId,
            date,
            text: 'Private notebook note',
            tags: ['synthetic'],
          },
        },
      ]
      for (const { id, enrollment, payload } of events) {
        await pool.query(
          "INSERT INTO events (id,teacher_id,student_id,actor,client_time,payload,enrollment_id) VALUES ($1,$2,$3,'Synthetic teacher','2026-11-20T06:05:04.123456Z',$4,$5)",
          [id, teacherId, studentId, payload, enrollment],
        )
      }

      await pool.query("INSERT INTO courses (id,name) VALUES ($1,'رجال الفجر')", [publicCourseId])
      await pool.query(
        'INSERT INTO course_enrollments (id,course_id,student_id) VALUES ($1,$2,$3)',
        [publicEnrollmentId, publicCourseId, studentId],
      )
      await pool.query(
        "INSERT INTO events (id,teacher_id,student_id,actor,client_time,payload,enrollment_id) VALUES ($1,$2,$3,'Synthetic teacher',now(),$4,$5)",
        [uuid(), teacherId, studentId, mark('late', publicEnrollmentId), publicEnrollmentId],
      )
      await pool.query("UPDATE students SET father_name = 'Parent' WHERE id = $1", [studentId])
      await pool.query(
        "INSERT INTO students (id, name, father_name, active) VALUES ($1, 'Synthetic learner', 'Other parent', false)",
        [nameChecks[6]],
      )
      const publicResponse = await fetch(`${rust.origin}/api/public/dawn-attendance`)
      expect(publicResponse.status).toBe(200)
      expect(publicResponse.headers.get('cache-control')).toBe('no-store')
      expect(await publicResponse.json()).toEqual({ attendance: [{ rank: 1, presentDays: 1 }] })
      const trend = await fetch(`${rust.origin}/api/public/dawn-attendance-trend`)
      expect(trend.status).toBe(200)
      expect(trend.headers.get('cache-control')).toBe('no-store')
      expect(await trend.json()).toEqual({ attendance: [{ date, present: 1 }] })
      const requestSignIn = (phone: string, endpoint: string) =>
        fetch(`${endpoint}/api/auth/sign-in/phone`, {
          method: 'POST',
          headers: { origin, 'Content-Type': 'application/json' },
          body: JSON.stringify({ phone, password }),
        })
      const signIn = async (phone: string, userId: string, endpoint = origin) => {
        const response = await requestSignIn(phone, endpoint)
        expect(response.status).toBe(200)
        const cookie = response.headers
          .getSetCookie()
          .map((item) => item.split(';')[0])
          .join('; ')
        return { origin, cookie, 'x-user-id': userId }
      }
      const teacher = await signIn('+12025550181', users[0])
      const admin = await signIn('+12025550182', users[1])
      const originalPhone = '+12025550183'
      let student = await signIn(originalPhone, users[2])
      const search = `${rust.origin}/api/student-search`
      const queryHash = createHash('sha256').update(`synthetic-search-${trace}`).digest('hex')
      const vote = { queryHash, studentId, observedAt: Date.now() }
      const submit = (headers: typeof teacher, votes: unknown) =>
        fetch(search, {
          method: 'POST',
          headers: { ...headers, 'Content-Type': 'application/json' },
          body: JSON.stringify({ votes }),
        })
      const hintSchema = z.object({
        hints: z.array(
          z.strictObject({
            queryHash: z.string(),
            studentId: z.uuid(),
            weight: z.number().gt(0).max(1),
          }),
        ),
      })
      const sharedHints = async () => {
        const response = await fetch(search, { headers: admin })
        expect(response.status).toBe(200)
        expect(response.headers.get('cache-control')).toContain('no-store')
        return hintSchema
          .parse(await response.json())
          .hints.filter((hint) => hint.queryHash === queryHash)
      }
      expect((await fetch(search)).status).toBe(401)
      expect((await fetch(search, { headers: student })).status).toBe(403)
      expect((await submit(student, [vote])).status).toBe(403)
      expect((await submit({ ...teacher, origin: 'https://foreign.invalid' }, [vote])).status).toBe(
        403,
      )
      expect((await submit(teacher, [{ ...vote, queryHash: 'raw name' }])).status).toBe(400)
      expect(await sharedHints()).toEqual([])

      const firstVote = await submit(teacher, [vote, { ...vote, studentId: uuid() }])
      expect(firstVote.status).toBe(200)
      expect(await firstVote.json()).toEqual({ accepted: true })
      const learned = await sharedHints()
      expect(learned).toEqual([{ queryHash, studentId, weight: expect.any(Number) }])
      expect((await submit(teacher, [vote])).status).toBe(200)
      expect(await sharedHints()).toEqual(learned)
      await pool.query("INSERT INTO students (id,name) VALUES ($1,'Synthetic search alternate')", [
        searchAlternate,
      ])
      const later = { ...vote, studentId: searchAlternate, observedAt: vote.observedAt + 1 }
      expect((await submit(teacher, [later])).status).toBe(200)
      expect((await submit(teacher, [vote])).status).toBe(200)
      expect(await sharedHints()).toEqual([
        { queryHash, studentId: searchAlternate, weight: learned[0].weight },
      ])
      await pool.query('UPDATE app_accounts SET active = false WHERE auth_user_id = $1', [users[0]])
      expect(await sharedHints()).toEqual([])
      await pool.query('UPDATE app_accounts SET active = true WHERE auth_user_id = $1', [users[0]])
      await pool.query('DELETE FROM students WHERE id = $1', [searchAlternate])
      const namedRace = `${rust.origin}/api/dawn-attendance`
      const dawnReport = `${rust.origin}/api/dawn-report`
      expect((await fetch(namedRace)).status).toBe(401)
      expect((await fetch(namedRace, { headers: student })).status).toBe(403)
      expect((await fetch(dawnReport)).status).toBe(401)
      expect((await fetch(dawnReport, { headers: student })).status).toBe(403)
      expect(
        (await fetch(namedRace, { headers: { ...teacher, 'x-user-id': users[1] } })).status,
      ).toBe(401)
      for (const headers of [admin, teacher]) {
        const response = await fetch(namedRace, { headers })
        expect(response.status).toBe(200)
        expect(response.headers.get('cache-control')).toContain('no-store')
        expect(await response.json()).toEqual({
          attendance: [{ rank: 1, presentDays: 1, displayName: 'Synthetic Parent learner' }],
        })
        const report = await fetch(dawnReport, { headers })
        expect(report.status).toBe(200)
        expect(report.headers.get('cache-control')).toContain('no-store')
        expect(await report.json()).toEqual({
          attendance: [{ rank: 1, presentDays: 1, name: 'Synthetic Parent learner' }],
        })
      }

      const adminJourney = `${rust.origin}/api/admin/dawn-attendance-journey`
      const journeyDetail = (id: string) => `${adminJourney}?studentId=${id}`
      const journeyExport = (days: number) => `${adminJourney}?exportDays=${days}`
      const missedReport = (day: string) => `${adminJourney}?missedDate=${day}`
      const dawnMilestones = `${adminJourney}?milestones=1`
      for (const url of [
        adminJourney,
        journeyDetail(studentId),
        journeyExport(30),
        missedReport(date),
        dawnMilestones,
      ]) {
        expect((await fetch(url)).status).toBe(401)
        expect((await fetch(url, { headers: { ...admin, 'x-user-id': users[0] } })).status).toBe(
          401,
        )
        expect((await fetch(url, { headers: teacher })).status).toBe(403)
        expect((await fetch(url, { headers: student })).status).toBe(403)
      }
      for (const query of [
        'studentId=',
        'studentId=bad',
        `id=${studentId}`,
        `studentId=${studentId}&studentId=${studentId}`,
        'exportDays=',
        'exportDays=0',
        'exportDays=31',
        'exportDays=-1',
        'exportDays=5.5',
        'exportDays=5e0',
        'exportDays=%2B5',
        'exportDays=999999999999999999999',
        'exportDays=6&exportDays=7',
        `exportDays=6&studentId=${studentId}`,
        `studentId=${studentId}&exportDays=6`,
        'missedDate=',
        'missedDate=2026-02-29',
        'missedDate=2026-11-2',
        `missedDate=${date}&exportDays=6`,
        'milestones=2',
        'milestones=1&exportDays=6',
      ]) {
        expect((await fetch(`${adminJourney}?${query}`, { headers: admin })).status).toBe(400)
      }
      const snapshot = await fetch(adminJourney, { headers: admin })
      expect(snapshot.status).toBe(200)
      expect(snapshot.headers.get('cache-control')).toContain('no-store')
      expect(await snapshot.json()).toEqual({
        dates: [date],
        students: [{ id: studentId, pattern: '1' }],
      })
      const detail = await fetch(journeyDetail(studentId), { headers: admin })
      expect(detail.status).toBe(200)
      expect(detail.headers.get('cache-control')).toContain('no-store')
      expect(await detail.json()).toEqual({
        student: { name: 'Synthetic learner', group: null },
      })
      const initialExport = await fetch(journeyExport(30), { headers: admin })
      expect(initialExport.status).toBe(200)
      expect(initialExport.headers.get('cache-control')).toContain('no-store')
      expect(await initialExport.json()).toEqual({
        dates: [date],
        patterns: { '1': 1 },
      })
      const milestones = await fetch(dawnMilestones, { headers: admin })
      expect(milestones.status).toBe(200)
      expect(milestones.headers.get('cache-control')).toContain('no-store')
      expect(await milestones.json()).toEqual({ dates: [date], students: [] })
      await pool.query(
        'UPDATE app_accounts SET invitation_request_id = $2, invitation_requires_setup = true WHERE auth_user_id = $1',
        [users[1], uuid()],
      )
      expect((await fetch(journeyDetail(studentId), { headers: admin })).status).toBe(403)
      await pool.query(
        'UPDATE app_accounts SET invitation_request_id = NULL, invitation_requires_setup = false WHERE auth_user_id = $1',
        [users[1]],
      )
      await pool.query("UPDATE teachers SET access_mode = 'write_only' WHERE id = $1", [adminId])
      expect((await fetch(adminJourney, { headers: admin })).status).toBe(403)
      await pool.query("UPDATE teachers SET access_mode = 'read_only' WHERE id = $1", [adminId])
      expect((await fetch(adminJourney, { headers: admin })).status).toBe(200)
      await pool.query("UPDATE teachers SET access_mode = 'read_write' WHERE id = $1", [adminId])
      const expectHiddenJourneyStudent = async (id: string) => {
        const response = await fetch(journeyDetail(id), { headers: admin })
        expect(response.status).toBe(200)
        expect(await response.json()).toEqual({ student: null })
      }
      await expectHiddenJourneyStudent(uuid())
      await expectHiddenJourneyStudent(historicalId)
      await pool.query(
        "INSERT INTO students (id,name) SELECT id, 'Journey learner' FROM unnest($1::uuid[]) AS learner(id)",
        [journeyStudents],
      )
      await expectHiddenJourneyStudent(journeyStudents[0])
      await pool.query(
        'INSERT INTO course_enrollments (id,course_id,student_id) SELECT gen_random_uuid(), $1, id FROM unnest($2::uuid[]) AS learner(id)',
        [publicCourseId, [...journeyStudents].reverse()],
      )
      const latestDates = [
        '2026-11-21',
        '2026-11-22',
        '2026-11-23',
        '2026-11-24',
        '2026-11-25',
        '2026-11-26',
      ]
      await pool.query(
        `INSERT INTO events (id,teacher_id,student_id,actor,client_time,payload,enrollment_id)
         SELECT gen_random_uuid(), $1, ce.student_id, 'Synthetic teacher', now(),
                jsonb_build_object('kind','attendance','studentId',ce.student_id,'date',day,'status','present','enrollmentId',ce.id), ce.id
         FROM course_enrollments ce CROSS JOIN unnest($2::text[]) AS dates(day)
         WHERE ce.course_id = $3 AND ce.student_id = ANY($4::uuid[])`,
        [teacherId, latestDates, publicCourseId, journeyStudents],
      )
      const updatedSnapshot = await fetch(adminJourney, { headers: admin })
      expect(updatedSnapshot.status).toBe(200)
      expect(await updatedSnapshot.json()).toEqual({
        dates: latestDates.slice(-5),
        students: journeyStudents.map((id) => ({ id, pattern: '11111' })),
      })
      for (const [days, expected] of [
        [1, { dates: latestDates.slice(-1), patterns: { '1': 2 } }],
        [6, { dates: latestDates, patterns: { '111111': 2 } }],
        [30, { dates: [date, ...latestDates], patterns: { '0111111': 2, '1000000': 1 } }],
      ] satisfies [number, object][]) {
        const exported = await fetch(journeyExport(days), { headers: admin })
        expect(exported.status).toBe(200)
        expect(exported.headers.get('cache-control')).toContain('no-store')
        expect(await exported.json()).toEqual(expected)
      }
      const publicJourney = `${rust.origin}/api/public/dawn-attendance-journey`
      const publicJourneyBody = { dates: latestDates.slice(-5), patterns: { '11111': 2 } }
      const cappedJourney = await fetch(`${publicJourney}?exportDays=30`, { headers: admin })
      expect(cappedJourney.status).toBe(200)
      expect(cappedJourney.headers.get('cache-control')).toBe('no-store')
      expect(await cappedJourney.json()).toEqual(publicJourneyBody)
      const anonymousJourney = await fetch(publicJourney)
      expect(anonymousJourney.status).toBe(200)
      expect(await anonymousJourney.json()).toEqual(publicJourneyBody)
      const publicWithStudentId = await fetch(`${publicJourney}?studentId=${studentId}`, {
        headers: admin,
      })
      expect(publicWithStudentId.status).toBe(200)
      expect(await publicWithStudentId.json()).toEqual(publicJourneyBody)
      await expectHiddenJourneyStudent(studentId)
      const withoutGroup = await fetch(journeyDetail(journeyStudents[0]), { headers: admin })
      expect(withoutGroup.status).toBe(200)
      expect(await withoutGroup.json()).toEqual({
        student: { name: 'Journey learner', group: null },
      })
      const expectMissed = async (
        day: string,
        students: { name: string; group: string | null }[] | null,
      ) => {
        const response = await fetch(missedReport(day), { headers: admin })
        expect(response.status).toBe(200)
        expect(response.headers.get('cache-control')).toContain('no-store')
        expect(await response.json()).toEqual({ students })
      }
      await expectMissed(latestDates[0], null)
      await expectMissed(latestDates[1], [])
      await pool.query(
        `WITH named AS (INSERT INTO groups(id,course_id,name) VALUES(gen_random_uuid(),$1,'Journey group') RETURNING id) UPDATE course_enrollments SET group_id=(SELECT id FROM named) WHERE course_id=$1 AND student_id=$2`,
        [publicCourseId, journeyStudents[0]],
      )
      await pool.query(
        `INSERT INTO events (id,teacher_id,student_id,actor,client_time,payload,enrollment_id)
         SELECT gen_random_uuid(), $1, ce.student_id, 'Synthetic teacher', now(),
                jsonb_build_object('kind','attendance','studentId',ce.student_id,'date',day,'status',status,'enrollmentId',ce.id), ce.id
         FROM course_enrollments ce CROSS JOIN (VALUES ($4::text,'absent'), ($5::text,'excused')) AS marks(day,status)
         WHERE ce.course_id = $2 AND ce.student_id = $3`,
        [teacherId, publicCourseId, journeyStudents[0], latestDates[3], latestDates[4]],
      )
      const missed = [{ name: 'Journey learner', group: 'Journey group' }]
      await expectMissed(latestDates[3], missed)
      await expectMissed(latestDates[4], missed)
      await expectMissed(latestDates[5], [])
      await pool.query('UPDATE students SET active = false WHERE id = $1', [journeyStudents[0]])
      await expectHiddenJourneyStudent(journeyStudents[0])
      await expectMissed(latestDates[3], [])
      await pool.query(
        'UPDATE course_enrollments SET active = false WHERE course_id = $1 AND student_id = $2',
        [publicCourseId, journeyStudents[1]],
      )
      await expectHiddenJourneyStudent(journeyStudents[1])

      const milestoneDates = Array.from(
        { length: 10 },
        (_, index) => `2026-11-${String(index + 1).padStart(2, '0')}`,
      )
      await pool.query(
        `UPDATE students SET name = CASE WHEN id = $1 THEN 'Ziad earlier' ELSE 'Adil later' END
         WHERE id = $1 OR id = $2`,
        journeyStudents,
      )
      await pool.query(
        `INSERT INTO events (id,teacher_id,student_id,actor,client_time,received_at,payload,enrollment_id)
         SELECT gen_random_uuid(), $1, ce.student_id, 'Synthetic teacher', now(),
                (day::date + CASE WHEN ce.student_id = $4 THEN TIME '05:10' ELSE TIME '05:50' END) AT TIME ZONE 'Asia/Damascus',
                jsonb_build_object('kind','attendance','studentId',ce.student_id,'date',day,'status','present','enrollmentId',ce.id), ce.id
         FROM course_enrollments ce CROSS JOIN unnest($2::text[]) AS dates(day)
         WHERE ce.course_id = $3 AND ce.student_id IN ($4, $5)`,
        [teacherId, milestoneDates, publicCourseId, ...journeyStudents],
      )
      const publicMilestonesUrl = `${rust.origin}/api/public/dawn-milestones`
      const publicMilestones = await fetch(publicMilestonesUrl)
      expect(publicMilestones.status).toBe(200)
      expect(publicMilestones.headers.get('cache-control')).toBe('no-store')
      const firstMilestones = {
        dates: milestoneDates,
        students: [
          { name: 'Ziad earlier', days: 10 },
          { name: 'Adil later', days: 10 },
        ],
      }
      expect(await publicMilestones.json()).toEqual(firstMilestones)
      const publicPeriods = await fetch(`${publicMilestonesUrl}?periods=1`)
      expect(publicPeriods.status).toBe(200)
      expect(publicPeriods.headers.get('cache-control')).toBe('no-store')
      expect(await publicPeriods.json()).toEqual({
        all: {
          dates: [...milestoneDates, date, ...latestDates],
          students: [{ name: 'Adil later', days: 16 }],
        },
        periods: [
          firstMilestones,
          { dates: [date, ...latestDates], students: [{ name: 'Adil later', days: 6 }] },
        ],
      })
      const otherMilestones = await fetch(`${publicMilestonesUrl}?periods=1&studentId=${studentId}`)
      expect(otherMilestones.status).toBe(200)
      expect(await otherMilestones.json()).toEqual(firstMilestones)
      const adminMilestones = await fetch(dawnMilestones, { headers: admin })
      expect(adminMilestones.status).toBe(200)
      expect(await adminMilestones.json()).toEqual(firstMilestones)
      expect((await fetch(publicMilestonesUrl, { method: 'POST' })).status).toBe(405)

      // Publication can be revoked while the public reports are still cached.
      const publishDawn = (visible: boolean) =>
        pool.query('UPDATE courses SET visible_to_parents = $2 WHERE id = $1', [
          publicCourseId,
          visible,
        ])
      await publishDawn(false)
      const emptyMilestones = { dates: [], students: [] }
      for (const [url, empty] of [
        [publicResponse.url, { attendance: [] }],
        [trend.url, { attendance: [] }],
        [publicJourney, { dates: [], patterns: {} }],
        [publicMilestonesUrl, emptyMilestones],
        [publicPeriods.url, { all: emptyMilestones, periods: [] }],
      ] as const) {
        const hidden = await fetch(url)
        expect(hidden.status).toBe(200)
        expect(hidden.headers.get('cache-control')).toBe('no-store')
        expect(await hidden.json()).toEqual(empty)
      }
      expect(await (await fetch(dawnMilestones, { headers: admin })).json()).toEqual(
        firstMilestones,
      )
      await publishDawn(true)
      expect(await (await fetch(publicMilestonesUrl)).json()).toEqual(firstMilestones)

      await pool.query('DELETE FROM events WHERE student_id = ANY($1::uuid[])', [journeyStudents])
      await pool.query('DELETE FROM course_enrollments WHERE student_id = ANY($1::uuid[])', [
        journeyStudents,
      ])
      await pool.query('DELETE FROM students WHERE id = ANY($1::uuid[])', [journeyStudents])

      const qr = `ABQ1.${randomBytes(16).toString('base64url')}`
      await pool.query('UPDATE students SET qr_token = $2, qr_revision = 1 WHERE id = $1', [
        studentId,
        qr,
      ])
      const rustOrigin = rust.origin
      const qrSessions = `${rustOrigin}/api/attendance/qr/sessions`
      const postQr = (url: string, body: object, principal: Record<string, string> = teacher) =>
        fetch(url, {
          method: 'POST',
          headers: { ...principal, 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        })
      const started = await postQr(qrSessions, {
        courseId: publicCourseId,
        date: '2026-11-21',
        mode: 'handheld',
      })
      expect(started.status).toBe(200)
      const { sessionId } = z.object({ sessionId: z.uuid() }).parse(await started.json())
      const trustOn = { action: 'set_auto_approve', autoApprove: true }
      expect((await postQr(`${qrSessions}/${sessionId}/station`, trustOn)).status).toBe(403)
      for (const _ of [1, 2]) {
        const scan = await postQr(`${qrSessions}/${sessionId}/scan`, { sequence: 1, qr })
        expect(scan.status).toBe(200)
        expect(await scan.json()).toEqual({
          outcome: 'saved',
          studentName: 'Synthetic Parent learner',
        })
      }

      const {
        rows: [{ today, yesterday }],
      } = await pool.query<{ today: string; yesterday: string }>(
        `SELECT day::text AS today, (day-1)::text AS yesterday
         FROM (SELECT (statement_timestamp() AT TIME ZONE 'Asia/Damascus')::date AS day) damascus`,
      )
      const stationBase = `${rust.origin}/attendance-station`
      const progressUrl = `${stationBase}/progress`
      expect((await fetch(progressUrl, { headers: admin })).status).toBe(401)
      const stationSchema = z.object({
        sessionId: z.uuid(),
        name: z.string().min(1),
        enabled: z.boolean(),
        autoApprove: z.boolean(),
        paired: z.boolean(),
        pairingCode: z.string().length(10),
        magicCode: z.base64url().length(43),
      })
      const createStation = async () => {
        const response = await postQr(
          qrSessions,
          {
            courseId: publicCourseId,
            date: today,
            mode: 'mounted',
          },
          admin,
        )
        expect(response.status).toBe(200)
        return stationSchema.parse(await response.json())
      }
      const [gate, hall] = await Promise.all([createStation(), createStation()])
      expect(gate.sessionId).not.toBe(hall.sessionId)
      expect([gate.autoApprove, hall.autoApprove]).toEqual([false, false])
      const competitionUrl = `${rust.origin}/api/attendance/qr/competition?courseId=${publicCourseId}`
      const competitionStationSchema = z.strictObject({
        name: z.string(),
        active: z.boolean(),
        today: z.number(),
        yesterday: z.number(),
        total: z.number(),
        todayRank: z.number().nullable(),
        yesterdayRank: z.number().nullable(),
        totalRank: z.number().nullable(),
      })
      const competitionDatesSchema = z.strictObject({
        today: z.iso.date(),
        yesterday: z.iso.date(),
      })
      const competitionSchema = competitionDatesSchema.extend({
        stations: z.array(competitionStationSchema.extend({ sessionId: z.uuid() })),
      })
      const progressTotalsSchema = z.strictObject({
        today: z.number(),
        yesterday: z.number(),
        rank: z.number().nullable(),
        rankedStations: z.number(),
      })
      const progressSchema = progressTotalsSchema.extend({
        competition: competitionDatesSchema.extend({
          stations: z.array(competitionStationSchema.extend({ current: z.boolean() })),
        }),
      })
      const readProgress = async (cookie: string) => {
        const response = await fetch(progressUrl, {
          headers: { cookie },
          signal: AbortSignal.timeout(3000),
        })
        expect(response.status).toBe(200)
        expect(response.headers.get('cache-control')).toBe('no-store')
        return progressSchema.parse(await response.json())
      }
      const readCompetition = async (principal = teacher) => {
        const response = await fetch(competitionUrl, {
          headers: principal,
          signal: AbortSignal.timeout(3000),
        })
        expect(response.status).toBe(200)
        expect(response.headers.get('cache-control')).toBe('no-store')
        return competitionSchema.parse(await response.json())
      }
      const expectProgress = async (
        cookie: string,
        pairedId: string,
        standings: z.infer<typeof competitionSchema>,
        expected: z.infer<typeof progressTotalsSchema>,
      ) => {
        const { competition, ...totals } = await readProgress(cookie)
        expect(totals).toEqual(expected)
        expect(competition).toEqual({
          today,
          yesterday,
          stations: standings.stations.map(({ sessionId, ...station }) => ({
            ...station,
            current: sessionId === pairedId,
          })),
        })
        expect(competition.stations.filter(({ current }) => current)).toEqual([
          expect.objectContaining({
            today: totals.today,
            yesterday: totals.yesterday,
            todayRank: totals.rank,
          }),
        ])
        expect(
          competition.stations.filter(({ active, today }) => active && today > 0),
        ).toHaveLength(totals.rankedStations)
        return competition.stations
      }
      expect((await fetch(competitionUrl)).status).toBe(401)
      expect((await fetch(competitionUrl, { headers: student })).status).toBe(403)
      expect(
        (
          await fetch(`${rust.origin}/api/attendance/qr/competition?courseId=invalid`, {
            headers: teacher,
          })
        ).status,
      ).toBe(400)
      expect(
        (
          await fetch(`${rust.origin}/api/attendance/qr/competition?courseId=${uuid()}`, {
            headers: teacher,
          })
        ).status,
      ).toBe(404)
      const emptyCompetition = await fetch(
        `${rust.origin}/api/attendance/qr/competition?courseId=${courseIds[0]}`,
        { headers: admin },
      )
      expect(await emptyCompetition.json()).toEqual({ today, yesterday, stations: [] })
      expect(await readCompetition(admin)).toEqual(await readCompetition())
      await pool.query("UPDATE teachers SET access_mode = 'read_only' WHERE id = $1", [adminId])
      await pool.query("UPDATE teachers SET access_mode = 'read_only' WHERE id = $1", [teacherId])
      expect(await readCompetition(admin)).toEqual(await readCompetition())
      await pool.query("UPDATE teachers SET access_mode = 'read_write' WHERE id = $1", [adminId])
      await pool.query("UPDATE teachers SET access_mode = 'read_write' WHERE id = $1", [teacherId])
      const stationList = `${qrSessions}?courseId=${publicCourseId}&date=${today}`
      const listed = await fetch(stationList, { headers: admin })
      expect(listed.status).toBe(200)
      const stationRows = z.object({ stations: z.array(z.record(z.string(), z.unknown())) })
      expect(stationRows.parse(await listed.json()).stations).toEqual(
        expect.arrayContaining(
          [gate, hall].map(({ sessionId, name }) =>
            expect.objectContaining({
              sessionId,
              name,
              enabled: true,
              paired: false,
              autoApprove: false,
            }),
          ),
        ),
      )
      const otherList = await fetch(stationList, { headers: teacher })
      expect(otherList.status).toBe(403)
      expect(
        (await postQr(qrSessions, { courseId: publicCourseId, date: today, mode: 'mounted' }))
          .status,
      ).toBe(403)
      const updateGate = (action: object, principal: Record<string, string> = admin) =>
        postQr(`${qrSessions}/${gate.sessionId}/station`, action, principal)
      const gateName = 'الباب الرئيسي'
      const renamed = await updateGate({ action: 'rename', name: gateName })
      expect(renamed.status).toBe(200)
      expect(await renamed.json()).toMatchObject({ name: gateName })

      const pairStation = (code: string, cookie?: string) =>
        fetch(`${stationBase}/pair`, {
          method: 'POST',
          headers: { origin, 'Content-Type': 'application/json', ...(cookie && { cookie }) },
          body: JSON.stringify({ code }),
        })
      const pairing = z.object({ pairingId: z.base64url().length(43) })
      const connectStation = async (code: string) => {
        const response = await pairStation(code)
        expect(response.status).toBe(200)
        const cookie = response.headers
          .getSetCookie()
          .map((item) => item.split(';')[0])
          .join('; ')
        const body: unknown = await response.json()
        const { pairingId } = pairing.parse(body)
        const token = cookie.split('=')[1]
        expect(token).toBeTruthy()
        expect(pairingId).not.toBe(token)
        expect(pairingId).not.toBe(createHash('sha256').update(token).digest('base64url'))
        expect(body).not.toHaveProperty('magicCode')
        return { cookie, pairingId }
      }
      const { cookie: gateCookie, pairingId: gatePairing } = await connectStation(gate.pairingCode)
      const { cookie: hallCookie, pairingId: hallPairing } = await connectStation(hall.pairingCode)
      expect((await updateGate(trustOn, teacher)).status).toBe(403)
      expect((await updateGate(trustOn, { cookie: gateCookie, origin })).status).toBe(401)
      expect((await updateGate({ action: 'set_auto_approve', autoApprove: 'true' })).status).toBe(
        400,
      )
      expect(gatePairing).not.toBe(hallPairing)
      expect((await pairStation(gate.pairingCode)).status).toBe(410)
      expect((await updateGate({ action: 'set_enabled', enabled: false })).status).toBe(200)
      const gateStatus = await fetch(`${stationBase}/status`, { headers: { cookie: gateCookie } })
      expect(gateStatus.status).toBe(200)
      expect(await gateStatus.json()).toMatchObject({
        enabled: false,
        name: gateName,
        pairingId: gatePairing,
      })
      const locks = await pool.connect()
      try {
        await locks.query('BEGIN')
        await locks.query(
          `SELECT 1 FROM app_accounts a JOIN teachers t ON t.id=a.teacher_id
           JOIN qr_scan_sessions q ON q.owner_id=a.auth_user_id
           JOIN courses c ON c.id=q.course_id WHERE q.id=$1 FOR UPDATE OF a,t,q,c`,
          [gate.sessionId],
        )
        const zeroStandings = await readCompetition()
        const zeroProgress = await expectProgress(gateCookie, gate.sessionId, zeroStandings, {
          today: 0,
          yesterday: 0,
          rank: null,
          rankedStations: 0,
        })
        expect(zeroProgress).toHaveLength(2)
        expect(zeroProgress).toEqual(
          expect.arrayContaining([
            expect.objectContaining({
              name: gateName,
              active: true,
              current: true,
              today: 0,
              yesterday: 0,
              total: 0,
              todayRank: null,
              yesterdayRank: null,
              totalRank: null,
            }),
            expect.objectContaining({ name: hall.name, current: false }),
          ]),
        )
      } finally {
        await locks.query('ROLLBACK')
        locks.release()
      }
      await pool.query('UPDATE courses SET open=false WHERE id=$1', [publicCourseId])
      expect((await fetch(progressUrl, { headers: { cookie: gateCookie } })).status).toBe(410)
      await pool.query('UPDATE courses SET open=true WHERE id=$1', [publicCourseId])
      const scanStation = (
        cookie: string,
        sequence = 1,
        date = today,
        card = qr,
        pairingId = cookie === gateCookie ? gatePairing : hallPairing,
      ) =>
        fetch(`${stationBase}/scan`, {
          method: 'POST',
          headers: { origin, cookie, 'Content-Type': 'application/json' },
          body: JSON.stringify({ sequence, qr: card, date, pairingId }),
        })
      const reviewUrl = (stationId: string) => `${qrSessions}/${stationId}/review`
      const reviewPage = z.object({
        entries: z.array(
          z.object({ id: z.string(), date: z.iso.date(), studentName: z.string().nullable() }),
        ),
        pendingCount: z.number().int(),
        through: z.string().nullable(),
      })
      const readReview = async (stationId: string, principal = admin) => {
        const response = await fetch(reviewUrl(stationId), { headers: principal })
        expect(response.status).toBe(200)
        expect(response.headers.get('cache-control')).toBe('no-store')
        return reviewPage.parse(await response.json())
      }
      const decide = async (stationId: string, body: object, principal = admin) => {
        const response = await postQr(reviewUrl(stationId), body, principal)
        expect(response.status).toBe(200)
        return z
          .object({ approved: z.number(), rejected: z.number(), skipped: z.number() })
          .parse(await response.json())
      }
      const attendanceDates = async (dates: string[]) =>
        (
          await pool.query<{ date: string; status: string }>(
            "SELECT payload->>'date' AS date,payload->>'status' AS status FROM events WHERE enrollment_id=$1 AND payload->>'date'=ANY($2::text[]) ORDER BY payload->>'date'",
            [publicEnrollmentId, dates],
          )
        ).rows
      expect((await scanStation(gateCookie)).status).toBe(423)
      expect((await scanStation(hallCookie, 1, today, qr, gatePairing)).status).toBe(409)
      expect((await readReview(hall.sessionId)).pendingCount).toBe(0)
      const hallScan = await scanStation(hallCookie, 1, today, qr, hallPairing)
      expect(hallScan.status).toBe(200)
      expect(await hallScan.json()).toEqual({ outcome: 'submitted' })
      expect((await updateGate({ action: 'set_enabled', enabled: true })).status).toBe(200)
      const gateScan = await scanStation(gateCookie)
      expect(gateScan.status).toBe(200)
      expect(await gateScan.json()).toEqual({ outcome: 'submitted' })
      expect(await attendanceDates([today])).toEqual([])
      expect((await fetch(reviewUrl(hall.sessionId), { headers: teacher })).status).toBe(403)
      expect(
        (await fetch(reviewUrl(hall.sessionId), { headers: { cookie: hallCookie } })).status,
      ).toBe(401)
      expect(await (await scanStation(hallCookie, 2)).json()).toEqual({ outcome: 'submitted' })
      const firstHallQueue = await readReview(hall.sessionId)
      expect(firstHallQueue.pendingCount).toBe(1)
      expect(firstHallQueue.entries[0]).toMatchObject({
        date: today,
        studentName: 'Synthetic Parent learner',
      })
      const firstHallRecord = { kind: 'record', id: firstHallQueue.entries[0].id }
      expect(
        (
          await postQr(
            reviewUrl(hall.sessionId),
            { decision: 'approve', target: firstHallRecord },
            teacher,
          )
        ).status,
      ).toBe(403)
      expect(
        await decide(hall.sessionId, { decision: 'reject', target: firstHallRecord }),
      ).toMatchObject({ rejected: 1 })
      expect(await attendanceDates([today])).toEqual([])
      expect(await (await scanStation(hallCookie, 3)).json()).toEqual({ outcome: 'submitted' })
      const secondHallQueue = await readReview(hall.sessionId)
      const approveHall = {
        decision: 'approve',
        target: { kind: 'record', id: secondHallQueue.entries[0].id },
      }
      expect((await scanStation(hallCookie, 3, today, qr, hallPairing)).status).toBe(200)
      const approvals = await Promise.all([
        decide(hall.sessionId, approveHall),
        decide(hall.sessionId, approveHall),
      ])
      expect(approvals.map(({ approved }) => approved).sort()).toEqual([0, 1])
      expect(await attendanceDates([today])).toEqual([{ date: today, status: 'present' }])
      const chart = await readCompetition()
      expect(chart).toMatchObject({ today, yesterday })
      await expectProgress(hallCookie, hall.sessionId, chart, {
        today: 1,
        yesterday: 0,
        rank: 1,
        rankedStations: 1,
      })
      await expectProgress(gateCookie, gate.sessionId, chart, {
        today: 0,
        yesterday: 0,
        rank: null,
        rankedStations: 1,
      })
      const extraResponse = await postQr(
        qrSessions,
        { courseId: publicCourseId, date: today, mode: 'mounted' },
        admin,
      )
      expect(extraResponse.status).toBe(200)
      const extra = stationSchema.parse(await extraResponse.json())
      const archivedCompetitionStation = await createStation()
      const emptyArchived = await createStation()
      const syntheticActivity = await pool.query<{ sequence: string }>(
        `WITH pending AS (
           INSERT INTO qr_station_activity(station_id,session_date,kind,student_id)
           VALUES ($1,$4::date,'pending',$6),($2,$4::date,'pending',$6),
             ($3,$4::date,'pending',$6),($3,$5::date,'pending',$6)
           RETURNING sequence,station_id,session_date,student_id
         ), approved AS (
           INSERT INTO qr_station_activity(station_id,session_date,kind,student_id,review_of)
           SELECT station_id,session_date,'approved',student_id,sequence FROM pending RETURNING sequence
         ) SELECT sequence::text FROM pending UNION ALL SELECT sequence::text FROM approved`,
        [
          gate.sessionId,
          extra.sessionId,
          archivedCompetitionStation.sessionId,
          today,
          yesterday,
          studentId,
        ],
      )
      await pool.query('UPDATE qr_scan_sessions SET ended=true WHERE id=ANY($1::uuid[])', [
        [archivedCompetitionStation.sessionId, emptyArchived.sessionId],
      ])
      const tied = await readCompetition(admin)
      expect(
        tied.stations
          .filter((item) =>
            [gate.sessionId, hall.sessionId, extra.sessionId].includes(item.sessionId),
          )
          .map((item) => item.todayRank),
      ).toEqual([1, 1, 1])
      const tiedProgress = await expectProgress(gateCookie, gate.sessionId, tied, {
        today: 1,
        yesterday: 0,
        rank: 1,
        rankedStations: 3,
      })
      await expectProgress(hallCookie, hall.sessionId, tied, {
        today: 1,
        yesterday: 0,
        rank: 1,
        rankedStations: 3,
      })
      expect(tiedProgress.find(({ name }) => name === archivedCompetitionStation.name)).toEqual({
        name: archivedCompetitionStation.name,
        active: false,
        current: false,
        today: 1,
        yesterday: 1,
        total: 2,
        todayRank: null,
        yesterdayRank: 1,
        totalRank: 1,
      })
      expect(tiedProgress).toHaveLength(4)
      expect(tiedProgress.some(({ name }) => name === emptyArchived.name)).toBe(false)
      expect((await readCompetition()).stations).toEqual(tied.stations)
      await pool.query('DELETE FROM qr_station_activity WHERE sequence=ANY($1::bigint[])', [
        syntheticActivity.rows.map((row) => row.sequence),
      ])
      await pool.query('DELETE FROM qr_station_activity WHERE station_id=ANY($1::uuid[])', [
        [extra.sessionId, archivedCompetitionStation.sessionId, emptyArchived.sessionId],
      ])
      await pool.query('DELETE FROM qr_scan_sessions WHERE id=ANY($1::uuid[])', [
        [extra.sessionId, archivedCompetitionStation.sessionId, emptyArchived.sessionId],
      ])

      const gateLink = await updateGate({ action: 'get_link' })
      expect(gateLink.status).toBe(200)
      expect(gateLink.headers.get('cache-control')).toBe('no-store')
      expect(await gateLink.json()).toMatchObject({ magicCode: gate.magicCode })
      expect((await updateGate({ action: 'get_link' }, teacher)).status).toBe(403)
      const trustGate = await updateGate(trustOn)
      expect(trustGate.status).toBe(200)
      expect(await trustGate.json()).toMatchObject({ enabled: true, autoApprove: true })
      // A second administrator can pause a running station without becoming its operator.
      await pool.query("UPDATE app_accounts SET role='administrator' WHERE auth_user_id=$1", [
        users[0],
      ])
      const nextSignIn = await signIn('+12025550181', users[0], rust.origin)
      expect(
        (await updateGate({ action: 'set_enabled', enabled: true, date: today }, nextSignIn))
          .status,
      ).toBe(200)
      const operator = async () =>
        (
          await pool.query('SELECT activated_by FROM qr_scan_sessions WHERE id=$1', [
            gate.sessionId,
          ])
        ).rows[0].activated_by
      expect(await operator()).toBe(users[1])
      const pausedGate = await updateGate({ action: 'set_enabled', enabled: false }, nextSignIn)
      expect(pausedGate.status).toBe(200)
      expect(await pausedGate.json()).toMatchObject({ enabled: false, autoApprove: true })

      // Simulate yesterday's activation expiring without changing the saved station link.
      const previousDate = '2000-01-01'
      await pool.query(
        "UPDATE qr_scan_sessions SET session_date=$2::text::date,expires_at=clock_timestamp()-interval '2 days' WHERE id=$1",
        [gate.sessionId, previousDate],
      )

      const inactiveList = await fetch(stationList, { headers: nextSignIn })
      expect(await inactiveList.json()).toMatchObject({
        stations: expect.arrayContaining([
          expect.objectContaining({ sessionId: gate.sessionId, enabled: false, autoApprove: true }),
          expect.objectContaining({ sessionId: hall.sessionId, autoApprove: false }),
        ]),
      })
      const { cookie: firstLinkCookie, pairingId: firstLinkPairing } = await connectStation(
        gate.magicCode,
      )
      const { cookie: secondLinkCookie, pairingId: secondLinkPairing } = await connectStation(
        gate.magicCode,
      )
      expect(firstLinkCookie).not.toBe(secondLinkCookie)
      expect(firstLinkPairing).not.toBe(secondLinkPairing)
      const linkStatus = (cookie: string) => fetch(`${stationBase}/status`, { headers: { cookie } })
      expect((await linkStatus(gateCookie)).status).toBe(410)
      expect((await linkStatus(firstLinkCookie)).status).toBe(410)
      expect((await fetch(progressUrl, { headers: { cookie: gateCookie } })).status).toBe(410)
      expect(await (await linkStatus(secondLinkCookie)).json()).toMatchObject({
        enabled: false,
        pairingId: secondLinkPairing,
      })
      const sameDevice = await pairStation(gate.magicCode, secondLinkCookie)
      expect(sameDevice.status).toBe(200)
      expect(sameDevice.headers.getSetCookie()).toEqual([])
      expect(pairing.parse(await sameDevice.json()).pairingId).toBe(secondLinkPairing)
      const recoveredLink = await updateGate({ action: 'get_link' }, nextSignIn)
      expect(await recoveredLink.json()).toMatchObject({
        magicCode: gate.magicCode,
        autoApprove: true,
      })
      const resumedGate = await updateGate(
        { action: 'set_enabled', enabled: true, date: today },
        nextSignIn,
      )
      expect(resumedGate.status).toBe(200)
      expect(await resumedGate.json()).toMatchObject({ enabled: true, autoApprove: true })
      expect((await scanStation(firstLinkCookie, 2, today, qr, firstLinkPairing)).status).toBe(410)
      expect((await scanStation(secondLinkCookie, 2, today, qr, firstLinkPairing)).status).toBe(409)
      expect(
        (await scanStation(secondLinkCookie, 2, previousDate, qr, secondLinkPairing)).status,
      ).toBe(409)
      expect(await operator()).toBe(users[0])
      expect((await scanStation(secondLinkCookie, 2, today, qr, secondLinkPairing)).status).toBe(
        409,
      )
      const afterHandoff = await (await linkStatus(secondLinkCookie)).json()
      const currentPairing = pairing.parse(afterHandoff).pairingId
      expect(currentPairing).not.toBe(secondLinkPairing)
      expect(afterHandoff).toMatchObject({
        enabled: true,
        pairingId: currentPairing,
        nextSequence: 2,
      })
      for (const _ of [1, 2]) {
        const scan = await scanStation(secondLinkCookie, 2, today, qr, currentPairing)
        expect(scan.status).toBe(200)
        expect(await scan.json()).toEqual({ outcome: 'already_present' })
      }
      const unknownCard = await scanStation(
        secondLinkCookie,
        3,
        today,
        'unknown-card',
        currentPairing,
      )
      expect(await unknownCard.json()).toEqual({ outcome: 'ask_staff' })

      const rotated = await updateGate({ action: 'rotate_link' }, nextSignIn)
      expect(rotated.status).toBe(200)
      const { magicCode: replacementLink, autoApprove: rotatedTrust } = stationSchema
        .pick({ magicCode: true, autoApprove: true })
        .parse(await rotated.json())
      expect(replacementLink).not.toBe(gate.magicCode)
      expect(rotatedTrust).toBe(true)
      expect((await linkStatus(secondLinkCookie)).status).toBe(410)
      expect((await pairStation(gate.magicCode)).status).toBe(410)
      const { cookie: replacementCookie } = await connectStation(replacementLink)
      expect((await postQr(`${qrSessions}/${gate.sessionId}/end`, {}, nextSignIn)).status).toBe(200)
      expect((await linkStatus(replacementCookie)).status).toBe(410)
      expect((await fetch(progressUrl, { headers: { cookie: replacementCookie } })).status).toBe(
        410,
      )
      expect((await pairStation(replacementLink)).status).toBe(410)
      const archivedList = await fetch(stationList, { headers: nextSignIn })
      const archived = stationRows
        .parse(await archivedList.json())
        .stations.find(({ sessionId }) => sessionId === gate.sessionId)
      expect(archived).toMatchObject({ ended: true, enabled: false, paired: false })
      expect(archived).not.toHaveProperty('magicCode')

      const activityUrl = `${qrSessions}/${gate.sessionId}/activity`
      expect((await fetch(activityUrl, { headers: admin })).status).toBe(200)
      expect((await fetch(activityUrl, { headers: { cookie: replacementCookie } })).status).toBe(
        401,
      )
      const activityResponse = await fetch(activityUrl, { headers: nextSignIn })
      expect(activityResponse.status).toBe(200)
      expect(activityResponse.headers.get('cache-control')).toBe('no-store')
      const activity = z.object({
        entries: z.array(
          z.object({
            id: z.string(),
            at: z.iso.datetime(),
            date: z.iso.date(),
            kind: z.string(),
            studentName: z.string().nullable(),
            autoApproved: z.literal(true).optional(),
          }),
        ),
        nextBefore: z.string().nullable(),
      })
      const { entries } = activity.parse(await activityResponse.json())
      const attribution = await pool.query(
        "SELECT kind,scanned_by FROM qr_station_activity WHERE station_id=$1 AND kind IN ('pending','already_present') ORDER BY sequence",
        [gate.sessionId],
      )
      expect(attribution.rows).toEqual([
        { kind: 'pending', scanned_by: users[1] },
        { kind: 'already_present', scanned_by: users[0] },
      ])
      expect(entries[0]).toMatchObject({ kind: 'deleted', date: today })
      expect(entries).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ kind: 'link_rotated' }),
          expect.objectContaining({ kind: 'unavailable', studentName: null }),
        ]),
      )
      const repeatScans = entries.filter(({ kind }) => kind === 'already_present')
      expect(repeatScans).toHaveLength(1)
      expect(repeatScans[0].studentName).toBe('Synthetic Parent learner')
      const hallActivity = await fetch(`${qrSessions}/${hall.sessionId}/activity`, {
        headers: nextSignIn,
      })
      expect(activity.parse(await hallActivity.json()).entries.map(({ kind }) => kind)).toEqual([
        'approved',
        'pending',
        'rejected',
        'pending',
        'connected',
        'enabled',
      ])
      const archivedQueue = await readReview(gate.sessionId, nextSignIn)
      expect(archivedQueue.pendingCount).toBe(1)
      const recordManualAbsence = async () => {
        const response = await postQr(
          `${rustOrigin}/api/events`,
          {
            events: [
              {
                id: uuid(),
                actor: 'Synthetic teacher',
                clientTime: new Date().toISOString(),
                receivedAt: '',
                payload: { ...mark('absent', publicEnrollmentId), date: today },
              },
            ],
          },
          nextSignIn,
        )
        expect(response.status).toBe(200)
      }
      await recordManualAbsence()
      const beforeApproval = await attendanceDates([today])
      expect(beforeApproval.map(({ status }) => status).sort()).toEqual(['absent', 'present'])
      expect(
        await decide(
          gate.sessionId,
          { decision: 'approve', target: { kind: 'record', id: archivedQueue.entries[0].id } },
          nextSignIn,
        ),
      ).toMatchObject({ skipped: 1 })
      expect(await attendanceDates([today])).toEqual(beforeApproval)

      // Separate historical dates let one student exercise bulk review without altering the roster.
      const bulkDates = ['2000-01-02', '2000-01-03', '2000-01-04']
      const queueDates = (dates: string[]) =>
        pool.query(
          "INSERT INTO qr_station_activity (station_id,session_date,kind,student_id) SELECT $1,d,'pending',$2 FROM unnest($3::date[]) AS d",
          [gate.sessionId, studentId, dates],
        )
      await queueDates(bulkDates.slice(0, 2))
      const bulkQueue = await readReview(gate.sessionId, nextSignIn)
      expect(bulkQueue.pendingCount).toBe(2)
      expect(bulkQueue.through).toBeTruthy()
      await queueDates(bulkDates.slice(2))
      const approveAll = {
        decision: 'approve',
        target: { kind: 'all', through: bulkQueue.through },
      }
      expect(await decide(gate.sessionId, approveAll, nextSignIn)).toMatchObject({ approved: 2 })
      expect(await decide(gate.sessionId, approveAll, nextSignIn)).toMatchObject({ approved: 0 })
      const remaining = await readReview(gate.sessionId, nextSignIn)
      expect(remaining.pendingCount).toBe(1)
      expect(remaining.entries[0].date).toBe(bulkDates[2])
      expect(
        await decide(
          gate.sessionId,
          { decision: 'reject', target: { kind: 'all', through: remaining.through } },
          nextSignIn,
        ),
      ).toMatchObject({ rejected: 1 })
      expect((await readReview(gate.sessionId, nextSignIn)).pendingCount).toBe(0)
      expect(await attendanceDates(bulkDates)).toEqual(
        bulkDates.slice(0, 2).map((date) => ({ date, status: 'present' })),
      )

      const [rivalOne, rivalTwo, otherCourse] = Array.from({ length: 3 }, uuid)
      await pool.query(
        `INSERT INTO qr_scan_sessions (id,owner_id,auth_session_id,course_id,session_date,mode,expires_at,enabled)
         SELECT fixture.id,q.owner_id,q.auth_session_id,fixture.course_id,q.session_date,'mounted',q.expires_at,false
         FROM qr_scan_sessions q CROSS JOIN unnest($1::uuid[],$2::uuid[]) AS fixture(id,course_id)
         WHERE q.id=$3`,
        [
          [rivalOne, rivalTwo, otherCourse],
          [publicCourseId, publicCourseId, courseIds[0]],
          hall.sessionId,
        ],
      )
      const seedProgressApprovals = (stations: string[], date: string, learners: string[]) =>
        pool.query(
          `WITH pending AS (
             INSERT INTO qr_station_activity (station_id,session_date,kind,student_id)
             SELECT station,$2,'pending',learner FROM unnest($1::uuid[]) AS station
             CROSS JOIN unnest($3::uuid[]) AS learner
             RETURNING sequence,station_id,session_date,student_id
           )
           INSERT INTO qr_station_activity (station_id,session_date,kind,student_id,review_of)
           SELECT station_id,session_date,'approved',student_id,sequence FROM pending`,
          [stations, date, learners],
        )
      await seedProgressApprovals([rivalOne, rivalTwo, otherCourse, gate.sessionId], today, [
        studentId,
        historicalId,
      ])
      await seedProgressApprovals([hall.sessionId], yesterday, [studentId])
      await expectProgress(hallCookie, hall.sessionId, await readCompetition(nextSignIn), {
        today: 1,
        yesterday: 1,
        rank: 3,
        rankedStations: 3,
      })
      await seedProgressApprovals([hall.sessionId], today, [historicalId])
      await expectProgress(hallCookie, hall.sessionId, await readCompetition(nextSignIn), {
        today: 2,
        yesterday: 1,
        rank: 1,
        rankedStations: 3,
      })
      await pool.query(
        "DELETE FROM events WHERE enrollment_id=$1 AND payload->>'date'=ANY($2::text[])",
        [publicEnrollmentId, [today, ...bulkDates]],
      )

      await pool.query(
        "INSERT INTO qr_station_activity(station_id,session_date,kind,student_id) VALUES ($1,$2,'saved',$3)",
        [hall.sessionId, today, studentId],
      )
      await expectProgress(hallCookie, hall.sessionId, await readCompetition(nextSignIn), {
        today: 2,
        yesterday: 1,
        rank: 1,
        rankedStations: 3,
      })
      const readHallScan = async (sequence: number) => {
        const response = await scanStation(hallCookie, sequence, today, qr, hallPairing)
        expect(response.status).toBe(200)
        return response.json()
      }
      const setHallTrust = async (autoApprove: boolean) => {
        const response = await postQr(
          `${qrSessions}/${hall.sessionId}/station`,
          { action: 'set_auto_approve', autoApprove },
          nextSignIn,
        )
        expect(response.status).toBe(200)
        expect(await response.json()).toMatchObject({ autoApprove })
      }
      expect(await readHallScan(4)).toEqual({ outcome: 'submitted' })
      const pendingBeforeTrust = await readReview(hall.sessionId, nextSignIn)
      expect(pendingBeforeTrust.pendingCount).toBe(1)
      await setHallTrust(true)
      expect(await readHallScan(4)).toEqual({ outcome: 'submitted' })
      expect(await attendanceDates([today])).toEqual([])

      // Discard the first receipt and retry even after switching back to manual review.
      const discardedReceipt = await scanStation(hallCookie, 5, today, qr, hallPairing)
      expect(discardedReceipt.status).toBe(200)
      await discardedReceipt.body?.cancel()
      await setHallTrust(false)
      expect(await readHallScan(5)).toEqual({ outcome: 'saved' })
      expect(await attendanceDates([today])).toEqual([{ date: today, status: 'present' }])
      expect(await readReview(hall.sessionId, nextSignIn)).toEqual(pendingBeforeTrust)
      await setHallTrust(true)
      expect(await readHallScan(6)).toEqual({ outcome: 'already_present' })
      expect(await attendanceDates([today])).toEqual([{ date: today, status: 'present' }])
      expect(
        await decide(
          hall.sessionId,
          {
            decision: 'approve',
            target: { kind: 'record', id: pendingBeforeTrust.entries[0].id },
          },
          nextSignIn,
        ),
      ).toMatchObject({ skipped: 1 })
      expect((await readReview(hall.sessionId, nextSignIn)).pendingCount).toBe(0)
      await recordManualAbsence()
      const priorMark = await attendanceDates([today])
      expect(await readHallScan(7)).toEqual({ outcome: 'ask_staff' })
      expect(await attendanceDates([today])).toEqual(priorMark)
      await expectProgress(hallCookie, hall.sessionId, await readCompetition(nextSignIn), {
        today: 3,
        yesterday: 1,
        rank: 1,
        rankedStations: 3,
      })
      const trustedActivity = await fetch(`${qrSessions}/${hall.sessionId}/activity`, {
        headers: nextSignIn,
      })
      const trustedEntries = activity.parse(await trustedActivity.json()).entries
      expect(trustedEntries.filter(({ autoApproved }) => autoApproved)).toEqual([
        expect.objectContaining({
          kind: 'saved',
          date: today,
          studentName: 'Synthetic Parent learner',
        }),
      ])
      expect(
        trustedEntries.filter(({ kind, autoApproved }) => kind === 'saved' && !autoApproved),
      ).toHaveLength(1)
      await pool.query("DELETE FROM events WHERE enrollment_id=$1 AND payload->>'date'=$2", [
        publicEnrollmentId,
        today,
      ])
      await setHallTrust(false)
      expect(await readHallScan(8)).toEqual({ outcome: 'submitted' })
      expect(await attendanceDates([today])).toEqual([])

      await pool.query("UPDATE app_accounts SET role='teacher' WHERE auth_user_id=$1", [users[0]])
      expect((await fetch(stationList, { headers: nextSignIn })).status).toBe(403)
      const peerId = nameChecks[6]
      await pool.query(
        "UPDATE students SET active = true, first_name = 'Synthetic', last_name = 'learner' WHERE id = $1",
        [peerId],
      )
      const flagsUrl = `${rust.origin}/api/admin/student-flags`
      const profileFlags = `${flagsUrl}?studentId=${studentId}`
      await pool.query(
        "INSERT INTO student_flags (student_id,flag) VALUES ($1,'card-printed'), ($1,'متابعة'), ($2,'separate-student')",
        [studentId, peerId],
      )
      try {
        const flags = await fetch(profileFlags, { headers: admin })
        expect(flags.status).toBe(200)
        expect(flags.headers.get('cache-control')).toContain('no-store')
        expect(await flags.json()).toEqual({ flags: ['card-printed', 'متابعة'] })
        expect((await fetch(profileFlags, { headers: teacher })).status).toBe(403)
        expect((await fetch(profileFlags, { headers: student })).status).toBe(403)
        expect((await fetch(profileFlags)).status).toBe(401)
        expect((await fetch(flagsUrl, { headers: admin })).status).toBe(400)
        expect((await fetch(`${flagsUrl}?studentId=bad`, { headers: admin })).status).toBe(400)
        expect(
          (await fetch(`${flagsUrl}?studentId=${crypto.randomUUID()}`, { headers: admin })).status,
        ).toBe(404)
        await pool.query('DELETE FROM student_flags WHERE student_id = $1', [studentId])
        const emptyFlags = await fetch(profileFlags, { headers: admin })
        expect(emptyFlags.status).toBe(200)
        expect(await emptyFlags.json()).toEqual({ flags: [] })
      } finally {
        await pool.query('DELETE FROM student_flags WHERE student_id IN ($1,$2)', [
          studentId,
          peerId,
        ])
      }
      const cardExport = `${rust.origin}/api/admin/qr-cards/export`
      const exportCard = async (studentId: string): Promise<unknown> => {
        const response = await fetch(cardExport, {
          method: 'POST',
          headers: { ...admin, 'Content-Type': 'application/json' },
          body: JSON.stringify({ studentIds: [studentId] }),
        })
        expect(response.status).toBe(200)
        return response.json()
      }
      expect(await exportCard(studentId)).toEqual({
        cards: [expect.objectContaining({ studentId, name: 'Synthetic Parent learner', qr })],
      })
      expect(await exportCard(peerId)).toEqual({
        cards: [
          expect.objectContaining({ studentId: peerId, name: 'Synthetic Other parent learner' }),
        ],
      })
      const printed = (cards: unknown[], headers = admin) =>
        fetch(new URL('printed', cardExport), {
          method: 'POST',
          headers: { ...headers, 'Content-Type': 'application/json' },
          body: JSON.stringify({ cards }),
        })
      const firstCard = { studentId, revision: '1' }
      const secondCard = { studentId: peerId, revision: '1' }
      expect((await printed([firstCard], teacher)).status).toBe(403)
      expect((await printed([firstCard], student)).status).toBe(403)
      expect((await printed([firstCard, firstCard])).status).toBe(400)
      expect((await printed([firstCard, { ...secondCard, revision: '2' }])).status).toBe(409)
      expect(await (await fetch(profileFlags, { headers: admin })).json()).toEqual({ flags: [] })
      expect(await (await printed([firstCard])).json()).toEqual({ changed: 1 })
      expect(await (await printed([firstCard, secondCard])).json()).toEqual({ changed: 1 })
      expect(await (await printed([firstCard, secondCard])).json()).toEqual({ changed: 0 })
      expect(await (await fetch(profileFlags, { headers: admin })).json()).toEqual({
        flags: ['card-printed'],
      })
      await pool.query(
        "DELETE FROM student_flags WHERE student_id IN ($1,$2) AND flag='card-printed'",
        [studentId, peerId],
      )
      await pool.query('DELETE FROM students WHERE id = $1', [peerId])
      expect(await exportCard(studentId)).toEqual({
        cards: [expect.objectContaining({ studentId, name: 'Synthetic learner', qr })],
      })
      await removeQrStations()
      await pool.query("DELETE FROM events WHERE enrollment_id = $1 AND payload->>'date' = $2", [
        publicEnrollmentId,
        '2026-11-21',
      ])
      await pool.query('UPDATE students SET teacher_id = NULL WHERE id = $1', [studentId])
      const unassigned = await fetch(namedRace, { headers: teacher })
      expect(unassigned.status).toBe(200)
      expect(await unassigned.json()).toEqual({ attendance: [{ rank: 1, presentDays: 1 }] })
      const unassignedReport = await fetch(dawnReport, { headers: teacher })
      expect(unassignedReport.status).toBe(200)
      expect(await unassignedReport.json()).toEqual({ attendance: [] })
      await pool.query('UPDATE students SET teacher_id = $1 WHERE id = $2', [teacherId, studentId])
      await pool.query('UPDATE students SET father_name = NULL, qr_token = NULL WHERE id = $1', [
        studentId,
      ])
      await pool.query('DELETE FROM events WHERE enrollment_id = $1', [publicEnrollmentId])
      await pool.query('DELETE FROM course_enrollments WHERE id = $1', [publicEnrollmentId])
      await pool.query('DELETE FROM groups WHERE course_id=$1', [publicCourseId])
      await pool.query('DELETE FROM courses WHERE id = $1', [publicCourseId])
      const variants = (response: Response) =>
        new Set(
          response.headers
            .get('vary')
            ?.toLowerCase()
            .split(',')
            .map((token) => token.trim()),
        )
      // Conditional reads still check the current session, role and snapshot before 304.
      for (const [path, principal] of [
        ['/api/notebook', teacher],
        ['/api/admin', admin],
        ['/api/student/attendance', student],
      ] as const) {
        const url = `${rust.origin}${path}`
        const first = await fetch(url, { headers: principal })
        expect(first.status).toBe(200)
        const tag = first.headers.get('etag')
        expect(tag).toMatch(/^W\/"[a-f0-9]+"$/)
        if (!tag) throw new Error('Missing validator')
        const me = await fetch(`${rust.origin}/api/me`, { headers: principal })
        expect(me.status).toBe(200)
        expect(me.headers.get('etag')).toBeNull()
        const base = first.headers.get('x-notebook-base')
        expect(!!base).toBe(path === '/api/notebook')
        const conditional = {
          ...principal,
          'if-none-match': tag,
          ...(base && { 'x-notebook-base': base }),
        }
        await pool.query('SELECT pg_current_xact_id()')
        // The validator includes the database snapshot. If it moved, retry with the new tag.
        await expect
          .poll(async () => {
            const response = await fetch(url, { headers: conditional })
            if (response.status === 200) {
              const nextTag = z
                .string()
                .regex(/^W\/"[a-f0-9]+"$/)
                .parse(response.headers.get('etag'))
              expect(nextTag).not.toBe(conditional['if-none-match'])
              conditional['if-none-match'] = nextTag
            }
            if (response.status === 304) expect(variants(response)).toEqual(variants(first))
            return response.status
          })
          .toBe(304)
        expect(
          (
            await fetch(url, {
              headers: {
                ...conditional,
                'x-user-id': users[1] === principal['x-user-id'] ? users[0] : users[1],
              },
            })
          ).status,
        ).toBe(401)
        await pool.query('UPDATE students SET name = name WHERE id = $1', [studentId])
        expect((await fetch(url, { headers: conditional })).status).toBe(200)
        await pool.query('UPDATE app_accounts SET active = false WHERE auth_user_id = $1', [
          principal['x-user-id'],
        ])
        expect((await fetch(url, { headers: conditional })).status).toBe(403)
        await pool.query('UPDATE app_accounts SET active = true WHERE auth_user_id = $1', [
          principal['x-user-id'],
        ])
      }
      const teacherFirst = await fetch(`${rust.origin}/api/notebook`, { headers: teacher })
      const teacherTag = teacherFirst.headers.get('etag')
      if (!teacherTag) throw new Error('Missing teacher validator')
      expect(
        (
          await fetch(`${rust.origin}/api/notebook`, {
            headers: { ...admin, 'if-none-match': teacherTag },
          })
        ).status,
      ).toBe(200)
      const same = async (path: string, status: number, init?: RequestInit) => {
        const [baseline, candidate] = await Promise.all(
          endpoints.map((url) => fetch(`${url}${path}`, init)),
        )
        expect(baseline.status).toBe(status)
        expect(candidate.status).toBe(status)
        for (const header of [
          'content-type',
          'access-control-allow-origin',
          'vary',
          'cache-control',
        ]) {
          if (header === 'content-type') {
            // The Node reference omits the UTF-8 parameter the old web image sent.
            const jsonType = (value: string | null) =>
              value?.replace(/^application\/json\s*;\s*charset=utf-8$/i, 'application/json')
            expect(jsonType(candidate.headers.get(header))).toBe(
              jsonType(baseline.headers.get(header)),
            )
            continue
          }
          if (
            header === 'vary' &&
            status === 200 &&
            ['/api/notebook', '/api/admin', '/api/student/attendance'].includes(path)
          ) {
            const expected = variants(baseline)
            expected.add('accept-encoding')
            // Only the Rust notebook can return a delta for a matching base.
            if (path === '/api/notebook') expected.add('x-notebook-base')
            expect(variants(candidate)).toEqual(expected)
            continue
          }
          expect(candidate.headers.get(header)).toBe(
            header === 'cache-control' &&
              status === 200 &&
              ['/api/notebook', '/api/admin', '/api/student/attendance'].includes(path)
              ? 'private, no-store'
              : baseline.headers.get(header),
          )
        }
        const reply = async (response: Response): Promise<unknown> => {
          const body = await response.text()
          return body ? JSON.parse(body) : undefined
        }
        const expected = await reply(baseline)
        const actual = await reply(candidate)
        if (path === '/api/admin' && status === 200) {
          const board = neonAdminBoardSchema.parse(actual)
          expect(actual).toEqual(board)
          expect(
            {
              ...board,
              accounts: board.accounts.map(
                ({ accessActive: _access, rosterProvisioned: _provisioned, ...account }) => account,
              ),
              students: board.students.map(
                ({ authUserId: _user, role: _role, rosterProvisioned: _provisioned, ...student }) =>
                  student,
              ),
              teacherDirectory: [],
            },
            `${path} shared response body`,
          ).toEqual(expected)
          expect(board.teacherDirectory).toContainEqual(
            expect.objectContaining({
              teacherId,
              name: 'Synthetic teacher',
              authUserId: users[0],
              role: 'teacher',
              groups: ['Synthetic named group'],
              approvedAccess: true,
              rosterOnly: false,
              phone: null,
              email: null,
              notes: null,
            }),
          )
          expect(board.teacherDirectory).toContainEqual(
            expect.objectContaining({ teacherId: adminId, role: 'administrator' }),
          )
        } else if (['/api/notebook', '/api/events'].includes(path) && status === 200) {
          const snapshot = neonSnapshotSchema.parse(actual)
          expect(snapshot.students).toEqual(
            expect.arrayContaining([
              expect.objectContaining({ studentId, teacherId }),
              expect.objectContaining({ studentId: historicalId, active: false, teacherId: null }),
            ]),
          )
          // These legacy fixtures have no course group. The Node reference omits both fields.
          for (const entry of snapshot.enrollments)
            expect(entry).toMatchObject({ groupId: null, groupName: null })
          const baselineCourses = new Set(
            neonSnapshotSchema.parse(expected).courses.map(({ id }) => id),
          )
          expect({
            ...snapshot,
            enrollments: snapshot.enrollments.map(
              ({ groupId: _groupId, groupName: _groupName, ...entry }) => entry,
            ),
            courses: snapshot.courses
              .filter(
                (course) =>
                  snapshot.teacher.role === 'administrator' || baselineCourses.has(course.id),
              )
              .map(({ globalDefault: _globalDefault, ...course }) => course),
            students: snapshot.students
              .filter((entry) => snapshot.teacher.role === 'administrator' || entry.active)
              .map(({ teacherId: _teacherId, fatherName: _fatherName, ...entry }) => entry),
          }).toEqual(expected)
        } else if (path === '/api/student/attendance' && status === 200) {
          const portal = neonStudentAttendanceSchema.parse(actual)
          expect(actual).toEqual(portal)
          expect(portal).toEqual(expected)
        } else {
          expect(actual, `${path} response body`).toEqual(expected)
        }
        return expected
      }
      await same('/api/me', 401)
      await same('/api/auth/get-session', 200)
      await same('/api/auth/get-session', 200, { headers: teacher })
      const rustTeacher = await signIn('+12025550181', users[0], rust.origin)
      await same('/api/auth/get-session', 200, { headers: rustTeacher })
      await same('/api/me', 200, { headers: rustTeacher })
      await same('/api/device-accounts', 200, { headers: teacher })
      await same('/api/device-accounts', 200, { headers: rustTeacher })
      const jsonPost = (headers: typeof teacher, body: unknown): RequestInit => ({
        method: 'POST',
        headers: { ...headers, 'content-type': 'application/json' },
        body: JSON.stringify(body),
      })
      await same('/api/auth/update-user', 200, jsonPost(rustTeacher, { name: 'Native profile' }))
      await same('/api/auth/get-session', 200, { headers: rustTeacher })
      const changedPassword = 'updated-synthetic-password'
      const passwordChange = await fetch(
        `${rust.origin}/api/auth/change-password`,
        jsonPost(rustTeacher, { currentPassword: password, newPassword: changedPassword }),
      )
      expect(passwordChange.status).toBe(200)
      const loginWithNewPassword = await fetch(
        `${origin}/api/auth/sign-in/phone`,
        jsonPost(teacher, { phone: '+12025550181', password: changedPassword }),
      )
      expect(loginWithNewPassword.status).toBe(200)
      const signOut = await fetch(`${rust.origin}/api/auth/sign-out`, {
        method: 'POST',
        headers: rustTeacher,
      })
      expect(signOut.status).toBe(200)
      await same('/api/me', 401, { headers: rustTeacher })
      await same('/api/me', 200, { headers: teacher })
      await same('/api/diagnostics/telegram/conversations', 403, { headers: teacher })
      await same('/api/diagnostics/telegram/conversations?before=0', 400, { headers: admin })
      await same('/api/telegram/conversations', 401, { method: 'POST', body: '{}' })
      await same('/api/telegram/student', 401, { method: 'POST', body: '{}' })
      const conversationId = randomBytes(32).toString('hex')
      const turn = {
        trace,
        conversationId,
        question: 'Help with https://local.invalid?',
        reply: 'Use the help menu',
        delivery: 'sent',
        outcome: 'ok',
        promptVersion: 'wartaq-help-v1',
        model: 'synthetic',
        elapsedMs: 10,
      }
      const ingest = (body: unknown): RequestInit => ({
        method: 'POST',
        headers: {
          authorization: `Bearer ${telegramWorkerSecret}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify(body),
      })
      expect(await same('/api/telegram/conversations', 200, ingest(turn))).toEqual({ ok: true })
      await same('/api/telegram/conversations', 409, ingest({ ...turn, reply: 'Different' }))
      await same('/api/diagnostics/telegram/conversations', 200, { headers: admin })
      expect(
        await same(`/api/diagnostics/telegram/turns?conversation=${conversationId}`, 200, {
          headers: admin,
        }),
      ).toEqual({
        items: [expect.objectContaining({ trace, question: 'Help with [redacted]' })],
        nextCursor: null,
      })
      for (const endpoint of endpoints) {
        const issued = await fetch(
          `${endpoint}/api/telegram/student`,
          ingest({ action: 'login-phone', phone: '+12025550183' }),
        )
        expect(issued.status).toBe(200)
        const { token, role } = z
          .object({
            token: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
            role: z.literal('student'),
          })
          .parse(await issued.json())
        telegramGrants.push(
          `wartaq:telegram:${createHash('sha256').update(token).digest('hex')}:${users[2]}`,
        )
        expect(role).toBe('student')
        await same('/api/telegram/student', 200, ingest({ action: 'attendance', token }))
        const other = endpoint === origin ? rust.origin : origin
        const revoked = await fetch(
          `${other}/api/telegram/student`,
          ingest({ action: 'unlink', token }),
        )
        expect(revoked.status).toBe(200)
        await same('/api/telegram/student', 403, ingest({ action: 'attendance', token }))
      }
      await same('/api/me', 401, { headers: { ...teacher, 'x-user-id': users[1] } })
      await same('/api/me', 403, { headers: { ...admin, origin: 'https://foreign.invalid' } })
      await same('/api/me', 405, { headers: teacher, method: 'POST' })
      for (const headers of [teacher, admin, student]) await same('/api/me', 200, { headers })
      expect(await same('/api/notebook', 200, { headers: teacher })).toMatchObject({
        students: expect.arrayContaining([expect.objectContaining({ studentId, groupName: '' })]),
      })
      await same('/api/notebook', 200, { headers: admin })
      await same('/api/notebook', 403, { headers: student })
      expect(await same('/api/admin', 200, { headers: admin })).toMatchObject({
        students: expect.arrayContaining([
          expect.objectContaining({ studentId, groupName: '' }),
          expect.objectContaining({ studentId: historicalId, groupName: '' }),
        ]),
      })
      const tally = await fetch(
        `${rust.origin}/api/admin/courses/points?courseId=${courseIds[0]}`,
        {
          headers: admin,
        },
      )
      expect(tally.status).toBe(200)
      expect(await tally.json()).toMatchObject({
        students: [expect.objectContaining({ studentId, groupName: '' })],
      })
      await same('/api/admin', 403, { headers: teacher })
      await same('/api/student/attendance', 403, { headers: admin })
      expect(await same('/api/student/attendance', 200, { headers: student })).toEqual({
        courses: expect.any(Array),
        student: {
          studentId,
          name: 'Synthetic learner',
          group: 'Roster level',
        },
        attendance: [
          {
            date,
            status: 'excused',
            enrollmentId: enrollmentIds[1],
            courseId: courseIds[1],
            course: 'Álgebra',
          },
        ],
      })

      const peer = uuid()
      const peerEnrollment = uuid()
      const peerWithdrawnCourse = uuid()
      const portalUrl = `${rust.origin}/api/student/attendance`
      const insertPeerEvent = async (payload: object, enrollment: string | null = null) => {
        const id = uuid()
        await pool.query(
          "INSERT INTO events (id,teacher_id,student_id,enrollment_id,actor,client_time,payload) VALUES ($1,$2,$3,$4,'Private peer teacher',now(),$5)",
          [id, teacherId, peer, enrollment, payload],
        )
        return id
      }
      const peerMark = (status: 'late' | null, enrollmentId?: string) =>
        insertPeerEvent(
          { kind: 'attendance', studentId: peer, date, status, enrollmentId },
          enrollmentId,
        )
      try {
        await pool.query("INSERT INTO students (id,name) VALUES ($1,'Private peer learner')", [
          peer,
        ])
        await pool.query(
          'INSERT INTO course_enrollments (id,course_id,student_id) VALUES ($1,$2,$3),($4,$5,$3)',
          [peerEnrollment, courseIds[0], peer, peerWithdrawnCourse, courseIds[2]],
        )
        await insertPeerEvent({
          kind: 'manual_points',
          studentId: peer,
          points: 99,
          reason: 'Private',
          date,
        })
        const ownPoint = uuid()
        const ownPage = uuid()
        const peerPage = await insertPeerEvent({
          kind: 'memorization',
          studentId: peer,
          page: 500,
          memorizedOn: '2026-11-15',
        })
        await pool.query(
          "INSERT INTO events (id,teacher_id,student_id,actor,client_time,payload) VALUES ($1,$2,$3,'Instructor',now(),$4)",
          [
            ownPoint,
            teacherId,
            studentId,
            { kind: 'manual_points', studentId, points: 7, reason: 'Practice', date },
          ],
        )
        await pool.query(
          "INSERT INTO events (id,teacher_id,student_id,actor,client_time,payload) VALUES ($1,$2,$3,'Instructor',now(),$4)",
          [
            ownPage,
            teacherId,
            studentId,
            { kind: 'memorization', studentId, page: 42, memorizedOn: '2026-11-14' },
          ],
        )
        const myPoints = rust.origin + '/api/points/records?kind=manual&course=' + courseIds[0]
        const progress: string[] = []
        try {
          const response = await fetch(myPoints + '&scope=self', { headers: student })
          expect(response.status).toBe(200)
          expect(await response.json()).toMatchObject({
            records: [],
            summary: { manual: 0, pages: 0, suggestedPage: 43 },
          })
          for (const [page, suggestedPage] of [
            [604, 43],
            [603, 43],
            [582, 43],
          ] as const) {
            const id = uuid()
            progress.push(id)
            await pool.query(
              "INSERT INTO events (id,teacher_id,student_id,actor,client_time,payload) VALUES ($1,$2,$3,'Instructor',now(),$4)",
              [
                id,
                teacherId,
                studentId,
                { kind: 'memorization', studentId, page, memorizedOn: '2026-11-16' },
              ],
            )
            const overview = await fetch(
              rust.origin + '/api/points/records?kind=pages&scope=self&course=' + courseIds[0],
              {
                headers: student,
              },
            )
            expect(await overview.json()).toMatchObject({ summary: { suggestedPage } })
          }
          expect((await fetch(myPoints + '&scope=active', { headers: student })).status).toBe(403)
          expect(
            (await fetch(myPoints + '&scope=self&student=' + peer, { headers: student })).status,
          ).toBe(400)
        } finally {
          await pool.query('DELETE FROM events WHERE id=ANY($1::uuid[])', [
            [ownPoint, ownPage, peerPage, ...progress],
          ])
        }
        const firstPortal = await fetch(portalUrl, { headers: student })
        const firstTag = z.string().parse(firstPortal.headers.get('etag'))
        const { attendance: explicit, courses: portalCourses } = neonStudentAttendanceSchema.parse(
          await firstPortal.json(),
        )
        const markId = await peerMark('late', peerEnrollment)
        await peerMark('late', peerWithdrawnCourse)
        await peerMark('late')
        const conditional = await fetch(portalUrl, {
          headers: { ...student, 'if-none-match': firstTag },
        })
        expect(conditional.status).toBe(200)
        expect(conditional.headers.get('etag')).not.toBe(firstTag)
        const inferred = {
          date,
          status: 'absent',
          enrollmentId: enrollmentIds[0],
          course: 'algebra',
          courseId: courseIds[0],
        }
        expect(await conditional.json()).toEqual({
          student: {
            studentId,
            name: 'Synthetic learner',
            group: 'Roster level',
          },
          courses: portalCourses,
          attendance: [...explicit, inferred],
        })
        const checkAttendance = async (status: 'inferred' | 'explicit') => {
          const { attendance } = neonStudentAttendanceSchema.parse(
            await same('/api/student/attendance', 200, { headers: student }),
          )
          expect(attendance).toEqual(status === 'inferred' ? [...explicit, inferred] : explicit)
        }
        await checkAttendance('inferred')
        const clear = await peerMark(null, peerEnrollment)
        await checkAttendance('explicit')
        await insertPeerEvent({ kind: 'reversal', targetId: clear, reason: 'Undo clear' })
        await checkAttendance('inferred')
        await insertPeerEvent({ kind: 'reversal', targetId: markId, reason: 'Undo mark' })
        await checkAttendance('explicit')
      } finally {
        await pool.query('DELETE FROM events WHERE student_id=$1', [peer])
        await pool.query('DELETE FROM course_enrollments WHERE student_id=$1', [peer])
        await pool.query('DELETE FROM students WHERE id=$1', [peer])
      }

      await pool.query("INSERT INTO courses (id,name) VALUES ($1,'Global course fixture')", [
        globalOnlyCourseId,
      ])
      const defaultUrl = `${rust.origin}/api/admin/courses/default`
      for (const principal of [teacher, student]) {
        expect(
          (await fetch(defaultUrl, jsonPost(principal, { courseId: globalOnlyCourseId }))).status,
        ).toBe(403)
      }
      expect((await fetch(defaultUrl, jsonPost(admin, {}))).status).toBe(400)
      const setDefault = await fetch(defaultUrl, jsonPost(admin, { courseId: globalOnlyCourseId }))
      expect(setDefault.status).toBe(200)
      expect(await setDefault.json()).toEqual({ courseId: globalOnlyCourseId })
      const notebook = await fetch(`${rust.origin}/api/notebook`, { headers: teacher })
      expect(neonSnapshotSchema.parse(await notebook.json()).courses).toContainEqual(
        expect.objectContaining({ id: globalOnlyCourseId, globalDefault: true }),
      )
      const portalResponse = await fetch(`${rust.origin}/api/student/attendance`, {
        headers: student,
      })
      const portal = neonStudentAttendanceSchema.parse(await portalResponse.json())
      expect(portal.courses).toContainEqual(
        expect.objectContaining({ id: globalOnlyCourseId, globalDefault: true, enrolled: false }),
      )
      expect(portal.attendance).toEqual([
        expect.objectContaining({ courseId: courseIds[1], enrollmentId: enrollmentIds[1] }),
      ])
      expect(
        (
          await pool.query('SELECT id FROM course_enrollments WHERE course_id = $1', [
            globalOnlyCourseId,
          ])
        ).rows,
      ).toEqual([])
      const switchDefault = await fetch(defaultUrl, jsonPost(admin, { courseId: courseIds[0] }))
      expect(switchDefault.status).toBe(200)
      expect(await switchDefault.json()).toEqual({ courseId: courseIds[0] })
      expect((await pool.query('SELECT id FROM courses WHERE global_default')).rows).toEqual([
        { id: courseIds[0] },
      ])
      await pool.query('UPDATE courses SET open = false WHERE id = $1', [courseIds[0]])
      const closed = await fetch(defaultUrl, jsonPost(admin, { courseId: courseIds[0] }))
      expect(closed.status).toBe(400)
      const closedPortal = await fetch(`${rust.origin}/api/student/attendance`, {
        headers: student,
      })
      expect(neonStudentAttendanceSchema.parse(await closedPortal.json()).courses).toContainEqual({
        id: courseIds[0],
        name: 'algebra',
        open: false,
        enrolled: true,
      })
      const adminNotebook = await fetch(`${rust.origin}/api/notebook`, { headers: admin })
      expect(neonSnapshotSchema.parse(await adminNotebook.json()).courses).toContainEqual(
        expect.objectContaining({ id: courseIds[0], globalDefault: true, open: false }),
      )
      const clearDefault = await fetch(defaultUrl, jsonPost(admin, { courseId: null }))
      expect(clearDefault.status).toBe(200)
      expect(await clearDefault.json()).toEqual({ courseId: null })
      await pool.query('UPDATE courses SET open = true WHERE id = $1', [courseIds[0]])

      const post = (headers: typeof teacher, body: unknown): RequestInit => ({
        method: 'POST',
        headers: { ...headers, 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      })
      const event = <T>(payload: T) => ({
        id: uuid(),
        actor: 'Synthetic teacher',
        clientTime: '2026-11-21T12:00:00.543210Z',
        receivedAt: '',
        payload,
      })
      const unscoped = event({ kind: 'attendance', studentId, date: '2026-11-21', status: 'late' })
      await same('/api/events', 403, post(teacher, { events: [unscoped] }))
      await pool.query(
        'INSERT INTO events (id,teacher_id,student_id,actor,client_time,payload) VALUES ($1,$2,$3,$4,$5,$6)',
        [unscoped.id, teacherId, studentId, unscoped.actor, unscoped.clientTime, unscoped.payload],
      )
      await same('/api/events', 200, post(teacher, { events: [unscoped] }))
      const different = { ...unscoped, payload: { ...unscoped.payload, status: 'absent' } }
      // Separate dates and event IDs give each runtime fresh state before cross-runtime retries.
      for (const [first, retry, day] of [
        [origin, rust.origin, '2026-11-22'],
        [rust.origin, origin, '2026-11-23'],
      ]) {
        const present = event({ ...mark('present', enrollmentIds[0]), date: day })
        const clear = event({ ...present.payload, status: null })
        const stale = event({ ...present.payload, status: 'absent' })
        const reverse = event({ kind: 'reversal', targetId: clear.id, reason: 'Undo clear' })
        const extra = event({
          kind: 'note',
          studentId,
          date: day,
          text: 'Rolled back note',
          tags: ['test'],
        })
        const sync = async (
          endpoint: string,
          next: typeof present,
          expectedEventId: string | null,
        ) => {
          const response = await fetch(
            `${endpoint}/api/attendance/sync`,
            post(teacher, { accountId: users[0], records: [{ event: next, expectedEventId }] }),
          )
          expect(response.status).toBe(200)
          return response.json()
        }
        const presentVersion = { eventId: present.id, status: 'present' }
        const saved = { outcomes: [{ id: present.id, kind: 'saved', current: presentVersion }] }
        const cleared = {
          outcomes: [{ id: clear.id, kind: 'saved', current: { eventId: clear.id, status: null } }],
        }
        expect(await sync(first, present, null)).toEqual(saved)
        expect(await sync(first, clear, present.id)).toEqual(cleared)
        const correct = (endpoint: string) =>
          fetch(`${endpoint}/api/events`, post(teacher, { events: [reverse] }))
        expect((await correct(first)).status).toBe(200)
        expect(await sync(first, stale, null)).toEqual({
          outcomes: [{ id: stale.id, kind: 'conflict', current: presentVersion }],
        })
        expect(
          (await fetch(`${first}/api/events`, post(teacher, { events: [extra, different] })))
            .status,
        ).toBe(409)

        const readEvents = async () =>
          (
            await pool.query(
              `SELECT id, teacher_id, student_id, actor, enrollment_id,
                      wartaq_event_payload(payload, payload_packed, student_id, enrollment_id) AS payload
               FROM events WHERE id = ANY($1::uuid[]) ORDER BY sequence`,
              [[present.id, clear.id, reverse.id, extra.id, stale.id]],
            )
          ).rows
        const written = await readEvents()
        expect(written).toEqual(
          [present, clear, reverse].map(({ id, actor, payload }) => ({
            id,
            teacher_id: teacherId,
            student_id: studentId,
            actor,
            enrollment_id: enrollmentIds[0],
            payload,
          })),
        )
        expect(await sync(retry, present, null)).toEqual(saved)
        expect(await sync(retry, clear, present.id)).toEqual({
          outcomes: [{ id: clear.id, kind: 'saved', current: presentVersion }],
        })
        expect((await correct(retry)).status).toBe(200)
        expect(await readEvents()).toEqual(written)
      }

      const gradePath = '/api/admin/enrollments/grades'
      const firstReceipt = uuid()
      receipts.push(firstReceipt)
      const grade = {
        kind: 'grade-edit',
        requestId: firstReceipt,
        editTime: new Date().toISOString(),
        id: enrollmentIds[0],
        grant: { id: adminId, expiresAt: null },
        fields: {
          notes: { next: 'Updated grade note', previous: 'Private grade note' },
          practical: { next: 1e-7, previous: 95 },
        },
      }
      expect(await same(gradePath, 200, post(admin, grade))).toEqual({ status: 'accepted' })
      expect(
        await same(
          gradePath,
          200,
          post(admin, { ...grade, fields: { practical: { previous: 95, next: 20 } } }),
        ),
      ).toEqual({ status: 'blocked' })
      expect(
        (
          await pool.query('SELECT practical::float8, notes FROM course_enrollments WHERE id=$1', [
            enrollmentIds[0],
          ])
        ).rows,
      ).toEqual([{ practical: 1e-7, notes: 'Updated grade note' }])
      await same(
        '/api/admin/courses/settings',
        200,
        post(admin, {
          id: courseIds[0],
          attendanceMinimum: 73,
          practicalMinimum: 82,
          theoryMinimum: 79,
        }),
      )
      await same(
        '/api/admin/enrollments/handbook',
        200,
        post(admin, { id: enrollmentIds[0], handbookReceived: true }),
      )
      expect(
        (
          await pool.query('SELECT handbook_received FROM course_enrollments WHERE id=$1', [
            enrollmentIds[0],
          ])
        ).rows,
      ).toEqual([{ handbook_received: true }])
      const membership = { id: enrollmentIds[0], courseId: courseIds[0], studentId, active: false }
      // Existing dates survive repeated checks; the other item is independent, even on withdrawn memberships.
      const materialsPath = '/api/admin/enrollments/materials'
      const material = { id: enrollmentIds[2], item: 'folder', received: true }
      await pool.query(
        "UPDATE course_enrollments SET folder_received_on = '2020-01-02' WHERE id = $1",
        [enrollmentIds[2]],
      )
      await same(materialsPath, 403, post(teacher, material))
      await same(materialsPath, 403, post(student, material))
      await same(materialsPath, 400, post(admin, { ...material, item: 'book' }))
      await same(materialsPath, 400, post(admin, { ...material, received: 'true' }))
      await same(materialsPath, 400, post(admin, { ...material, extra: true }))
      await same(materialsPath, 200, post(admin, material))
      await same(materialsPath, 200, post(admin, { ...material, item: 'quranJuz' }))
      let savedMaterials = await pool.query(
        "SELECT folder_received_on::text AS folder, quran_juz_received_on::text AS juz, (clock_timestamp() AT TIME ZONE 'Asia/Damascus')::date::text AS today FROM course_enrollments WHERE id = $1",
        [enrollmentIds[2]],
      )
      expect(savedMaterials.rows[0].folder).toBe('2020-01-02')
      expect(savedMaterials.rows[0].juz).toBe(savedMaterials.rows[0].today)
      await same(materialsPath, 200, post(admin, { ...material, received: false }))
      savedMaterials = await pool.query(
        'SELECT folder_received_on::text AS folder, quran_juz_received_on::text AS juz FROM course_enrollments WHERE id = $1',
        [enrollmentIds[2]],
      )
      expect(savedMaterials.rows[0].folder).toBeNull()
      expect(savedMaterials.rows[0].juz).not.toBeNull()
      const editHeaders = { ...admin, 'x-edit-time': new Date().toISOString(), 'x-edit-id': uuid() }
      await same(materialsPath, 200, post(editHeaders, material))
      await same(materialsPath, 200, post(editHeaders, material))
      await same(materialsPath, 409, post(editHeaders, { ...material, received: false }))

      await same('/api/admin/enrollments/membership', 200, post(admin, membership))
      expect(
        (
          await pool.query('SELECT active,handbook_received FROM course_enrollments WHERE id=$1', [
            enrollmentIds[0],
          ])
        ).rows,
      ).toEqual([{ active: false, handbook_received: true }])
      await same(
        '/api/admin/enrollments/membership',
        200,
        post(admin, { ...membership, active: true }),
      )
      const saveEnrollment = `${rust.origin}/api/admin/enrollments/save`
      const activeEnrollment = { ...membership, active: true }
      for (const [input, expectedLevel] of [
        [{ ...activeEnrollment, level: 'Explicit level' }, 'Explicit level'],
        [{ ...activeEnrollment, level: '' }, ''],
        [activeEnrollment, ''],
      ] as const) {
        expect((await fetch(saveEnrollment, post(admin, input))).status).toBe(200)
        expect(
          (
            await pool.query(
              'SELECT e.level, s.group_name FROM course_enrollments e JOIN students s ON s.id = e.student_id WHERE e.id = $1',
              [enrollmentIds[0]],
            )
          ).rows,
        ).toEqual([{ level: expectedLevel, group_name: 'Roster level' }])
      }
      expect(
        (await fetch(saveEnrollment, post(teacher, { ...activeEnrollment, level: 'Rejected' })))
          .status,
      ).toBe(403)
      expect(
        (await pool.query('SELECT level FROM course_enrollments WHERE id = $1', [enrollmentIds[0]]))
          .rows,
      ).toEqual([{ level: '' }])
      await same(
        '/api/admin/enrollments/assignment',
        200,
        post(admin, {
          kind: 'edit',
          id: enrollmentIds[0],
          courseId: courseIds[0],
          teacherId,
          level: 'Assigned level',
        }),
      )
      await same('/api/notebook', 200, { headers: admin })
      const expectedProfile = {
        firstName: 'Synthetic learner',
        lastName: '',
        group: 'Roster level',
        whatsapp: null,
        location: null,
        birthYear: null,
      }
      const profileUpdate = post(teacher, {
        ...expectedProfile,
        studentId,
        lastName: 'Updated',
        birthYear: 2005,
        personalPhone: '01001',
        expected: { ...expectedProfile, personalPhone: null },
      })
      await same('/api/student/update', 403, post(student, {}))
      const profileSaved = await fetch(`${rust.origin}/api/student/update`, profileUpdate)
      expect(profileSaved.status).toBe(200)
      expect(await profileSaved.json()).toEqual({ saved: true })
      expect(
        (await pool.query('SELECT name, birth_year FROM students WHERE id=$1', [studentId])).rows,
      ).toEqual([{ name: 'Synthetic learner Updated', birth_year: 2005 }])
      await same('/api/student/update', 409, profileUpdate)
      // The first saved phone became primary and revoked the prior login.
      await same('/api/student/update', 401, post(student, {}))
      const note = event({
        kind: 'note',
        studentId,
        date,
        text: 'Local offline note',
        tags: ['test'],
      })
      const studentSync = (operation: unknown) => post(teacher, { accountId: users[0], operation })
      await same('/api/student/sync', 200, studentSync({ kind: 'note', event: note }))
      await same(
        '/api/student/sync',
        200,
        studentSync({
          kind: 'contact',
          id: uuid(),
          studentId,
          clientTime: note.clientTime,
          expectedWhatsapp: '01001',
          whatsapp: ' +12025550199 ',
        }),
      )
      await same(
        '/api/student/sync',
        200,
        studentSync({
          kind: 'profile-v1',
          id: uuid(),
          studentId,
          clientTime: note.clientTime,
          expected: { location: null, motherPhone: null, otherPhone: null, otherPhoneLabel: null },
          changes: {
            location: ' Local classroom ',
            motherPhone: '01003',
            otherPhone: '01004',
            otherPhoneLabel: ' Sister ',
          },
        }),
      )
      expect(
        (
          await pool.query(
            'SELECT whatsapp, location, personal_phone, mother_phone, other_phone, other_phone_label FROM students WHERE id=$1',
            [studentId],
          )
        ).rows,
      ).toEqual([
        {
          whatsapp: '+12025550199',
          location: 'Local classroom',
          personal_phone: '01001',
          mother_phone: '01003',
          other_phone: '01004',
          other_phone_label: 'Sister',
        },
      ])
      await same('/api/student/attendance', 401, { headers: student })
      for (const endpoint of endpoints)
        expect((await requestSignIn(originalPhone, endpoint)).status).toBe(401)
      const updatedPhone = '+12025550199'
      student = await signIn(updatedPhone, users[2])
      await same('/api/student/attendance', 200, { headers: student })
      expect(await same('/api/diagnostics', 400, post(teacher, {}))).toEqual({
        error: 'Website diagnostics retired',
      })
      await same('/api/diagnostics/journeys', 404, { headers: admin })
      await same('/api/diagnostics/events', 404, { headers: admin })
      expect(await same('/api/diagnostics/replay', 400, post(teacher, {}))).toEqual({
        error: 'Session replay retired',
      })
      await same('/api/diagnostics/replay', 404, { headers: admin })
      const settings = post(admin, {
        id: courseIds[0],
        attendanceMinimum: 60,
        practicalMinimum: 75,
        theoryMinimum: 75,
      })
      await same('/api/admin/courses/settings', 409, {
        ...settings,
        headers: {
          ...admin,
          'content-type': 'application/json',
          'x-edit-time': new Date(Date.now() + 120000).toISOString(),
          'x-edit-base': '999999999999999999',
          'x-edit-id': uuid(),
        },
      })
      const correction = {
        id: uuid(),
        actor: 'Synthetic administrator',
        clientTime: '2026-11-20T14:00:00.000Z',
        receivedAt: '',
        payload: { kind: 'reversal', targetId: events[3].id, reason: 'Synthetic correction' },
      }
      const correct = (principal: typeof teacher, event = correction) =>
        fetch(`${rustOrigin}/api/events/correct`, jsonPost(principal, { events: [event] }))
      expect((await correct(teacher)).status).toBe(403)
      for (let attempt = 0; attempt < 2; attempt++) {
        const response = await correct(admin)
        expect(response.status).toBe(200)
        expect(await response.json()).toEqual({ saved: 1 })
      }
      expect(
        (
          await correct(admin, {
            ...correction,
            payload: { ...correction.payload, reason: 'Conflicting retry' },
          })
        ).status,
      ).toBe(409)
      expect(
        (
          await correct(admin, {
            ...correction,
            id: uuid(),
            payload: { ...correction.payload, targetId: correction.id },
          })
        ).status,
      ).toBe(403)
      expect(
        (
          await pool.query('SELECT count(*)::int AS count FROM events WHERE id = $1', [
            correction.id,
          ])
        ).rows[0].count,
      ).toBe(1)

      const [
        legacyName,
        olderName,
        qualifiedId,
        enrolledName,
        rejectedName,
        raceA,
        raceB,
        distinctA,
        distinctB,
        distinctC,
        groupedNamesake,
        ungroupedNamesake,
      ] = nameChecks
      await pool.query(
        `INSERT INTO students (id,name,active,birth_year)
         VALUES ($1,' عبدُ اللّٰه   الاختباري ',false,2005),($2,'عبدالله الاختباري',false,2006)`,
        [legacyName, olderName],
      )
      const profile = {
        studentId: qualifiedId,
        firstName: 'عبد\u00a0الله',
        lastName: 'الاختباري',
        teacherId: null,
        active: true,
        group: '',
      }
      const create = (body: Record<string, unknown>, enroll = false) =>
        fetch(`${rustOrigin}/api/admin/students${enroll ? '/enroll' : ''}`, jsonPost(admin, body))
      const rejects = async (response: Response, status: number, error: string) => {
        expect(response.status).toBe(status)
        expect(await response.json()).toMatchObject({ error })
      }
      const sharedName = { ...profile, firstName: 'أحمد', lastName: 'النهري' }
      const groupedStudent = {
        ...sharedName,
        studentId: groupedNamesake,
        group: 'Synthetic group',
        fatherName: 'أكرم',
      }
      const ungroupedStudent = {
        ...sharedName,
        studentId: ungroupedNamesake,
        birthYear: 2011,
        fatherName: 'ناصر',
      }
      for (const student of [groupedStudent, ungroupedStudent]) {
        const saved = await create(student)
        expect(saved.status).toBe(200)
        expect(await saved.json()).not.toHaveProperty('duplicateCandidates')
      }
      await rejects(
        await create({ ...ungroupedStudent, fatherName: 'اكرم' }),
        409,
        'student_name_duplicate',
      )
      const missingFather = await create({ ...sharedName, studentId: rejectedName })
      expect(missingFather.status).toBe(409)
      expect(await missingFather.json()).toMatchObject({
        duplicateCandidates: expect.arrayContaining([
          expect.objectContaining({ studentId: groupedNamesake }),
          expect.objectContaining({ studentId: ungroupedNamesake }),
        ]),
      })
      await pool.query('UPDATE students SET father_name = NULL WHERE id = $1', [ungroupedNamesake])
      const missingExistingFather = await create({
        ...sharedName,
        studentId: rejectedName,
        fatherName: 'مروان',
      })
      expect(missingExistingFather.status).toBe(409)
      expect(await missingExistingFather.json()).toMatchObject({
        duplicateCandidates: [expect.objectContaining({ studentId: ungroupedNamesake })],
      })
      await pool.query('UPDATE students SET father_name = $2 WHERE id = $1', [
        ungroupedNamesake,
        ungroupedStudent.fatherName,
      ])
      const suggest = (principal: typeof admin, name: Record<string, unknown>) =>
        fetch(`${rustOrigin}/api/student/name-suggestions`, jsonPost(principal, name))
      const typo = { firstName: 'أحمد', lastName: 'النهريي' }
      const similar = await suggest(admin, { ...typo, fatherName: 'اكرم' })
      expect(similar.status).toBe(200)
      expect(await similar.json()).toEqual({
        suggestions: [
          { studentId: groupedNamesake, name: 'أحمد النهري', group: 'Synthetic group' },
        ],
      })
      for (const input of [
        { ...typo, fatherName: 'مروان' },
        { firstName: 'احمد', lastName: 'النهري' },
        { firstName: 'أحمد', lastName: '' },
      ]) {
        const response = await suggest(admin, input)
        expect(response.status).toBe(200)
        expect(await response.json()).toEqual({ suggestions: [] })
      }
      expect((await suggest(teacher, typo)).status).toBe(403)
      expect(
        await (await suggest(teacher, { ...typo, studentId: ungroupedNamesake })).json(),
      ).toEqual({ suggestions: [] })

      await rejects(await create({ ...profile, lastName: ' ' }), 400, 'student_last_name_required')
      const inactiveOnly = await create(profile)
      expect(inactiveOnly.status).toBe(200)
      expect(await inactiveOnly.json()).toMatchObject({
        duplicateCandidates: expect.arrayContaining([
          expect.objectContaining({ studentId: legacyName, active: false }),
          expect.objectContaining({ studentId: olderName, active: false }),
        ]),
      })
      const named = {
        ...profile,
        fatherName: 'Synthetic Parent',
        birthYear: 2007,
        fatherPhone: '01002',
      }
      expect((await create(named)).status).toBe(200)
      const edit = await create(profile)
      expect(edit.status).toBe(200)
      expect(neonAdminBoardSchema.parse(await edit.json()).students).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            studentId: qualifiedId,
            fatherPhone: '01002',
            fatherName: 'Synthetic Parent',
            nameQualifier: 'Synthetic Parent',
          }),
        ]),
      )
      const enrollment = { id: nameCheckEnrollment, courseId: courseIds[0], level: 'Initial' }
      const enrolling = {
        ...profile,
        studentId: enrolledName,
        firstName: 'عبدالله',
        group: 'Other group',
        fatherName: 'synthetic   parent',
      }
      await rejects(
        await create({ student: enrolling, enrollment }, true),
        409,
        'student_birth_year_required',
      )
      await rejects(
        await create({ student: { ...enrolling, birthYear: 2007 }, enrollment }, true),
        409,
        'student_name_duplicate',
      )
      expect(
        (await pool.query('SELECT id FROM students WHERE id=$1', [enrolledName])).rowCount,
      ).toBe(0)
      const differentYear = await create(
        { student: { ...enrolling, birthYear: 2008 }, enrollment },
        true,
      )
      expect(differentYear.status).toBe(409)
      expect(await differentYear.json()).toMatchObject({
        duplicateCandidates: expect.arrayContaining([
          expect.objectContaining({
            studentId: qualifiedId,
            active: true,
            fatherName: 'Synthetic Parent',
            birthYear: 2007,
          }),
          expect.objectContaining({ studentId: legacyName, active: false }),
        ]),
      })
      const combined = {
        student: { ...enrolling, birthYear: 2008, allowDuplicate: true },
        enrollment,
      }
      expect((await create(combined, true)).status).toBe(200)
      expect((await create(combined, true)).status).toBe(200)
      expect(
        (
          await pool.query('SELECT student_id FROM course_enrollments WHERE id=$1', [
            nameCheckEnrollment,
          ])
        ).rows,
      ).toEqual([{ student_id: enrolledName }])
      await rejects(
        await create({ ...named, studentId: rejectedName }),
        409,
        'student_name_duplicate',
      )
      await pool.query('UPDATE students SET father_name = $2 WHERE id = $1', [
        studentId,
        'Sample Parent',
      ])
      const scoped = await fetch(`${rustOrigin}/api/notebook`, { headers: admin })
      expect(scoped.status).toBe(200)
      const { students: scopedStudents } = neonSnapshotSchema.parse(await scoped.json())
      expect(scopedStudents).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            studentId,
            fatherName: 'Sample Parent',
            personalPhone: '01001',
            motherPhone: '01003',
            otherPhone: '01004',
            otherPhoneLabel: 'Sister',
          }),
          expect.objectContaining({ studentId: legacyName, nameQualifier: '2005' }),
          expect.objectContaining({ studentId: olderName, nameQualifier: '2006' }),
          expect.objectContaining({
            studentId: qualifiedId,
            name: 'عبد\u00a0الله الاختباري',
            fatherName: 'Synthetic Parent',
            nameQualifier: 'Synthetic Parent, 2007',
          }),
          expect.objectContaining({
            studentId: enrolledName,
            nameQualifier: 'synthetic   parent, 2008',
          }),
        ]),
      )
      const teacherNotebook = await fetch(`${rustOrigin}/api/notebook`, { headers: teacher })
      expect(teacherNotebook.status).toBe(200)
      expect(neonSnapshotSchema.parse(await teacherNotebook.json()).students).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ studentId, fatherName: 'Sample Parent' }),
        ]),
      )
      const replay = await fetch(`${rustOrigin}/api/events`, post(teacher, { events: [unscoped] }))
      expect(replay.status).toBe(200)
      expect(neonSnapshotSchema.parse(await replay.json()).students).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ studentId, fatherName: 'Sample Parent' }),
        ]),
      )
      const studentNotebook = await fetch(`${rustOrigin}/api/notebook`, { headers: student })
      expect(studentNotebook.status).toBe(403)
      const studentPortal = await fetch(`${rustOrigin}/api/student/attendance`, {
        headers: student,
      })
      expect(studentPortal.status).toBe(200)
      const portalBody = await studentPortal.text()
      expect(portalBody).not.toContain('"fatherName"')
      expect(portalBody).not.toContain('Sample Parent')
      expect(portalBody).not.toMatch(
        /personalPhone|fatherPhone|motherPhone|otherPhone|unspecifiedPhone|Sister/,
      )
      const options = await fetch(`${rustOrigin}/api/points/options`, { headers: admin })
      expect(options.status).toBe(200)
      expect(await options.json()).toMatchObject({
        students: expect.arrayContaining([
          expect.objectContaining({ id: qualifiedId, nameQualifier: 'Synthetic Parent, 2007' }),
        ]),
      })
      const racing = await Promise.all(
        [raceA, raceB].map((studentId) =>
          create({
            ...profile,
            studentId,
            firstName: studentId === raceA ? 'عبدالرحمن' : 'عبد الرحمن',
          }),
        ),
      )
      expect(racing.map((response) => response.status).sort()).toEqual([200, 409])
      expect(await racing.find((response) => response.status === 409)?.json()).toMatchObject({
        error: 'student_father_name_required',
      })
      for (const [studentId, firstName] of [
        [distinctA, 'عمار'],
        [distinctB, 'عمر'],
        [distinctC, 'أحمد'],
      ])
        expect((await create({ ...profile, studentId, firstName })).status).toBe(200)

      await pool.query("INSERT INTO courses (id,name) VALUES ($1,'Quick attendance course')", [
        quickCourse,
      ])
      const quick = {
        student: {
          ...profile,
          studentId: quickLearner,
          firstName: 'Quick',
          lastName: 'Learner',
          teacherId,
        },
        enrollment: { id: uuid(), courseId: quickCourse },
        attendance: { id: uuid(), date, clientTime: '2026-11-20T14:00:00.000Z' },
      }
      const addWithAttendance = (principal: typeof admin, body = quick) =>
        fetch(`${rustOrigin}/api/admin/students/attendance`, jsonPost(principal, body))
      expect((await addWithAttendance(teacher)).status).toBe(403)
      const rejected = {
        student: { ...quick.student, studentId: rejectedQuickLearner, lastName: 'Rejected' },
        enrollment: { id: enrollmentIds[0], courseId: quickCourse },
        attendance: { ...quick.attendance, id: uuid() },
      }
      expect((await addWithAttendance(admin, rejected)).status).toBe(409)
      expect(
        (await pool.query('SELECT id FROM students WHERE id=$1', [rejectedQuickLearner])).rowCount,
      ).toBe(0)
      expect(
        (await pool.query('SELECT id FROM events WHERE id=$1', [rejected.attendance.id])).rowCount,
      ).toBe(0)

      const saves = await Promise.all([addWithAttendance(admin), addWithAttendance(admin)])
      expect(saves.map((response) => response.status)).toEqual([200, 200])
      const quickNamesake = {
        student: { ...quick.student, studentId: rejectedQuickLearner },
        enrollment: { ...quick.enrollment, id: uuid() },
        attendance: { ...quick.attendance, id: uuid() },
      }
      const warning = await addWithAttendance(admin, quickNamesake)
      expect(warning.status).toBe(409)
      expect(await warning.json()).toMatchObject({
        duplicateCandidates: [
          expect.objectContaining({
            studentId: quickLearner,
            name: 'Quick Learner',
            enrollments: [expect.objectContaining({ courseId: quickCourse, active: true })],
            recentAttendance: [expect.objectContaining({ date, status: 'present' })],
          }),
        ],
      })
      expect(
        (await pool.query('SELECT id FROM students WHERE id=$1', [rejectedQuickLearner])).rowCount,
      ).toBe(0)
      const checkQuickMark = async () => {
        const { rows } = await pool.query(
          `SELECT e.id, e.actor, ce.course_id, ce.id AS enrollment_id,
                  wartaq_event_payload(e.payload,e.payload_packed,e.student_id,e.enrollment_id) AS payload
           FROM events e JOIN course_enrollments ce ON ce.id=e.enrollment_id WHERE e.student_id=$1`,
          [quickLearner],
        )
        expect(rows).toEqual([
          {
            id: quick.attendance.id,
            actor: 'Synthetic administrator',
            course_id: quickCourse,
            enrollment_id: quick.enrollment.id,
            payload: { ...mark('present', quick.enrollment.id), studentId: quickLearner },
          },
        ])
      }
      await checkQuickMark()
      expect(
        (
          await addWithAttendance(admin, {
            ...quick,
            attendance: { ...quick.attendance, date: '2026-11-21' },
          })
        ).status,
      ).toBe(409)
      await pool.query('UPDATE courses SET open=false WHERE id=$1', [quickCourse])
      await pool.query('UPDATE course_enrollments SET active=false WHERE id=$1', [
        quick.enrollment.id,
      ])
      await pool.query("UPDATE students SET location='Updated location' WHERE id=$1", [
        quickLearner,
      ])
      expect(
        (
          await addWithAttendance(admin, {
            ...rejected,
            enrollment: { ...rejected.enrollment, id: uuid() },
          })
        ).ok,
      ).toBe(false)
      expect((await addWithAttendance(admin)).status).toBe(200)
      await checkQuickMark()
      expect(
        (
          await pool.query(
            'SELECT s.location, ce.active FROM students s JOIN course_enrollments ce ON ce.student_id=s.id WHERE s.id=$1',
            [quickLearner],
          )
        ).rows,
      ).toEqual([{ location: 'Updated location', active: false }])
      await pool.query(
        "INSERT INTO events (id,teacher_id,student_id,actor,client_time,payload) VALUES ($1,$2,$3,'Synthetic teacher',now(),$4)",
        [uuid(), teacherId, studentId, { kind: 'unknown' }],
      )
      await same('/api/student/attendance', 400, { headers: student })
      await same('/api/notebook', 400, { headers: teacher })
      await pool.query(
        'UPDATE app_accounts SET invitation_request_id = $2, invitation_requires_setup = true WHERE auth_user_id = $1',
        [users[2], uuid()],
      )
      await same('/api/student/attendance', 403, { headers: student })
      await same('/api/me/invitation-profile', 400, jsonPost(student, { newPassword: password }))
      const otherStudentSession = await signIn(updatedPhone, users[2], rust.origin)
      const invitation = await fetch(
        `${rust.origin}/api/me/invitation-profile`,
        jsonPost(student, { newPassword: changedPassword }),
      )
      expect(invitation.status).toBe(200)
      expect(await invitation.json()).toEqual({ saved: true, sessionRevoked: false })
      await same('/api/me', 200, { headers: student })
      await same('/api/me', 401, { headers: otherStudentSession })
      await pool.query(
        "UPDATE app_accounts SET expires_at = '2000-01-01T00:00:00Z' WHERE auth_user_id = $1",
        [users[0]],
      )
      await same('/api/me', 403, { headers: teacher })
      await pool.query('DELETE FROM neon_auth.session WHERE "userId" = $1', [users[2]])
      await same('/api/me', 401, { headers: student })
    } finally {
      await Promise.all([node?.close(), rust?.close()])
      await pool.query('DELETE FROM events WHERE student_id = ANY($1::uuid[])', [
        [studentId, quickLearner, rejectedQuickLearner, ...journeyStudents],
      ])
      await pool.query('DELETE FROM telegram_conversation_turns WHERE trace = $1', [trace])
      await pool.query('DELETE FROM neon_auth.verification WHERE identifier = ANY($1::text[])', [
        telegramGrants,
      ])
      await pool.query('DELETE FROM grade_sync_receipts WHERE request_id = ANY($1::uuid[])', [
        receipts,
      ])
      await pool.query('DELETE FROM app_accounts WHERE auth_user_id = ANY($1::text[])', [users])
      await pool.query(
        `WITH removed AS (
        DELETE FROM app_accounts WHERE roster_provisioned AND student_id = ANY($1::uuid[]) RETURNING auth_user_id
      ) DELETE FROM neon_auth."user" WHERE id::text IN (SELECT auth_user_id FROM removed)`,
        [[quickLearner, rejectedQuickLearner, ...nameChecks]],
      )
      await pool.query('DELETE FROM course_enrollments WHERE id = ANY($1::uuid[])', [
        [...enrollmentIds, publicEnrollmentId, nameCheckEnrollment],
      ])
      await pool.query('DELETE FROM course_enrollments WHERE student_id = ANY($1::uuid[])', [
        [quickLearner, rejectedQuickLearner, ...journeyStudents],
      ])
      await removeQrStations()
      await pool.query('DELETE FROM groups WHERE course_id=$1', [publicCourseId])
      await pool.query('DELETE FROM courses WHERE id = ANY($1::uuid[])', [
        [...courseIds, publicCourseId, quickCourse, globalOnlyCourseId],
      ])
      await pool.query('DELETE FROM students WHERE id = ANY($1::uuid[])', [
        [
          studentId,
          historicalId,
          searchAlternate,
          quickLearner,
          rejectedQuickLearner,
          ...journeyStudents,
          ...nameChecks,
        ],
      ])
      await pool.query('DELETE FROM groups WHERE teacher_id = ANY($1::uuid[])', [
        [teacherId, adminId],
      ])
      await pool.query('DELETE FROM teachers WHERE id = ANY($1::uuid[])', [[teacherId, adminId]])
      await pool.query('DELETE FROM neon_auth."user" WHERE id = ANY($1::uuid[])', [users])
      await pool.end()
    }
  },
  30_000,
)

parity(
  'Rust enrolls or rejoins an existing student with one Present mark',
  async () => {
    if (!databaseUrl || !binary)
      throw new Error('A disposable database and Rust binary are required')
    const pool = new Pool({ connectionString: databaseUrl })
    const uuid = () => crypto.randomUUID()
    const [adminId, teacherId, adminUser, teacherUser, withdrawnId, otherEnrollment] = Array.from(
      { length: 6 },
      uuid,
    )
    const students = Array.from({ length: 5 }, uuid)
    const [withdrawn, firstManual, firstAutomatic, inactive, deleted] = students
    const courses = Array.from({ length: 3 }, uuid)
    const [manual, automatic, closed] = courses
    const slot = await listenFetch(() => new Response(null, { status: 404 }), {
      hostname: '127.0.0.1',
      port: 0,
    })
    const { origin } = slot
    await slot.close()
    let rust: Awaited<ReturnType<typeof startRustBackend>> | undefined
    const password = 'synthetic-enroll-present-password'
    const actor = 'Synthetic enrollment administrator'
    const date = '2026-11-20'
    const request = (courseId: string, studentId: string) => ({
      courseId,
      studentId,
      attendance: { id: uuid(), date, clientTime: new Date().toISOString() },
    })
    const endpoint = '/api/admin/attendance/enroll-present'
    try {
      rust = await startRustBackend(
        binary,
        databaseUrl,
        { publicOrigin: origin, port: new URL(origin).port },
        randomBytes(32).toString('hex'),
      )
      const signIn = async (
        id: string,
        user: ReturnType<typeof uuid>,
        role: 'administrator' | 'teacher',
        phone: string,
      ) => {
        await createIdentity(pool, actor, password, user)
        await pool.query(
          "INSERT INTO teachers (id, auth_user_id, name, access_mode) VALUES ($1,$2,$3,'read_write')",
          [id, user, actor],
        )
        await pool.query(
          'INSERT INTO app_accounts (auth_user_id,role,teacher_id,verified_phone) VALUES ($1,$2,$3,$4)',
          [user, role, id, phone],
        )
        const response = await fetch(`${origin}/api/auth/sign-in/phone`, {
          method: 'POST',
          headers: { origin, 'content-type': 'application/json' },
          body: JSON.stringify({ phone, password }),
        })
        expect(response.status).toBe(200)
        return {
          origin,
          cookie: response.headers
            .getSetCookie()
            .map((item) => item.split(';')[0])
            .join('; '),
          'x-user-id': user,
          'content-type': 'application/json',
        }
      }
      const admin = await signIn(adminId, adminUser, 'administrator', '+12025550185')
      const teacher = await signIn(teacherId, teacherUser, 'teacher', '+12025550186')
      const post = (body: ReturnType<typeof request>, headers = admin) =>
        fetch(`${origin}${endpoint}`, {
          method: 'POST',
          headers: {
            ...headers,
            'x-edit-id': body.attendance.id,
            'x-edit-time': body.attendance.clientTime,
          },
          body: JSON.stringify(body),
        })
      await pool.query(
        `INSERT INTO students (id,name,teacher_id,active,deleted_at)
         VALUES ($1,'Withdrawn learner',$6,true,NULL),($2,'Manual learner',NULL,true,NULL),
                ($3,'Automatic learner',NULL,true,NULL),($4,'Inactive learner',NULL,false,NULL),
                ($5,'Deleted learner',NULL,false,now())`,
        [...students, teacherId],
      )
      await pool.query(
        "INSERT INTO courses (id,name,requires_enrollment,open) VALUES ($1,'Manual',true,true),($2,'Automatic',false,true),($3,'Closed',true,false)",
        courses,
      )
      await pool.query(
        `INSERT INTO course_enrollments (id,course_id,student_id,teacher_id,active,level,practical,theory,notes,folder_received_on,quran_juz_received_on)
         VALUES ($1,$2,$3,$4,false,'Level 2',87.5,91,'Keep grades','2026-11-18','2026-11-19'),
                ($5,$6,$3,NULL,false,'Other course',NULL,NULL,'Other course',NULL,NULL)`,
        [withdrawnId, manual, withdrawn, teacherId, otherEnrollment, automatic],
      )
      const memberships = async () =>
        (
          await pool.query(
            `SELECT id,course_id,student_id,teacher_id,active,level,practical,theory,notes,
                    folder_received_on::text,quran_juz_received_on::text
             FROM course_enrollments WHERE student_id=ANY($1::uuid[]) ORDER BY id`,
            [students],
          )
        ).rows
      const initial = await memberships()
      const rejoin = request(manual, withdrawn)
      expect((await post(rejoin, teacher)).status).toBe(403)
      await pool.query("UPDATE teachers SET access_mode='read_only' WHERE id=$1", [adminId])
      expect((await post(rejoin)).status).toBe(403)
      await pool.query("UPDATE teachers SET access_mode='read_write' WHERE id=$1", [adminId])
      expect((await post(request(manual, inactive))).status).toBe(409)
      expect((await post(request(manual, deleted))).status).toBe(409)
      expect((await post(request(closed, firstManual))).status).toBe(409)
      expect(
        (await post({ ...rejoin, attendance: { ...rejoin.attendance, date: '2026-02-30' } }))
          .status,
      ).toBe(400)
      expect(await memberships()).toEqual(initial)

      // Force the ledger insert to fail after the membership update.
      await pool.query(
        `ALTER TABLE events ADD CONSTRAINT enroll_present_test_reject CHECK (id <> '${rejoin.attendance.id}') NOT VALID`,
      )
      expect((await post(rejoin)).status).toBe(500)
      expect(await memberships()).toEqual(initial)
      await pool.query('ALTER TABLE events DROP CONSTRAINT enroll_present_test_reject')

      const rejoinResponses = await Promise.all([post(rejoin), post(rejoin)])
      for (const response of rejoinResponses) {
        expect(response.status).toBe(200)
        expect(await response.json()).toEqual({ saved: true })
      }
      expect(await memberships()).toEqual(
        initial.map((row) => (row.id === withdrawnId ? { ...row, active: true } : row)),
      )
      const first = request(manual, firstManual)
      const competingRequest = request(manual, firstManual)
      const competing = await Promise.all([post(first), post(competingRequest)])
      expect(competing.map((response) => response.status).sort()).toEqual([200, 409])
      const auto = request(automatic, firstAutomatic)
      expect((await post(auto)).status).toBe(200)
      const findFirstMarks = async () =>
        (
          await pool.query<{ id: string; course_id: string; provisional_preserved: boolean }>(
            `SELECT e.id, ce.course_id, ce.id=ashbal_provisional_enrollment(ce.course_id,ce.student_id) AS provisional_preserved
           FROM events e JOIN course_enrollments ce ON ce.id=e.enrollment_id
           WHERE e.student_id=ANY($1::uuid[]) AND ce.active AND e.payload->>'status'='present'
           ORDER BY e.sequence`,
            [[firstManual, firstAutomatic]],
          )
        ).rows
      expect(await findFirstMarks()).toEqual([
        {
          id: (competing[0].ok ? first : competingRequest).attendance.id,
          course_id: manual,
          provisional_preserved: false,
        },
        { id: auto.attendance.id, course_id: automatic, provisional_preserved: true },
      ])
      const { rows: withdrawals } = await pool.query<{ next_time: Date }>(
        `UPDATE course_enrollments SET active=false WHERE course_id=$1 AND student_id=$2
         RETURNING edit_time + interval '1 millisecond' AS next_time`,
        [automatic, firstAutomatic],
      )
      const autoRejoin = request(automatic, firstAutomatic)
      autoRejoin.attendance.clientTime = withdrawals[0].next_time.toISOString()
      expect((await post(autoRejoin)).status).toBe(200)
      expect(await findFirstMarks()).toContainEqual({
        id: autoRejoin.attendance.id,
        course_id: automatic,
        provisional_preserved: true,
      })
      const marks = async () =>
        (
          await pool.query(
            `SELECT id,actor,wartaq_event_payload(payload,payload_packed,student_id,enrollment_id) AS payload
             FROM events WHERE student_id=$1 ORDER BY sequence`,
            [withdrawn],
          )
        ).rows
      const present = {
        kind: 'attendance',
        studentId: withdrawn,
        enrollmentId: withdrawnId,
        date,
        status: 'present',
      }
      expect(await marks()).toEqual([{ id: rejoin.attendance.id, actor, payload: present }])
      const later = {
        id: uuid(),
        actor,
        clientTime: `${date}T06:10:00.000Z`,
        receivedAt: `${date}T06:10:00.000Z`,
        payload: { ...present, status: 'excused' },
      }
      const edit = await fetch(`${origin}/api/attendance/sync`, {
        method: 'POST',
        headers: admin,
        body: JSON.stringify({
          accountId: adminUser,
          records: [{ event: later, expectedEventId: rejoin.attendance.id }],
        }),
      })
      expect(edit.status).toBe(200)
      expect(await edit.json()).toMatchObject({ outcomes: [{ kind: 'saved' }] })
      await pool.query('UPDATE course_enrollments SET active=false WHERE id=$1', [withdrawnId])
      expect((await post(rejoin)).status).toBe(200)
      expect(
        (await post({ ...rejoin, attendance: { ...rejoin.attendance, date: '2026-11-21' } }))
          .status,
      ).toBe(409)
      expect(await memberships()).toEqual(expect.arrayContaining(initial))
      expect(await marks()).toEqual([
        { id: rejoin.attendance.id, actor, payload: present },
        { id: later.id, actor, payload: later.payload },
      ])

      // Different grants, courses and students can race with the same event ID.
      await pool.query("UPDATE app_accounts SET role='administrator' WHERE auth_user_id=$1", [
        teacherUser,
      ])
      const crossCourse = request(automatic, firstManual)
      const otherCrossCourse = {
        ...request(manual, firstAutomatic),
        attendance: crossCourse.attendance,
      }
      const crossResponses = await Promise.all([post(crossCourse), post(otherCrossCourse, teacher)])
      expect(crossResponses.map((response) => response.status).sort()).toEqual([200, 409])
      const winner = crossResponses[0].ok ? crossCourse : otherCrossCourse
      expect(
        (
          await pool.query(
            `SELECT course_id,student_id FROM course_enrollments
           WHERE (course_id=$1 AND student_id=$2) OR (course_id=$3 AND student_id=$4)`,
            [automatic, firstManual, manual, firstAutomatic],
          )
        ).rows,
      ).toEqual([{ course_id: winner.courseId, student_id: winner.studentId }])
      expect(
        (await pool.query('SELECT student_id FROM events WHERE id=$1', [winner.attendance.id]))
          .rows,
      ).toEqual([{ student_id: winner.studentId }])
    } finally {
      await rust?.close()
      await pool.query('ALTER TABLE events DROP CONSTRAINT IF EXISTS enroll_present_test_reject')
      await pool.query('DELETE FROM events WHERE student_id=ANY($1::uuid[])', [students])
      await pool.query('DELETE FROM course_enrollments WHERE course_id=ANY($1::uuid[])', [courses])
      await pool.query('DELETE FROM courses WHERE id=ANY($1::uuid[])', [courses])
      await pool.query('DELETE FROM students WHERE id=ANY($1::uuid[])', [students])
      await pool.query('DELETE FROM app_accounts WHERE auth_user_id=ANY($1::text[])', [
        [adminUser, teacherUser],
      ])
      await pool.query('DELETE FROM groups WHERE teacher_id=ANY($1::uuid[])', [
        [adminId, teacherId],
      ])
      await pool.query('DELETE FROM teachers WHERE id=ANY($1::uuid[])', [[adminId, teacherId]])
      await pool.query('DELETE FROM neon_auth."user" WHERE id=ANY($1::uuid[])', [
        [adminUser, teacherUser],
      ])
      await pool.end()
    }
  },
  30_000,
)

parity(
  'the Rust teacher notebook records across groups and enrolls eligible students on their first save',
  async () => {
    if (!databaseUrl || !binary)
      throw new Error('A disposable database and Rust binary are required')
    const pool = new Pool({ connectionString: databaseUrl })
    const uuid = () => crypto.randomUUID()
    const teacherId = uuid()
    const otherTeacherId = uuid()
    const learners = Array.from({ length: 5 }, uuid)
    const [attendance, points, withdrawn, unassigned, inactive] = learners
    const courses = Array.from({ length: 3 }, uuid)
    const [automatic, manual, closed] = courses
    const secret = randomBytes(32).toString('hex')
    const password = 'synthetic-enrollment-password'
    let user: string | undefined
    let rust: Awaited<ReturnType<typeof startRustBackend>> | undefined
    try {
      const slot = await listenFetch(() => new Response(null, { status: 404 }), {
        hostname: '127.0.0.1',
        port: 0,
      })
      const { origin } = slot
      await slot.close()
      rust = await startRustBackend(
        binary,
        databaseUrl,
        {
          publicOrigin: origin,
          port: new URL(origin).port,
        },
        secret,
      )
      user = await createIdentity(pool, 'Synthetic enrollment teacher', password)
      await pool.query(
        "INSERT INTO teachers (id, auth_user_id, name, access_mode) VALUES ($1,$2,'Synthetic enrollment teacher','read_write')",
        [teacherId, user],
      )
      await pool.query(
        "INSERT INTO app_accounts (auth_user_id,role,teacher_id,verified_phone) VALUES ($1,'teacher',$2,'+12025550184')",
        [user, teacherId],
      )
      await pool.query(
        "INSERT INTO teachers (id, auth_user_id, name, access_mode) VALUES ($1,$2,'Other group teacher','read_write')",
        [otherTeacherId, `ashbal:roster-teacher:${otherTeacherId}`],
      )
      for (const learner of learners) {
        await pool.query(
          "INSERT INTO students (id,name,teacher_id,group_name,active) VALUES ($1,'Synthetic learner',$2,'Level 2',$3)",
          [
            learner,
            learner === points ? otherTeacherId : learner === unassigned ? null : teacherId,
            learner !== inactive,
          ],
        )
      }
      await pool.query(
        "INSERT INTO courses (id,name,requires_enrollment,open) VALUES ($1,'Automatic',false,true),($2,'Manual',true,true),($3,'Closed',false,false)",
        courses,
      )
      await pool.query(
        "INSERT INTO course_enrollments (id,course_id,student_id,level,active) VALUES ($1,$2,$3,'',false)",
        [uuid(), automatic, withdrawn],
      )
      const login = await fetch(`${origin}/api/auth/sign-in/phone`, {
        method: 'POST',
        headers: { origin, 'content-type': 'application/json' },
        body: JSON.stringify({ phone: '+12025550184', password }),
      })
      expect(login.status).toBe(200)
      const headers = {
        origin,
        cookie: login.headers
          .getSetCookie()
          .map((item) => item.split(';')[0])
          .join('; '),
        'x-user-id': user,
      }
      const notebook = await fetch(`${origin}/api/notebook`, { headers })
      expect(notebook.status).toBe(200)
      const { enrollments, students } = neonSnapshotSchema.parse(await notebook.json())
      expect(students).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ studentId: attendance, teacherId }),
          expect.objectContaining({ studentId: points, teacherId: otherTeacherId }),
          expect.objectContaining({ studentId: unassigned, teacherId: null }),
          expect.objectContaining({ studentId: inactive, active: false }),
        ]),
      )
      const provisional = enrollments.filter((entry) => entry.provisional)
      expect(provisional.map((entry) => [entry.courseId, entry.studentId])).toEqual(
        expect.arrayContaining([
          [automatic, attendance],
          [automatic, points],
          [automatic, unassigned],
        ]),
      )
      expect(provisional).toHaveLength(3)
      expect(enrollments.find((entry) => entry.studentId === withdrawn)?.active).toBe(false)
      const attendanceId = provisional.find((entry) => entry.studentId === attendance)?.id
      const pointsId = provisional.find((entry) => entry.studentId === points)?.id
      const unassignedId = provisional.find((entry) => entry.studentId === unassigned)?.id
      if (!attendanceId || !pointsId || !unassignedId)
        throw new Error('Missing automatic enrollment candidates')
      const options = await fetch(`${origin}/api/points/options`, { headers })
      expect(options.status).toBe(200)
      expect(await options.json()).toMatchObject({
        enrollments: expect.arrayContaining([
          expect.objectContaining({ id: pointsId, courseId: automatic, studentId: points }),
        ]),
      })
      const saved = async () =>
        (
          await pool.query(
            'SELECT id, level FROM course_enrollments WHERE course_id = $1 AND active ORDER BY id',
            [automatic],
          )
        ).rows
      expect(await saved()).toEqual([])

      const post = (path: string, body: unknown) =>
        fetch(`${origin}${path}`, {
          method: 'POST',
          headers: { ...headers, 'content-type': 'application/json' },
          body: JSON.stringify(body),
        })
      const date = '2026-11-20'
      const event = {
        id: uuid(),
        actor: 'Synthetic enrollment teacher',
        clientTime: `${date}T06:05:04.123Z`,
        receivedAt: `${date}T06:05:04.123Z`,
        payload: {
          kind: 'attendance',
          studentId: unassigned,
          enrollmentId: unassignedId,
          date,
          status: 'present',
        },
      }
      const mark = async (expectedEventId: string | null) => {
        const response = await post('/api/attendance/sync', {
          accountId: user,
          records: [{ event, expectedEventId }],
        })
        expect(response.status, await response.clone().text()).toBe(200)
        return response.json()
      }
      expect(await mark(uuid())).toMatchObject({ outcomes: [{ kind: 'conflict' }] })
      for (const [courseId, studentId] of [
        [manual, attendance],
        [closed, attendance],
        [automatic, withdrawn],
        [automatic, inactive],
      ]) {
        const virtual = await pool.query('SELECT ashbal_provisional_enrollment($1, $2) AS id', [
          courseId,
          studentId,
        ])
        const response = await post('/api/attendance/sync', {
          accountId: user,
          records: [
            {
              event: {
                ...event,
                id: uuid(),
                payload: { ...event.payload, studentId, enrollmentId: virtual.rows[0].id },
              },
              expectedEventId: null,
            },
          ],
        })
        expect(response.status).toBe(200)
        expect(await response.json()).toMatchObject({ outcomes: [{ kind: 'forbidden' }] })
      }
      expect(await saved()).toEqual([])
      expect(await mark(null)).toMatchObject({ outcomes: [{ kind: 'saved' }] })
      expect(await mark(null)).toMatchObject({ outcomes: [{ kind: 'saved' }] })
      expect((await post('/api/events', { events: [event] })).status).toBe(200)
      expect(await saved()).toEqual([{ id: unassignedId, level: '' }])

      const note = {
        ...event,
        id: uuid(),
        payload: {
          kind: 'note',
          studentId: points,
          date,
          text: 'Review the range',
          tags: ['review'],
        },
      }
      const noteResponse = await post('/api/student/sync', {
        accountId: user,
        operation: { kind: 'note', event: note },
      })
      expect(noteResponse.status).toBe(200)
      expect(await noteResponse.json()).toMatchObject({ kind: 'saved' })
      const reversal = {
        ...event,
        id: uuid(),
        payload: { kind: 'reversal', targetId: note.id, reason: 'Synthetic correction' },
      }
      expect((await post('/api/events', { events: [reversal] })).status).toBe(403)
      const details = {
        firstName: 'Synthetic learner',
        lastName: '',
        group: 'Level 2',
        whatsapp: null,
        location: null,
        birthYear: null,
      }
      expect(
        (
          await post('/api/student/update', {
            ...details,
            studentId: points,
            location: 'Classroom',
            expected: details,
          })
        ).status,
      ).toBe(200)
      expect(
        (
          await post('/api/student/update', {
            ...details,
            studentId: inactive,
            location: 'Classroom',
            expected: details,
          })
        ).status,
      ).toBe(403)
      expect((await fetch(`${origin}/api/notebook?focusView=history`, { headers })).status).toBe(
        403,
      )

      const assessment = {
        id: uuid(),
        studentId: points,
        enrollmentId: pointsId,
        sabr: 'Synthetic',
        mark: '',
        date,
      }
      expect((await post('/api/points/cst', { ...assessment, sabr: '' })).status).toBe(400)
      expect(await saved()).toHaveLength(1)
      expect((await post('/api/points/cst', assessment)).status).toBe(200)
      expect((await post('/api/points/cst', assessment)).status).toBe(200)
      expect(await saved()).toEqual(
        expect.arrayContaining([
          { id: unassignedId, level: '' },
          { id: pointsId, level: '' },
        ]),
      )
      expect(await saved()).toHaveLength(2)
      expect(
        (
          await pool.query('SELECT id::text FROM events WHERE id = ANY($1::uuid[])', [
            [event.id, assessment.id],
          ])
        ).rowCount,
      ).toBe(2)

      const manualPoint = {
        id: uuid(),
        studentId: points,
        teacherId,
        date,
        points: 5,
        reason: 'Practice',
      }
      expect((await post('/api/points/manual', manualPoint)).status).toBe(400)
      const creditedPoint = { ...manualPoint, id: uuid(), enrollmentId: pointsId }
      expect((await post('/api/points/manual', creditedPoint)).status).toBe(200)
      const readPoints = async (query: string) => {
        const response = await fetch(`${origin}/api/points/records?${query}`, { headers })
        expect(response.status).toBe(200)
        return response.json()
      }
      expect(await readPoints(`kind=manual&course=${automatic}`)).toMatchObject({
        records: [{ id: creditedPoint.id }],
        nextBefore: null,
      })
      expect(await readPoints(`kind=cst&course=${automatic}`)).toMatchObject({
        records: [{ id: assessment.id }],
      })
      expect(await readPoints(`kind=cst&course=${manual}`)).toEqual({
        records: [],
        nextBefore: null,
      })
      expect((await fetch(`${origin}/api/points/records?kind=manual`, { headers })).status).toBe(
        400,
      )
      expect(await readPoints(`kind=manual&scope=mine&course=${automatic}`)).toEqual({
        records: [],
        nextBefore: null,
      })
      const page = {
        id: uuid(),
        studentId: points,
        teacherId,
        fromPage: 123,
        toPage: 123,
        memorizedOn: date,
        enrollmentId: pointsId,
      }
      expect((await post('/api/memorization/record', page)).status).toBe(200)
      expect(
        (
          await post('/api/memorization/record', {
            ...page,
            id: uuid(),
            studentId: inactive,
            enrollmentId: null,
          })
        ).status,
      ).toBe(403)
      const foreignMemorization = await fetch(`${origin}/api/memorization?studentId=${points}`, {
        headers,
      })
      expect(foreignMemorization.status).toBe(200)
      expect(await foreignMemorization.json()).toMatchObject({ pages: [{ page: 123 }] })
      const formerMemorization = await fetch(`${origin}/api/memorization?studentId=${inactive}`, {
        headers,
      })
      expect(formerMemorization.status).toBe(200)
      const pageQuery = `kind=pages&course=${automatic}`
      const pages = z
        .object({ records: z.array(z.object({ id: z.uuid(), pageNumber: z.number() })) })
        .parse(await readPoints(pageQuery))
      expect(pages.records.map((record) => record.pageNumber)).toEqual([123])
      expect(
        (
          await post('/api/memorization/correct', {
            id: uuid(),
            studentId: points,
            kind: 'credit',
            eventId: pages.records[0].id,
            enrollmentId: null,
          })
        ).status,
      ).toBe(403)
      expect(await readPoints(pageQuery)).toMatchObject({ records: [{ pageNumber: 123 }] })
      expect(
        (await post('/api/memorization/record', { ...page, id: uuid(), enrollmentId: null }))
          .status,
      ).toBe(403)

      const ownMark = {
        ...event,
        id: uuid(),
        payload: {
          ...event.payload,
          studentId: points,
          enrollmentId: pointsId,
          date: '2026-11-21',
        },
      }
      const ownMarkResponse = await post('/api/attendance/sync', {
        accountId: user,
        records: [{ event: ownMark, expectedEventId: null }],
      })
      expect(ownMarkResponse.status).toBe(200)
      expect(await ownMarkResponse.json()).toMatchObject({ outcomes: [{ kind: 'saved' }] })
      await pool.query(
        `INSERT INTO events (id,teacher_id,student_id,actor,client_time,payload)
         SELECT gen_random_uuid(),$1::uuid,$2::text::uuid,'Synthetic enrollment teacher',now(),
                jsonb_build_object('kind','note','studentId',$2::text,'date',$3::text,
                                   'text','Historical note','tags',jsonb_build_array('history'))
         FROM generate_series(1,8001)`,
        [teacherId, inactive, date],
      )
      const focused = await fetch(
        `${origin}/api/notebook?focusView=student&focusStudent=${points}`,
        { headers },
      )
      expect(focused.status).toBe(200)
      const focusedBody = await focused.json()
      expect(focusedBody.focus).toEqual({ kind: 'student', sessionDates: { [pointsId]: [date] } })
      expect(focusedBody).toMatchObject({
        students: expect.arrayContaining([
          expect.objectContaining({ studentId: inactive, active: false }),
        ]),
        events: [
          expect.objectContaining({ id: note.id }),
          expect.objectContaining({ id: ownMark.id }),
        ],
      })
      for (const student of [attendance, withdrawn]) {
        const other = await fetch(
          `${origin}/api/notebook?focusView=student&focusStudent=${student}`,
          {
            headers,
          },
        )
        expect(other.status).toBe(200)
        const { focus } = await other.json()
        expect(focus).toEqual({ kind: 'student', sessionDates: {} })
      }
    } finally {
      await rust?.close()
      await pool.query('DELETE FROM events WHERE student_id = ANY($1::uuid[])', [learners])
      await pool.query('DELETE FROM course_enrollments WHERE course_id = ANY($1::uuid[])', [
        courses,
      ])
      await pool.query('DELETE FROM courses WHERE id = ANY($1::uuid[])', [courses])
      await pool.query('DELETE FROM students WHERE id = ANY($1::uuid[])', [learners])
      await pool.query('DELETE FROM app_accounts WHERE auth_user_id = $1', [user])
      await pool.query('DELETE FROM groups WHERE teacher_id = ANY($1::uuid[])', [
        [teacherId, otherTeacherId],
      ])
      await pool.query('DELETE FROM teachers WHERE id = ANY($1::uuid[])', [
        [teacherId, otherTeacherId],
      ])
      await pool.query('DELETE FROM neon_auth."user" WHERE id = $1', [user])
      await pool.end()
    }
  },
  30_000,
)
