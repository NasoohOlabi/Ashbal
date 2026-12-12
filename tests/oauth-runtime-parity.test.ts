import { createHash, randomBytes, randomInt } from 'node:crypto'
import { exportJWK, generateKeyPair, SignJWT } from 'jose'
import { Pool } from 'pg'
import { io } from 'socket.io-client'
import { expect, test } from 'vitest-runner'
import { z } from 'zod'
import { createIdentity } from './integration-identity'
import { startNodeIntegrationServer } from './integration-server'
import { startRustBackend } from './rust-backend-server'

const database = process.env.TEST_RAILWAY_DATABASE_URL
const binary = process.env.TEST_RUST_WEB_BINARY
const integration = database && binary ? test : test.skip
const clientSchema = z.object({ client_id: z.string(), client_secret: z.string() })
const redirectSchema = z.object({ url: z.string() })
const tokenSchema = z.object({ access_token: z.string(), refresh_token: z.string() })

async function verifyRefreshDuringSessionDeletion(
  pool: Pool,
  user: string,
  startRefresh: () => Promise<Response>,
) {
  const blocker = await pool.connect()
  let refresh: Promise<Response> | undefined
  try {
    await blocker.query('BEGIN')
    const held = await blocker.query<{ pid: number }>(
      'SELECT pg_backend_pid() AS pid FROM neon_auth.session WHERE "userId"=$1 FOR UPDATE',
      [user],
    )
    const pid = held.rows[0]?.pid
    if (held.rowCount !== 1 || pid === undefined) throw new Error('Expected one fixture session')
    refresh = startRefresh()
    await expect
      .poll(
        async () => {
          const result = await pool.query<{ waiting: boolean }>(
            `SELECT EXISTS (
               SELECT 1 FROM pg_stat_activity
               WHERE application_name='ashbal-rust-api' AND $1 = ANY(pg_blocking_pids(pid))
             ) AS waiting`,
            [pid],
          )
          return result.rows[0]?.waiting
        },
        { interval: 25, timeout: 5000 },
      )
      .toBe(true)
    await blocker.query('DELETE FROM neon_auth.session WHERE "userId"=$1', [user])
    await blocker.query('COMMIT')
    const response = await refresh
    expect(response.status).toBe(400)
    expect(await response.json()).toMatchObject({ error: 'invalid_grant' })
  } finally {
    await blocker.query('ROLLBACK').finally(() => blocker.release())
    await refresh?.catch(() => undefined)
  }
}

