import { randomBytes, randomInt } from 'node:crypto'
import { test, expect, type Browser } from '@playwright/test'
import { Pool } from 'pg'
import { createIdentity } from '../tests/integration-identity'
import { startIntegrationServer } from '../tests/integration-server'
import { startRustBrowserProxy } from '../tests/rust-browser-proxy'

// Requires a migrated disposable database, a production build and Playwright Chromium.
const databaseUrl = process.env.TEST_RAILWAY_DATABASE_URL
const rustBinary = process.env.TEST_RUST_BROWSER_BINARY

test.use({ trace: 'off' })
test(
  'offline teacher edits reach a second signed-in student over live sync',
  { tag: '@offline' },
  async ({ browser }, testInfo) => {
    test.skip(
      !databaseUrl || testInfo.project.name !== 'chromium',
      'Runs once against a disposable migrated database',
    )
    test.setTimeout(rustBinary ? 90_000 : 45_000)
    if (!databaseUrl) throw new Error('Set TEST_RAILWAY_DATABASE_URL to a disposable database')
    const db = new Pool({ connectionString: databaseUrl })
    const teacherId = crypto.randomUUID()
    const studentId = crypto.randomUUID()
    const courseId = crypto.randomUUID()
    const enrollmentId = crypto.randomUUID()
    const closedCourseId = crypto.randomUUID()
    const closedEnrollmentId = crypto.randomUUID()
    const password = randomBytes(24).toString('hex')
    const phonePrefix = '+1202' + randomInt(100000, 999999)
    const teacherPhone = phonePrefix + '1'
    const studentPhone = phonePrefix + '2'
    const identities: string[] = []
    const authSecret = randomBytes(32).toString('hex')
    const server = rustBinary
      ? await startRustBrowserProxy(rustBinary, databaseUrl, authSecret)
      : await startIntegrationServer(databaseUrl, authSecret)
    try {
      const { origin } = server
      identities.push(await createIdentity(db, 'Sync Teacher', password))
      identities.push(await createIdentity(db, 'Sync Student', password))
      await db.query(
        "INSERT INTO teachers (id, auth_user_id, name, access_mode) VALUES ($1,$2,$3,'read_write')",
        [teacherId, identities[0], 'Sync Teacher'],
      )
      await db.query('INSERT INTO students (id, teacher_id, name) VALUES ($1,$2,$3)', [
        studentId,
        teacherId,
        'Sync Student',
      ])
      await db.query('INSERT INTO courses (id, name) VALUES ($1,$2)', [courseId, 'Sync Course'])
      await db.query(
        'INSERT INTO course_enrollments (id, student_id, course_id) VALUES ($1,$2,$3)',
        [enrollmentId, studentId, courseId],
      )
      await db.query(
        `INSERT INTO app_accounts (auth_user_id, role, teacher_id, student_id, verified_phone)
    VALUES ($1,'teacher',$2,NULL,$3), ($4,'student',NULL,$5,$6)`,
        [identities[0], teacherId, teacherPhone, identities[1], studentId, studentPhone],
      )

      async function device(chromiumBrowser: Browser, phone: string) {
        const context = await chromiumBrowser.newContext({ baseURL: origin })
        context.setDefaultTimeout(10000)
        const login = await context.request.post('/api/auth/sign-in/phone', {
          headers: { origin },
          data: { phone, password },
        })
        if (!login.ok()) throw new Error(`Fixture sign-in failed with ${login.status()}`)
        await context.addInitScript(() => localStorage.setItem('halaqa-language-preference', 'en'))
        return context
      }
      const [staff, learner] = await Promise.all([
        device(browser, teacherPhone),
        device(browser, studentPhone),
      ])
      const teacher = await staff.newPage()
      const student = await learner.newPage()
      const telemetryRequests: string[] = []
      for (const context of [staff, learner]) {
        context.on('request', (request) => {
          const path = new URL(request.url()).pathname
          if (path === '/api/diagnostics' || path === '/api/diagnostics/replay')
            telemetryRequests.push(path)
        })
      }
      const attendanceUrl = '/?page=app&tab=attendance&course=' + courseId + '&date=2026-11-18'
      await Promise.all([teacher.goto(attendanceUrl), student.goto('/?page=app')])
      await expect(student.getByRole('heading', { name: 'My attendance' })).toBeVisible()
      const mark = teacher
        .getByLabel('Attendance for Sync Student')
        .getByRole('button', { name: 'present', exact: true })
      await expect(mark).toBeEnabled()
      await expect
        .poll(() =>
          teacher.evaluate(
            async () => (await navigator.serviceWorker.getRegistration())?.active?.state,
          ),
        )
        .toBe('activated')
      await expect
        .poll(() => teacher.evaluate(() => Boolean(localStorage.getItem('halaqa-offline-access'))))
        .toBe(true)
      // A freshly installed worker controls the next navigation.
      await teacher.reload()
      await expect
        .poll(() => teacher.evaluate(() => !!navigator.serviceWorker.controller))
        .toBe(true)
      await staff.setOffline(true)
      await teacher.reload()
      await mark.click()
      await teacher.getByRole('button', { name: 'Record for this date', exact: true }).click()
      await expect(teacher.getByText('Offline · 1 pending changes', { exact: true })).toBeVisible()
      await teacher.reload()
      await expect(mark).toHaveAttribute('aria-pressed', 'true')
      await staff.setOffline(false)
      const day = student
        .locator('.student-calendar-grid')
        .getByRole('cell')
        .filter({ has: student.locator('time[datetime="2026-11-18"]') })
      const present = day.locator('[data-status="present"]')
      await expect(present).toBeVisible({
        timeout: 12000,
      })
      const result = await db.query(
        "SELECT count(*)::int AS n FROM events WHERE student_id=$1 AND payload->>'kind'='attendance'",
        [studentId],
      )
      expect(result.rows[0].n).toBe(1)
      // Hold a revalidation request across a navigation. Cached student data must paint first.
      const held = Promise.withResolvers<void>()
      await student.route('**/api/student/attendance', async (route) => {
        await held.promise
        await route.continue().catch(() => {})
      })
      try {
        await student.reload()
        await expect(present).toBeVisible()
      } finally {
        held.resolve()
      }
      await student.unroute('**/api/student/attendance')
      await staff.setOffline(true)
      await teacher.reload()
      await expect(mark).toHaveAttribute('aria-pressed', 'true')
      await mark.click()
      await teacher.getByRole('button', { name: 'Record for this date', exact: true }).click()
      await expect(teacher.getByText('Offline · 1 pending changes', { exact: true })).toBeVisible()
      await teacher.reload()
      await expect(mark).toHaveAttribute('aria-pressed', 'false')
      await staff.setOffline(false)
      await expect(present).toHaveCount(0, {
        timeout: 12000,
      })
      const cleared = await db.query(
        "SELECT payload->'status' AS status FROM events WHERE student_id=$1 AND payload->>'kind'='attendance'",
        [studentId],
      )
      expect(cleared.rows).toEqual(
        expect.arrayContaining([{ status: 'present' }, { status: null }]),
      )
      expect(cleared.rowCount).toBe(2)
      await teacher.reload()
      await expect(mark).toHaveAttribute('aria-pressed', 'false')
      await mark.click()
      await teacher.getByRole('button', { name: 'Record for this date', exact: true }).click()
      await expect(present).toBeVisible({
        timeout: 12000,
      })
      if (rustBinary) {
        await expect(
          teacher.getByRole('button', { name: 'Site assistant', exact: true }),
        ).toHaveCount(0)
        await teacher.getByRole('link', { name: 'Messages', exact: true }).click()
        const resume = teacher.getByRole('button', { name: 'Open site assistant', exact: true })
        await resume.click()
        const assistant = teacher.getByRole('dialog', { name: 'Site assistant' })
        const log = assistant.getByRole('log')
        const ask = async (question: string) => {
          await assistant.getByRole('textbox', { name: 'Your question' }).fill(question)
          await assistant.getByRole('button', { name: 'Send question' }).click()
        }
        const eventCount = async () =>
          (await db.query('SELECT id FROM events WHERE student_id=$1', [studentId])).rowCount
        const beforeProposal = await eventCount()
        await ask('Mark Sync Student excused in Sync Course on 2026-11-18')
        const confirm = assistant.getByRole('button', { name: 'Confirm change' })
        await expect(confirm).toBeVisible()
        expect(await eventCount()).toBe(beforeProposal)
        const submitted = teacher.waitForResponse(
          (response) => new URL(response.url()).pathname === '/api/assistant',
        )
        await confirm.click()
        const confirmation = await submitted
        expect(confirmation.ok()).toBe(true)
        await expect(day.locator('[data-status="excused"]')).toBeVisible({
          timeout: 12000,
        })
        const replay = await staff.request.post('/api/assistant', {
          headers: { origin, 'x-user-id': identities[0], 'content-type': 'application/json' },
          data: confirmation.request().postDataBuffer()!,
        })
        expect(replay.status()).toBe(409)
        expect(await eventCount()).toBe((beforeProposal ?? 0) + 1)

        await ask('Attendance for Sync Course on 2026-11-18')
        const session = log.getByRole('table', { name: 'Session attendance' })
        await expect(session.getByRole('row', { name: /Sync Student/u })).toContainText('Excused')
        await expect(log.locator('time[datetime="2026-11-18"]')).toHaveText('2026-11-18')
        const messages = log.locator('.site-assistant-message')
        const unhelpful = messages
          .filter({ hasText: 'Request submitted.' })
          .getByRole('button', { name: 'Unhelpful answer', exact: true })
        const helpful = messages
          .filter({ has: teacher.getByRole('table', { name: 'Session attendance' }) })
          .getByRole('button', { name: 'Helpful answer', exact: true })
        for (const thumb of [unhelpful, helpful]) {
          const rating = teacher.waitForResponse(
            (response) => new URL(response.url()).pathname === '/api/assistant/quality',
          )
          await thumb.click()
          expect((await rating).ok()).toBe(true)
        }

        await teacher.reload()
        await resume.click()
        await expect(unhelpful).toHaveAttribute('aria-pressed', 'true')
        await expect(helpful).toHaveAttribute('aria-pressed', 'true')
        await expect(confirm).toHaveCount(0)
        const list = await staff.request.post('/api/assistant/chats', {
          headers: { origin, 'x-user-id': identities[0] },
          data: { action: 'list' },
        })
        expect(list.ok()).toBe(true)
        expect(list.headers()['cache-control']).toContain('no-store')
        const { chats } = await list.json()
        expect(chats).toHaveLength(1)
        // Student sessions are rejected before the assistant looks up a conversation.
        for (const data of [{ action: 'list' }, { action: 'open', conversationId: chats[0].id }]) {
          const denied = await learner.request.post('/api/assistant/chats', {
            headers: { origin, 'x-user-id': identities[1] },
            data,
          })
          expect(denied.status()).toBe(401)
          expect(denied.headers()['cache-control']).toContain('no-store')
        }
        await ask('What about 2026-11-19?')
        await expect(log.locator('time[datetime="2026-11-19"]')).toBeVisible()
        await expect(session.last().getByRole('row', { name: /Sync Student/u })).toContainText(
          'Unmarked',
        )

        const newChat = assistant.getByRole('button', { name: 'New chat', exact: true })
        await newChat.click()
        await ask('give me small html report of yesterday attendance')
        await expect(session.getByRole('row', { name: /Sync Student/u })).toBeVisible()
        const yesterday = await log.locator('time[datetime][dir="ltr"]').innerText()
        expect(yesterday).toMatch(/^\d{4}-\d{2}-\d{2}$/u)
        await db.query('INSERT INTO courses (id, name, open) VALUES ($1,$2,false)', [
          closedCourseId,
          'تجريبي 6',
        ])
        await db.query(
          'INSERT INTO course_enrollments (id, student_id, course_id) VALUES ($1,$2,$3)',
          [closedEnrollmentId, studentId, closedCourseId],
        )
        await newChat.click()
        await ask('do you have access to inline html tool?')
        await expect(log).toContainText('inline table')
        await ask('Who was excused on 2026-11-18?')
        await expect(session.getByRole('row', { name: /Sync Student/u })).toContainText('Excused')
        await expect(log).toContainText('Sync Course')
        await expect(log).not.toContainText('Which course')

        await db.query(
          `INSERT INTO events (id, teacher_id, student_id, enrollment_id, actor, client_time, payload)
           VALUES (gen_random_uuid(), $1, $2, $3, 'Synthetic teacher', now(), $4)`,
          [
            teacherId,
            studentId,
            closedEnrollmentId,
            {
              kind: 'attendance',
              studentId,
              enrollmentId: closedEnrollmentId,
              date: '2026-11-18',
              status: 'absent',
            },
          ],
        )
        await ask('Which students attended on 2026-11-18?')
        await expect(log).toContainText('Which course should I check for 2026-11-18?')
        await expect(log).toContainText('تجريبي 6')
        await teacher.reload()
        await resume.click()
        await expect(log).toContainText('Which course')
        await ask('in course 6')
        await expect(log).toContainText('تجريبي 6 — 2026-11-18')
        await expect(log).toContainText('Present: 0')
        const actions = assistant.getByRole('button', {
          name: 'Chat actions: do you have access to inline html tool?',
        })
        await actions.click()
        await assistant.getByText('Delete chat', { exact: true }).click()
        await assistant.getByRole('button', { name: 'Delete permanently' }).click()
        await expect(actions).toHaveCount(0)
        await teacher.keyboard.press('Escape')
        await expect(resume).toContainText('give me small html report of yesterday attendance')
        await teacher.reload()
        await resume.click()
        await expect(session.getByRole('row', { name: /Sync Student/u })).toBeVisible()
        await expect(actions).toHaveCount(0)

        await newChat.click()
        await ask('مين غاب مبارح؟')
        await expect(log).toContainText(`ما تسجّل حضور بتاريخ ${yesterday}`)
        await ask('دورة ٦')
        await expect(log).toContainText(`تجريبي 6 — ${yesterday}`)
        await teacher.reload()
        await resume.click()
        const before = new Date(`${yesterday}T00:00:00Z`)
        before.setUTCDate(before.getUTCDate() - 1)
        await ask('عفوا، قصدي قبل مبارح')
        await expect(log).toContainText(`تجريبي 6 — ${before.toISOString().slice(0, 10)}`)
        await expect(log.getByText('غائب: 0', { exact: false })).toHaveCount(2)

        await newChat.click()
        await ask('عطيني حضور ليوم Nov 18 2026')
        await expect(log).toContainText('2026-11-18')
        await ask('6')
        await expect(log.locator('time[datetime="2026-11-18"]')).toBeVisible()
        await ask('Nov 19 2026')
        await expect(log.locator('time[datetime="2026-11-19"]')).toBeVisible()
        await expect(session.last()).toContainText('Sync Student')
        expect(await eventCount()).toBe((beforeProposal ?? 0) + 2)
      }
      expect(telemetryRequests).toEqual([])
      await Promise.all([staff.close(), learner.close()])
    } finally {
      await server.close()
      await db.query('DELETE FROM events WHERE student_id=$1', [studentId])
      await db.query('DELETE FROM app_accounts WHERE auth_user_id=ANY($1::text[])', [identities])
      await db.query('DELETE FROM course_enrollments WHERE id=ANY($1::uuid[])', [
        [enrollmentId, closedEnrollmentId],
      ])
      await db.query('DELETE FROM courses WHERE id=ANY($1::uuid[])', [[courseId, closedCourseId]])
      await db.query('DELETE FROM students WHERE id=$1', [studentId])
      await db.query('DELETE FROM groups WHERE teacher_id=$1', [teacherId])
      await db.query('DELETE FROM teachers WHERE id=$1', [teacherId])
      await db.query('DELETE FROM neon_auth."user" WHERE id=ANY($1::uuid[])', [identities])
      await db.end()
    }
  },
)