integration(
  'Rust and Better Auth can use each other’s stored OAuth grants',
  async () => {
    if (!database || !binary) throw new Error('A disposable database and Rust binary are required')
    process.env.FINGERPRINT_ENCRYPTION_KEY = Buffer.alloc(32, 7).toString('base64')
    const secret = randomBytes(32).toString('hex')
    const legacy = await startNodeIntegrationServer(database, secret)
    const pool = new Pool({ connectionString: database })
    const clients: string[] = []
    const teacher = crypto.randomUUID()
    let user = ''
    let native: Awaited<ReturnType<typeof startRustBackend>> | undefined
    try {
      native = await startRustBackend(
        binary,
        database,
        { publicOrigin: legacy.origin, port: '0' },
        secret,
        legacy.origin,
      )
      const resource = legacy.origin + '/mcp'
      const issuer = legacy.origin + '/api/auth'
      for (const origin of [legacy.origin, native.origin]) {
        const rejected = await fetch(
          origin + '/api/auth/oauth2/authorize?client_id=unknown-client&response_type=code',
          { headers: { accept: 'application/json' } },
        )
        const destination = new URL(redirectSchema.parse(await rejected.json()).url, origin)
        expect(destination.pathname).toBe('/api/auth/error')
        expect(destination.searchParams.get('error')).toBe('invalid_client')
        const page = await fetch(origin + destination.pathname + destination.search)
        expect(page.status).toBe(200)
        expect(page.headers.get('cache-control')).toBe('no-store')
        expect(page.headers.get('content-type')).toMatch(/^text\/html/)
        expect(await page.text()).toContain('client not found')
      }
      const markup = '<b>synthetic error</b>'
      const escaped = await fetch(
        native.origin + '/api/auth/error?error_description=' + encodeURIComponent(markup),
      )
      const html = await escaped.text()
      expect(html).toContain('&lt;b&gt;synthetic error&lt;/b&gt;')
      expect(html).not.toContain(markup)
      const redirect = 'http://127.0.0.1:39386/callback'
      const phone = `+1202${randomInt(0, 10_000_000).toString().padStart(7, '0')}`
      const password = randomBytes(32).toString('base64url')
      user = await createIdentity(pool, 'Synthetic OAuth administrator', password)
      await pool.query(
        "INSERT INTO teachers (id, auth_user_id, name, access_mode) VALUES ($1,$2,'OAuth fixture','read_write')",
        [teacher, user],
      )
      await pool.query(
        "INSERT INTO app_accounts (auth_user_id, role, verified_phone, teacher_id) VALUES ($1,'administrator',$2,$3)",
        [user, phone, teacher],
      )
      const json = (
        origin: string,
        path: string,
        body: unknown,
        headers?: Record<string, string>,
      ) =>
        fetch(origin + path, {
          method: 'POST',
          headers: { 'content-type': 'application/json', ...headers },
          body: JSON.stringify(body),
          redirect: 'manual',
        })
      const form = (origin: string, endpoint: string, fields: Record<string, string>) =>
        fetch(origin + '/api/auth/oauth2/' + endpoint, {
          method: 'POST',
          body: new URLSearchParams(fields),
        })
      const login = await json(
        legacy.origin,
        '/api/auth/sign-in/phone',
        { phone, password },
        {
          origin: legacy.origin,
        },
      )
      expect(login.status).toBe(200)
      const cookie = login.headers
        .getSetCookie()
        .find((value) => value.startsWith('better-auth.session_token='))
        ?.split(';')[0]
      if (!cookie) throw new Error('The Better Auth session cookie was missing')
      // Student search and creation require a fresh, explicitly scoped desktop grant.
      const studentOrigin = native.origin
      const createdStudent = crypto.randomUUID()
      const rosterIds = Array.from({ length: 24 }, () => crypto.randomUUID())
      const newProfileId = crypto.randomUUID()
      const eligibleTeacher = crypto.randomUUID()
      const teacherUser = await createIdentity(
        pool,
        'Synthetic enrollment teacher',
        randomBytes(32).toString('hex'),
      )
      try {
        await pool.query(
          "INSERT INTO teachers (id, auth_user_id, name, access_mode) VALUES ($1,$2,'Synthetic enrollment teacher','read_write')",
          [eligibleTeacher, teacherUser],
        )
        await pool.query(
          "INSERT INTO app_accounts (auth_user_id, role, teacher_id) VALUES ($1,'teacher',$2)",
          [teacherUser, eligibleTeacher],
        )
        const issueDesktop = async (scope: string) => {
          const verifier = randomBytes(32).toString('base64url')
          const resource = legacy.origin + '/api/auth/oauth2/userinfo'
          const redirect = 'http://127.0.0.1:39386/oauth/ashbal/callback'
          const authorize = new URL('/api/auth/oauth2/authorize', studentOrigin)
          authorize.search = new URLSearchParams({
            client_id: 'ashbal-attendance-app',
            response_type: 'code',
            redirect_uri: redirect,
            scope,
            resource,
            state: 'student-test',
            code_challenge_method: 'S256',
            code_challenge: createHash('sha256').update(verifier).digest('base64url'),
          }).toString()
          const prompt = await fetch(authorize, { headers: { accept: 'application/json', cookie } })
          const consent = new URL(redirectSchema.parse(await prompt.json()).url, studentOrigin)
          const approved = await json(
            studentOrigin,
            '/api/auth/oauth2/consent',
            { accept: true, oauth_query: consent.search.slice(1) },
            { origin: legacy.origin, cookie, 'x-user-id': user },
          )
          const code = new URL(redirectSchema.parse(await approved.json()).url).searchParams.get(
            'code',
          )
          if (!code) throw new Error('Missing desktop authorization code')
          const issued = await form(studentOrigin, 'token', {
            client_id: 'ashbal-attendance-app',
            grant_type: 'authorization_code',
            code,
            redirect_uri: redirect,
            resource,
            code_verifier: verifier,
          })
          expect(issued.status).toBe(200)
          const result = z
            .object({ access_token: z.string(), refresh_token: z.string().optional() })
            .parse(await issued.json())
          expect(result.refresh_token).toBeUndefined()
          return { authorization: `Bearer ${result.access_token}` }
        }
        const identityHeaders = await issueDesktop('identity')
        const studentHeaders = await issueDesktop('identity attendance:students')
        const search = (query: string, headers: Record<string, string>) =>
          fetch(
            studentOrigin +
              '/api/auth/oauth2/attendance-students/search?' +
              new URLSearchParams({ query }),
            { headers },
          )
        const rosterName = 'أَحْمَد طالِب اخْتِبار القائمة'
        const rosterQuery = ' احمد طالب اختبار القائمة '
        await pool.query(
          `INSERT INTO students (id, name, group_name, active, teacher_id, father_name)
           VALUES ($1,$4,'',true,NULL,'Fixture One'),
                  ($2,$4,'',true,$5,'Fixture Two'),
                  ($3,$4,'',false,NULL,'Fixture Archived')`,
          [...rosterIds.slice(0, 3), rosterName, teacher],
        )
        await pool.query(
          `INSERT INTO students (id, name, group_name, active)
           SELECT id, 'Bounded roster synthetic row ' || ordinal, '', true
           FROM unnest($1::uuid[]) WITH ORDINALITY AS fixture(id, ordinal)`,
          [rosterIds.slice(3)],
        )
        expect((await search(rosterQuery, {})).status).toBe(401)
        expect((await search(rosterQuery, identityHeaders)).status).toBe(403)
        for (const invalid of ['', ' x ', 'x'.repeat(121), '\u0651\u0651']) {
          expect((await search(invalid, studentHeaders)).status).toBe(400)
        }
        const found = await search(rosterQuery, studentHeaders)
        expect(found.status).toBe(200)
        expect(found.headers.get('cache-control')).toBe('no-store')
        const searchResult = z.object({
          students: z.array(
            z.strictObject({
              id: z.uuid(),
              name: z.string(),
              nameQualifier: z.string().optional(),
            }),
          ),
        })
        const { students } = searchResult.parse(await found.json())
        expect(students).toHaveLength(2)
        expect(students).toEqual(
          expect.arrayContaining([
            { id: rosterIds[0], name: rosterName, nameQualifier: 'Fixture One' },
            { id: rosterIds[1], name: rosterName, nameQualifier: 'Fixture Two' },
          ]),
        )
        const limited = await search('Bounded roster synthetic row', studentHeaders)
        expect(searchResult.parse(await limited.json()).students).toHaveLength(20)
        const create = (name: string, headers: Record<string, string>) =>
          json(
            studentOrigin,
            '/api/auth/oauth2/attendance-students',
            { studentId: createdStudent, name },
            headers,
          )
        expect((await create('Synthetic new student', identityHeaders)).status).toBe(403)
        const first = await create('Synthetic new student', studentHeaders)
        expect(first.status).toBe(200)
        expect(await first.json()).toEqual({
          studentId: createdStudent,
          name: 'Synthetic new student',
        })
        expect((await create('Synthetic new student', studentHeaders)).status).toBe(200)
        expect((await create('Different name', studentHeaders)).status).toBe(409)
        const teachers = (headers: Record<string, string>) =>
          fetch(studentOrigin + '/api/auth/oauth2/attendance-students', { headers })
        expect((await teachers(identityHeaders)).status).toBe(403)
        const list = await teachers(studentHeaders)
        expect(list.status).toBe(200)
        expect(list.headers.get('cache-control')).toBe('no-store')
        expect(await list.json()).toMatchObject({
          teachers: expect.arrayContaining([
            { id: eligibleTeacher, name: 'Synthetic enrollment teacher' },
          ]),
        })
        await pool.query('UPDATE teachers SET active=false WHERE id=$1', [eligibleTeacher])
        expect(await (await teachers(studentHeaders)).json()).toMatchObject({
          teachers: expect.not.arrayContaining([expect.objectContaining({ id: eligibleTeacher })]),
        })
        const profile = {
          studentId: newProfileId,
          firstName: 'Synthetic profile',
          lastName: 'Student',
          fatherName: 'Example parent',
          birthYear: 2011,
          whatsapp: '+999123456789',
          location: 'Example district',
          teacherId: eligibleTeacher,
          active: false,
        }
        const createProfile = (input: typeof profile) =>
          json(studentOrigin, '/api/auth/oauth2/attendance-students', input, studentHeaders)
        expect((await createProfile(profile)).status).toBe(400)
        await pool.query('UPDATE teachers SET active=true WHERE id=$1', [eligibleTeacher])
        const saved = await createProfile(profile)
        expect(saved.status).toBe(200)
        expect(await saved.json()).toEqual({
          studentId: newProfileId,
          name: 'Synthetic profile Student',
        })
        expect((await createProfile(profile)).status).toBe(200)
        expect((await createProfile({ ...profile, location: 'Different district' })).status).toBe(
          409,
        )
        const stored = await pool.query(
          'SELECT first_name, last_name, father_name, birth_year, whatsapp, location, teacher_id, active FROM students WHERE id=$1',
          [newProfileId],
        )
        expect(stored.rows).toEqual([
          {
            first_name: profile.firstName,
            last_name: profile.lastName,
            father_name: profile.fatherName,
            birth_year: profile.birthYear,
            whatsapp: profile.whatsapp,
            location: profile.location,
            teacher_id: eligibleTeacher,
            active: false,
          },
        ])

        await pool.query("UPDATE teachers SET access_mode='read_only' WHERE id=$1", [teacher])
        expect((await create('Synthetic new student', studentHeaders)).status).toBe(403)
        expect((await teachers(studentHeaders)).status).toBe(403)
        expect((await search(rosterQuery, studentHeaders)).status).toBe(403)
      } finally {
        await pool.query("UPDATE teachers SET access_mode='read_write' WHERE id=$1", [teacher])
        await pool.query(
          `WITH removed AS (
          DELETE FROM app_accounts WHERE roster_provisioned AND student_id = ANY($1::uuid[]) RETURNING auth_user_id
        ) DELETE FROM neon_auth."user" WHERE id::text IN (SELECT auth_user_id FROM removed)`,
          [[createdStudent, newProfileId]],
        )
        await pool.query('DELETE FROM students WHERE id = ANY($1::uuid[])', [
          [createdStudent, newProfileId, ...rosterIds],
        ])
        await pool.query('DELETE FROM app_accounts WHERE auth_user_id=$1', [teacherUser])
        await pool.query('DELETE FROM groups WHERE teacher_id=$1', [eligibleTeacher])
        await pool.query('DELETE FROM teachers WHERE id=$1', [eligibleTeacher])
        await pool.query('DELETE FROM neon_auth."user" WHERE id=$1', [teacherUser])
      }
      // A native desktop grant is restricted to open course names and rotates on refresh.
      const course = crypto.randomUUID()
      await pool.query(
        "INSERT INTO courses (id, name, open) VALUES ($1, 'Synthetic desktop course', true)",
        [course],
      )
      try {
        const verifier = randomBytes(32).toString('base64url')
        const resource = legacy.origin + '/api/auth/oauth2/userinfo'
        const redirect = 'http://127.0.0.1:39386/oauth/ashbal/callback'
        const authorize = new URL('/api/auth/oauth2/authorize', native.origin)
        authorize.search = new URLSearchParams({
          client_id: 'ashbal-attendance-app',
          response_type: 'code',
          redirect_uri: redirect,
          scope: 'identity attendance:courses attendance:fingerprints',
          resource,
          state: 'synthetic-state',
          code_challenge_method: 'S256',
          code_challenge: createHash('sha256').update(verifier).digest('base64url'),
        }).toString()
        const prompt = await fetch(authorize, { headers: { accept: 'application/json', cookie } })
        const consent = new URL(redirectSchema.parse(await prompt.json()).url, native.origin)
        const approved = await json(
          native.origin,
          '/api/auth/oauth2/consent',
          { accept: true, oauth_query: consent.search.slice(1) },
          { origin: legacy.origin, cookie, 'x-user-id': user },
        )
        const code = new URL(redirectSchema.parse(await approved.json()).url).searchParams.get(
          'code',
        )
        if (!code) throw new Error('Missing desktop authorization code')
        const issued = await form(native.origin, 'token', {
          client_id: 'ashbal-attendance-app',
          grant_type: 'authorization_code',
          code,
          redirect_uri: redirect,
          resource,
          code_verifier: verifier,
        })
        expect(issued.status).toBe(200)
        const grant = tokenSchema.parse(await issued.json())
        const headers = { authorization: `Bearer ${grant.access_token}` }
        const student = crypto.randomUUID()
        const otherTeacher = crypto.randomUUID()
        const sources = [crypto.randomUUID(), crypto.randomUUID()]
        await pool.query(
          "INSERT INTO teachers (id, auth_user_id, name, access_mode) VALUES ($1,$2,'Other synthetic teacher','read_write')",
          [otherTeacher, crypto.randomUUID()],
        )
        await pool.query(
          "INSERT INTO students (id, name, teacher_id, group_name, active) VALUES ($1,'Synthetic student',$2,'',false)",
          [student, teacher],
        )
        const template = Buffer.from('synthetic fingerprint').toString('base64')
        const payload = { sourceId: sources[0], studentId: student, template }
        const nativeOrigin = native.origin
        const upload = (data: unknown, auth: Record<string, string> = headers) =>
          json(nativeOrigin, '/api/desktop/fingerprints', data, auth)
        try {
          expect(
            (await fetch(native.origin + '/api/desktop/fingerprints', { headers })).status,
          ).toBe(405)
          expect((await upload(payload, {})).status).toBe(401)
          expect(await (await upload({ ...payload, dryRun: true })).json()).toEqual({
            status: 'missing',
          })
          const simultaneous = await Promise.all([upload(payload), upload(payload)])
          expect(simultaneous.map((response) => response.status)).toEqual([200, 200])
          expect((await upload(payload)).status).toBe(200)
          expect((await upload({ ...payload, sourceId: sources[1] })).status).toBe(200)
          expect(await (await upload({ ...payload, dryRun: true })).json()).toEqual({
            status: 'matched',
          })
          expect(
            (await upload({ ...payload, template: Buffer.from('different').toString('base64') }))
              .status,
          ).toBe(409)
          const stored = await pool.query<{ ciphertext: Buffer }>(
            'SELECT ciphertext FROM fingerprint_templates WHERE source_id=$1',
            [sources[0]],
          )
          expect(stored.rows[0]?.ciphertext.includes(Buffer.from('synthetic fingerprint'))).toBe(
            false,
          )
          const saved = stored.rows[0]?.ciphertext
          if (!saved) throw new Error('Missing encrypted synthetic template')
          const tampered = Buffer.from(saved)
          tampered[0] ^= 1
          await pool.query('UPDATE fingerprint_templates SET ciphertext=$2 WHERE source_id=$1', [
            sources[0],
            tampered,
          ])
          expect((await upload(payload)).status).toBe(500)
          await pool.query('UPDATE fingerprint_templates SET ciphertext=$2 WHERE source_id=$1', [
            sources[0],
            saved,
          ])
          await pool.query("UPDATE app_accounts SET role='teacher' WHERE auth_user_id=$1", [user])
          expect((await upload(payload)).status).toBe(403)
          await pool.query('UPDATE students SET active=true WHERE id=$1', [student])
          expect((await upload(payload)).status).toBe(200)
          await pool.query('UPDATE students SET teacher_id=$2 WHERE id=$1', [student, otherTeacher])
          expect((await upload(payload)).status).toBe(403)
          await pool.query('UPDATE students SET teacher_id=$2 WHERE id=$1', [student, teacher])
          await pool.query("UPDATE teachers SET access_mode='read_only' WHERE id=$1", [teacher])
          expect((await upload(payload)).status).toBe(403)
          expect(
            (
              await form(nativeOrigin, 'token', {
                client_id: 'ashbal-attendance-app',
                grant_type: 'refresh_token',
                refresh_token: grant.refresh_token,
                resource,
              })
            ).status,
          ).toBe(400)
          await pool.query("UPDATE teachers SET access_mode='read_write' WHERE id=$1", [teacher])
          await pool.query(
            "UPDATE app_accounts SET role='administrator', active=false WHERE auth_user_id=$1",
            [user],
          )
          expect((await upload(payload)).status).toBe(403)
        } finally {
          await pool.query(
            "UPDATE app_accounts SET role='administrator', active=true WHERE auth_user_id=$1",
            [user],
          )
          await pool.query("UPDATE teachers SET access_mode='read_write' WHERE id=$1", [teacher])
          await pool.query('DELETE FROM fingerprint_templates WHERE source_id = ANY($1::text[])', [
            sources,
          ])
          await pool.query('DELETE FROM students WHERE id=$1', [student])
          await pool.query('DELETE FROM groups WHERE teacher_id=$1', [otherTeacher])
          await pool.query('DELETE FROM teachers WHERE id=$1', [otherTeacher])
        }
        const socket = io(native.origin, {
          auth: { token: grant.access_token },
          extraHeaders: { authorization: `Bearer ${grant.access_token}` },
          transports: ['websocket'],
          reconnection: false,
        })
        try {
          await new Promise<void>((resolve, reject) => {
            socket.once('connect', () => resolve())
            socket.once('connect_error', reject)
          })
          expect(socket.connected).toBe(true)
        } finally {
          socket.disconnect()
        }
        const invalidSocket = io(native.origin, {
          auth: { token: 'invalid' },
          extraHeaders: { authorization: 'Bearer invalid' },
          transports: ['websocket'],
          reconnection: false,
        })
        try {
          await new Promise<void>((resolve, reject) => {
            invalidSocket.once('connect', () =>
              reject(new Error('Invalid desktop token connected')),
            )
            invalidSocket.once('connect_error', () => resolve())
          })
        } finally {
          invalidSocket.disconnect()
        }
        const identity = await fetch(native.origin + '/api/auth/oauth2/userinfo', { headers })
        expect(await identity.json()).toMatchObject({
          sub: user,
          courses: expect.arrayContaining([{ id: course, name: 'Synthetic desktop course' }]),
        })
        const courses = await fetch(native.origin + '/api/auth/oauth2/attendance-courses', {
          headers,
        })
        expect(await courses.json()).toMatchObject({
          courses: expect.arrayContaining([{ id: course, name: 'Synthetic desktop course' }]),
        })
        await pool.query('UPDATE courses SET open=false WHERE id=$1', [course])
        const closed = await fetch(native.origin + '/api/auth/oauth2/attendance-courses', {
          headers,
        })
        expect((await closed.json()).courses).not.toContainEqual({
          id: course,
          name: 'Synthetic desktop course',
        })
        const refreshFields = {
          client_id: 'ashbal-attendance-app',
          grant_type: 'refresh_token',
          refresh_token: grant.refresh_token,
          resource,
        }
        const renewed = await form(native.origin, 'token', refreshFields)
        expect(renewed.status).toBe(200)
        const rotated = tokenSchema.parse(await renewed.json())
        expect(rotated.refresh_token).not.toBe(grant.refresh_token)
        await pool.query('UPDATE app_accounts SET active=false WHERE auth_user_id=$1', [user])
        expect(
          (
            await form(native.origin, 'token', {
              ...refreshFields,
              refresh_token: rotated.refresh_token,
            })
          ).status,
        ).toBe(400)
        expect(
          (await fetch(native.origin + '/api/auth/oauth2/attendance-courses', { headers })).status,
        ).toBe(401)
      } finally {
        await pool.query('UPDATE app_accounts SET active=true WHERE auth_user_id=$1', [user])
        await pool.query('DELETE FROM courses WHERE id=$1', [course])
      }
      for (const [issuerOrigin, redeemOrigin] of [
        [legacy.origin, native.origin],
        [native.origin, legacy.origin],
      ]) {
        const registered = await json(issuerOrigin, '/api/auth/oauth2/register', {
          redirect_uris: [redirect],
          token_endpoint_auth_method: 'client_secret_post',
          grant_types: ['authorization_code', 'refresh_token'],
        })
        expect(registered.status).toBe(201)
        const credentials = clientSchema.parse(await registered.json())
        clients.push(credentials.client_id)
        const verifier = randomBytes(32).toString('base64url')
        const authorize = new URL('/api/auth/oauth2/authorize', issuerOrigin)
        authorize.search = new URLSearchParams({
          client_id: credentials.client_id,
          response_type: 'code',
          redirect_uri: redirect,
          scope: 'mcp:read offline_access',
          resource,
          code_challenge_method: 'S256',
          code_challenge: createHash('sha256').update(verifier).digest('base64url'),
        }).toString()
        const prompt = await fetch(authorize, { headers: { accept: 'application/json', cookie } })
        expect(prompt.status).toBe(200)
        const consent = new URL(redirectSchema.parse(await prompt.json()).url, legacy.origin)
        expect(consent.pathname).toBe('/mcp/consent')
        const approved = await json(
          issuerOrigin,
          '/api/auth/oauth2/consent',
          {
            accept: true,
            oauth_query: consent.search.slice(1),
          },
          { origin: legacy.origin, cookie, 'x-user-id': user },
        )
        expect(approved.status).toBe(200)
        const code = new URL(redirectSchema.parse(await approved.json()).url).searchParams.get(
          'code',
        )
        if (!code) throw new Error('The callback did not include an authorization code')
        const exchange = {
          ...credentials,
          grant_type: 'authorization_code',
          code,
          redirect_uri: redirect,
          resource,
          code_verifier: verifier,
        }
        const wrongVerifier = 'A'.repeat(43)
        expect(
          (await form(redeemOrigin, 'token', { ...exchange, code_verifier: wrongVerifier })).status,
        ).toBe(400)
        const issued = await form(redeemOrigin, 'token', exchange)
        expect(issued.status).toBe(200)
        const grant = tokenSchema.parse(await issued.json())
        const inspect = await form(issuerOrigin, 'introspect', {
          ...credentials,
          token: grant.access_token,
        })
        expect(await inspect.json()).toMatchObject({ active: true, sub: user, aud: resource })
        const renewed = await form(issuerOrigin, 'token', {
          ...credentials,
          grant_type: 'refresh_token',
          refresh_token: grant.refresh_token,
          resource,
        })
        expect(renewed.status).toBe(200)
        const rotated = tokenSchema.parse(await renewed.json())
        expect(rotated.refresh_token).not.toBe(grant.refresh_token)
        expect(
          (await form(redeemOrigin, 'revoke', { ...credentials, token: rotated.access_token }))
            .status,
        ).toBe(200)
        const revoked = await form(issuerOrigin, 'introspect', {
          ...credentials,
          token: rotated.access_token,
        })
        expect(await revoked.json()).toEqual({ active: false })
        if (issuerOrigin === native.origin) {
          await verifyRefreshDuringSessionDeletion(pool, user, () =>
            form(issuerOrigin, 'token', {
              ...credentials,
              grant_type: 'refresh_token',
              refresh_token: rotated.refresh_token,
              resource,
            }),
          )
        }
      }

      const { privateKey, publicKey } = await generateKeyPair('ES512')
      const registration = await json(native.origin, '/api/auth/oauth2/register', {
        redirect_uris: [redirect],
        token_endpoint_auth_method: 'private_key_jwt',
        jwks: { keys: [await exportJWK(publicKey)] },
      })
      expect(registration.status).toBe(201)
      const { client_id: client } = clientSchema
        .pick({ client_id: true })
        .parse(await registration.json())
      clients.push(client)
      const assertion = await new SignJWT({})
        .setProtectedHeader({ alg: 'ES512' })
        .setIssuedAt()
        .setExpirationTime('1m')
        .setIssuer(client)
        .setSubject(client)
        .setAudience(issuer)
        .setJti(crypto.randomUUID())
        .sign(privateKey)
      const fields = {
        client_assertion_type: 'urn:ietf:params:oauth:client-assertion-type:jwt-bearer',
        client_assertion: assertion,
        token: 'unknown',
      }
      const allowed = await form(native.origin, 'introspect', fields)
      expect(allowed.status).toBe(200)
      expect(await allowed.json()).toEqual({ active: false })
      expect((await form(native.origin, 'introspect', fields)).status).toBe(401)
    } finally {
      await Promise.all([native?.close(), legacy.close()])
      try {
        for (const table of [
          'oauthAccessToken',
          'oauthRefreshToken',
          'oauthConsent',
          'oauthClientResource',
          'oauthClient',
        ]) {
          await pool.query(`DELETE FROM neon_auth."${table}" WHERE "clientId" = ANY($1)`, [clients])
        }
        if (user) {
          for (const table of ['oauthAccessToken', 'oauthRefreshToken', 'oauthConsent']) {
            await pool.query(
              `DELETE FROM neon_auth."${table}" WHERE "userId"=$1 AND "clientId"=$2`,
              [user, 'ashbal-attendance-app'],
            )
          }
          await pool.query('DELETE FROM app_accounts WHERE auth_user_id=$1', [user])
          await pool.query('DELETE FROM groups WHERE teacher_id=$1', [teacher])
          await pool.query('DELETE FROM teachers WHERE id=$1', [teacher])
          await pool.query('DELETE FROM neon_auth."user" WHERE id=$1', [user])
        }
      } finally {
        await pool.end()
      }
    }
  },
  30_000,
)
