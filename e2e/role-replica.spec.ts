import { expect, test, type Page } from '@playwright/test'
import { makeEvent } from '../shared/ledger'
import { disconnect, expectQueued, pendingAttendance, reconnect } from './offlineCheckpoint'
import { courseId, createSyntheticNotebook, mockSyntheticNotebook } from './syntheticNotebook'

const userId = 'synthetic-cached-student'
const studentId = '439a3c8c-50d4-48cf-9b47-9ecd2b6189aa'
const otherStudentId = 'c68e0569-dd55-4071-b12f-ed6cb566fae4'
const date = '2026-11-18'

async function previousTab(page: Page, language: 'en' | 'ar') {
  const { teacher, students, enrollments, events } = await mockSyntheticNotebook(page, {
    names: ['First student', 'Pending student'],
  })
  const event = makeEvent(teacher.name, {
    kind: 'attendance',
    studentId: students[1].studentId,
    enrollmentId: enrollments[1].id,
    date,
    status: 'present',
  })
  const old = await page.context().newPage()
  await old.goto('/sw.js')
  await old.evaluate(
    ({ language, teacher, event }) => {
      localStorage.setItem('halaqa-language-preference', language)
      localStorage.setItem(
        'ashbal-local-grant',
        JSON.stringify({
          userId: teacher.id,
          account: teacher,
          generation: crypto.randomUUID(),
        }),
      )
      return new Promise<void>((resolve, reject) => {
        const open = indexedDB.open('halaqa-offline-attendance', 2)
        open.onerror = () => reject(open.error)
        open.onupgradeneeded = () => {
          for (const name of ['pending', 'studentPending', 'rosters', 'snapshots'])
            open.result.createObjectStore(name)
        }
        open.onsuccess = () => {
          const db = open.result
          // Hold the old connection until the user actually closes this tab.
          window.addEventListener('pagehide', () => db.close())
          const tx = db.transaction('pending', 'readwrite')
          tx.objectStore('pending').put(
            [{ event, expectedEventId: null, outcome: null }],
            teacher.id,
          )
          tx.onabort = () => reject(tx.error)
          tx.oncomplete = () => resolve()
        }
      })
    },
    { language, teacher, event },
  )

  const writes: unknown[] = []
  await page.route('**/api/attendance/sync', (route) => {
    writes.push(route.request().postDataJSON())
    return route.fallback()
  })

  return { old, teacher, writes, event, events }
}

for (const language of ['en', 'ar'] as const) {
  test(
    `an open version 2 tab offers a safe queue upgrade in ${language}`,
    { tag: ['@offline', '@landscape'] },
    async ({ page }) => {
      const { old, teacher, writes, event, events } = await previousTab(page, language)
      await page.goto('/?page=app&tab=attendance&course=' + courseId)
      await expect(page.getByRole('alert')).toContainText(
        language === 'ar' ? 'أغلق علامات التبويب' : 'Close other tabs',
      )
      const reload = page.getByRole('button', {
        name: language === 'ar' ? 'إعادة تحميل الصفحة' : 'Reload',
        exact: true,
      })
      await expect(reload).toBeVisible()
      await expect(reload).toBeInViewport()
      expect(writes).toEqual([])
      await old.close()
      // The old grant has no profile name. Force its metadata refresh to
      // finish while the same teacher's first notebook response is in flight.
      const started = Promise.withResolvers<void>()
      const release = Promise.withResolvers<void>()
      await page.route('**/api/me', async (route) => {
        await started.promise
        return route.fallback()
      })
      await page.route('**/api/notebook*', async (route) => {
        started.resolve()
        await release.promise
        return route.fallback()
      })
      try {
        await Promise.all([page.waitForEvent('load'), reload.click()])
        await expect
          .poll(() =>
            page.evaluate(
              () => JSON.parse(localStorage.getItem('ashbal-local-grant') ?? 'null')?.profileName,
            ),
          )
          .toBe(teacher.name)
      } finally {
        release.resolve()
        started.resolve()
      }
      await expect(page.getByRole('button', { name: 'Pending student', exact: true })).toBeVisible()
      await expect.poll(() => pendingAttendance(page, teacher.id)).toEqual([])
      expect(writes).toHaveLength(1)
      expect(events.filter((row) => row.id === event.id)).toEqual([event])
      expect(
        await page.evaluate(
          () =>
            new Promise<string>((resolve) => {
              const open = indexedDB.open('halaqa-offline-attendance', 2)
              open.onerror = () => resolve(open.error?.name ?? '')
              open.onsuccess = () => {
                open.result.close()
                resolve('opened')
              }
            }),
        ),
      ).toBe('VersionError')
    },
  )
}

for (const blocked of [false, true]) {
  test(
    `a student can sign in with a ${blocked ? 'blocked' : 'ready'} version 2 staff queue without taking ownership`,
    { tag: '@offline' },
    async ({ page }) => {
      const { old, teacher, writes, event, events } = await previousTab(page, 'en')
      if (!blocked) await old.close()
      const student = {
        role: 'student',
        id: studentId,
        name: 'Student',
        canRead: true,
        canWrite: false,
        expiresAt: null,
      }
      const replacement = createSyntheticNotebook({
        userId: crypto.randomUUID(),
        names: ['Replacement student'],
      })
      let viewer: 'student' | 'replacement' | 'original' = 'student'
      await page.route('**/api/me', (route) =>
        route.fulfill({
          json: {
            account:
              viewer === 'student'
                ? student
                : viewer === 'replacement'
                  ? replacement.teacher
                  : teacher,
          },
        }),
      )
      await page.route('**/api/notebook*', (route) =>
        viewer === 'replacement' ? route.fulfill({ json: replacement.snapshot }) : route.fallback(),
      )
      await page.route('**/api/student/attendance', (route) =>
        route.fulfill({
          json: {
            student: { studentId, name: student.name, group: '' },
            courses: [{ id: courseId, name: 'Synthetic course', open: true }],
            attendance: [{ date, status: 'present', courseId }],
          },
        }),
      )
      await page.goto('/?page=app')
      await expect(page.locator(`.student-calendar-grid time[datetime="${date}"]`)).toBeVisible()
      const persistent = await page.evaluate(() =>
        JSON.parse(localStorage.getItem('ashbal-local-grant') ?? 'null'),
      )
      if (blocked) {
        expect(persistent).toBeNull()
        expect(
          await page.evaluate(() => JSON.stringify(Object.values(localStorage))),
        ).not.toContain(teacher.id)
        await old.close()
      } else {
        expect(persistent?.account.role).toBe('student')
        expect(
          await page.evaluate(
            async () =>
              (await indexedDB.databases()).find((db) => db.name === 'halaqa-offline-attendance')
                ?.version,
          ),
        ).toBe(3)
      }
      viewer = 'replacement'
      await page.goto('/?page=app&tab=attendance&course=' + courseId)
      await expect(page.getByLabel('Attendance for Replacement student')).toBeVisible()
      expect(writes).toEqual([])
      expect(await pendingAttendance(page, teacher.id, teacher)).toMatchObject([
        { event: { id: event.id } },
      ])
      viewer = 'original'
      await page.reload()
      await expect(page.getByLabel('Attendance for Pending student')).toBeVisible()
      await expect.poll(() => pendingAttendance(page, teacher.id)).toEqual([])
      expect(writes).toHaveLength(1)
      expect(events.filter((row) => row.id === event.id)).toEqual([event])
    },
  )
}

for (const unavailable of ['missing', 'denied'] as const) {
  test(
    `a replacement grant issued with ${unavailable} IndexedDB cannot claim a version 2 queue on reload`,
    { tag: '@offline' },
    async ({ page }) => {
      const { old, teacher, writes, event } = await previousTab(page, 'en')
      await old.close()
      const replacement = createSyntheticNotebook({
        userId: crypto.randomUUID(),
        names: ['Replacement student'],
      })
      await page.route('**/api/me', (route) =>
        route.fulfill({ json: { account: replacement.teacher } }),
      )
      await page.route('**/api/notebook*', (route) => route.fulfill({ json: replacement.snapshot }))
      await page.addInitScript((mode) => {
        if (sessionStorage.getItem('allow-storage')) return
        if (mode === 'missing') Object.defineProperty(window, 'indexedDB', { value: undefined })
        else
          IDBFactory.prototype.open = () => {
            throw new DOMException('Storage denied', 'SecurityError')
          }
      }, unavailable)
      const path = '/?page=app&tab=attendance&course=' + courseId
      await page.goto(path)
      const visible = page.getByLabel('Attendance for Replacement student')
      await expect(visible).toBeVisible()
      expect(
        await page.evaluate(() => JSON.parse(localStorage.getItem('ashbal-local-grant') ?? 'null')),
      ).toMatchObject({
        userId: teacher.id,
        account: { id: replacement.teacher.id },
        queuesUnverified: true,
      })
      await page.evaluate(() => sessionStorage.setItem('allow-storage', '1'))
      await page.reload()
      await expect(visible).toBeVisible()
      const retained = await page.evaluate(
        (userId) =>
          new Promise<unknown>((resolve, reject) => {
            const open = indexedDB.open('halaqa-offline-attendance')
            open.onerror = () => reject(open.error)
            open.onsuccess = () => {
              const db = open.result
              const tx = db.transaction('pending')
              const pending = tx.objectStore('pending')
              const raw = pending.get(userId)
              const unassigned = pending.get(['unassigned', userId])
              tx.oncomplete = () => {
                db.close()
                resolve([db.version, raw.result, unassigned.result])
              }
              tx.onabort = () => reject(tx.error)
            }
          }),
        teacher.id,
      )
      expect(retained).toEqual([3, undefined, [{ event, expectedEventId: null, outcome: null }]])
      expect(writes).toEqual([])
    },
  )
}

test(
  'online staff can read the notebook when both forms of device storage are denied',
  { tag: '@offline' },
  async ({ page }) => {
    await mockSyntheticNotebook(page, { names: ['Synthetic student'] })
    await page.addInitScript(() => {
      for (const key of ['localStorage', 'indexedDB']) {
        Object.defineProperty(window, key, {
          get() {
            throw new DOMException('Storage denied', 'SecurityError')
          },
        })
      }
    })
    await page.goto('/?page=app&tab=attendance&course=' + courseId)
    await expect(page.getByRole('button', { name: 'Synthetic student', exact: true })).toBeVisible()
  },
)

test(
  'same-login staff reassignment replaces a warm notebook without sending the original queue',
  { tag: '@offline' },
  async ({ context, page }) => {
    const original = await mockSyntheticNotebook(page, {
      names: ['First student', 'Pending student'],
    })
    const login = original.teacher.id
    const path = '/?page=app&tab=attendance&course=' + courseId
    await page.goto(path)
    const mark = page
      .getByLabel('Attendance for Pending student')
      .getByRole('button', { name: 'present', exact: true })
    await expect(mark).toBeVisible()
    await disconnect(page)
    await mark.click()
    await expectQueued(page, 1)
    const pending = await pendingAttendance(page, login)
    expect(pending).toHaveLength(1)
    await page.reload()
    await expect(mark).toHaveAttribute('aria-pressed', 'true')

    const replacement = createSyntheticNotebook({
      userId: crypto.randomUUID(),
      role: 'teacher',
      names: ['Replacement student'],
    })
    const writes: unknown[] = []
    const oldLookup = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    const other = await context.newPage()
    await mockSyntheticNotebook(other, { userId: login })
    for (const tab of [page, other]) {
      await tab.route('**/api/me', (route) =>
        route.fulfill({ json: { account: replacement.teacher } }),
      )
      await tab.route('**/api/notebook*', (route) => route.fulfill({ json: replacement.snapshot }))
      await tab.route('**/api/attendance/sync', (route) => {
        writes.push(route.request().postDataJSON())
        return route.fulfill({ status: 403, json: { error: 'Unexpected delivery' } })
      })
    }
    await page.route(
      '**/api/me',
      async (route) => {
        oldLookup.resolve()
        await release.promise
        return route.fulfill({ json: { account: original.teacher } })
      },
      { times: 1 },
    )
    try {
      await reconnect(page)
      await oldLookup.promise
      await other.goto(path)
      await expect(other.getByLabel('Attendance for Replacement student')).toBeVisible()
      release.resolve()
      await expect(page.getByLabel('Attendance for Replacement student')).toBeVisible()
      for (const tab of [page, other]) {
        await expect(tab.getByText('Pending student')).toHaveCount(0)
        expect(await pendingAttendance(tab, login, original.teacher)).toEqual(pending)
        expect(await pendingAttendance(tab, login, replacement.teacher)).toBeUndefined()
      }
      expect(writes).toEqual([])
    } finally {
      release.resolve()
      await other.close()
    }
  },
)

async function mockSession(
  page: Page,
  userId: string,
  connected: () => boolean,
  beforeReply: () => Promise<void> = () => Promise.resolve(),
) {
  await page.route('**/api/auth/get-session*', async (route) => {
    if (!connected()) return route.abort('internetdisconnected')
    await beforeReply()
    const now = new Date().toISOString()
    await route.fulfill({
      json: {
        user: {
          id: userId,
          name: 'Cached Student',
          email: 'student@example.test',
          emailVerified: true,
          createdAt: now,
          updatedAt: now,
        },
        session: {
          id: 'synthetic-session',
          userId,
          token: 'synthetic-token',
          expiresAt: new Date(Date.now() + 60_000).toISOString(),
          createdAt: now,
          updatedAt: now,
        },
      },
    })
  })
}

function storedReplicas(page: Page) {
  return page.evaluate(async () => {
    const databases = await indexedDB.databases()
    if (!databases.some(({ name }) => name === 'ashbal-role-replicas')) return ''
    const stored = await new Promise<unknown>((resolve, reject) => {
      const opening = indexedDB.open('ashbal-role-replicas', 1)
      opening.onerror = () => reject(opening.error)
      opening.onsuccess = () => {
        const db = opening.result
        const tx = db.transaction('replicas')
        const read = tx.objectStore('replicas').getAll()
        tx.oncomplete = () => {
          db.close()
          resolve(read.result)
        }
        tx.onabort = () => {
          db.close()
          reject(tx.error)
        }
      }
    })
    return JSON.stringify(stored)
  })
}

test(
  'warm attendance is scoped to the last grant and disappears on confirmed withdrawal',
  { tag: '@offline' },
  async ({ context, page }) => {
    let assigned = studentId
    let active = true
    let connected = true
    let attendanceUnavailable = false
    let hold = Promise.resolve()
    let release = () => {}
    let finishingAttendance = Promise.resolve()
    let finishAttendance = () => {}
    await mockSession(
      page,
      userId,
      () => connected,
      () => hold,
    )
    await page.route('**/api/me', async (route) => {
      if (!connected) return route.abort('internetdisconnected')
      if (!active) return route.fulfill({ status: 403, json: { error: 'forbidden' } })
      await route.fulfill({
        json: {
          account: {
            role: 'student',
            id: assigned,
            name: assigned === studentId ? 'Cached Student' : 'New Student',
            canRead: true,
            canWrite: false,
            expiresAt: null,
          },
        },
      })
    })
    await page.route('**/api/student/attendance', async (route) => {
      if (!connected) return route.abort('internetdisconnected')
      if (attendanceUnavailable) return route.fulfill({ status: 503 })
      const id = assigned
      await finishingAttendance
      await route.fulfill({
        json: {
          student: {
            studentId: id,
            name: id === studentId ? 'Cached Student' : 'New Student',
            group: 'Group 2',
            notes: ['synthetic-private-note'],
          },
          courses: [
            {
              id: courseId,
              name: 'Synthetic course',
              open: true,
              ...(id === otherStudentId ? { pointsEnabled: false } : {}),
            },
          ],
          attendance: [{ date, status: 'present', courseId }],
          invitationMessage: 'synthetic-private-invitation',
        },
      })
    })
    await page.route('**/api/device-accounts', (route) => route.fulfill({ json: { accounts: [] } }))

    await page.goto('/?page=app')
    await expect(page.locator(`.student-calendar-grid time[datetime="${date}"]`)).toBeVisible()
    await expect
      .poll(() => storedReplicas(page))
      .toBe(
        JSON.stringify([
          {
            student: { studentId, name: 'Cached Student', group: 'Group 2' },
            courses: [{ id: courseId, name: 'Synthetic course', open: true }],
            attendance: [{ date, status: 'present', courseId }],
          },
        ]),
      )

    await page.evaluate(() => navigator.serviceWorker.ready)
    // Fail the reload itself so a queued focus read cannot recover before Try again.
    attendanceUnavailable = true
    await page.reload()
    await expect(page.locator(`.student-calendar-grid time[datetime="${date}"]`)).toBeVisible()
    await expect(
      page.getByRole('status').filter({ hasText: 'Showing attendance saved' }),
    ).toBeVisible()
    await expect(page.locator(`.student-calendar-grid time[datetime="${date}"]`)).toBeVisible()
    await expect(page.getByRole('main')).not.toContainText('synthetic-private-note')
    attendanceUnavailable = false
    await page
      .locator('.student-retry')
      .filter({ hasText: 'Showing attendance saved' })
      .getByRole('button', { name: 'Try again' })
      .click()
    await expect(page.getByText('Showing attendance saved', { exact: false })).toHaveCount(0)
    connected = false
    await context.setOffline(true)
    await page.reload()
    await expect(page.getByText('Offline', { exact: true })).toBeVisible()
    await expect(page.locator(`.student-calendar-grid time[datetime="${date}"]`)).toBeVisible()
    const nav = page.locator('nav[data-student="true"]')
    const points = nav.getByRole('button', { name: 'My points', exact: true })
    const homework = nav.getByRole('button', { name: 'My homework', exact: true })
    await expect(points).toBeVisible()
    await expect(homework).toBeVisible()
    await expect(nav.getByRole('button', { name: 'Profile settings', exact: true })).toBeDisabled()
    await nav.getByRole('link', { name: 'Messages', exact: true }).click()
    await expect(points).toBeVisible()
    await expect(homework).toBeVisible()
    await page.goto('/?page=app&view=profile&course=' + courseId)
    await expect(page.getByRole('heading', { name: 'Profile settings', exact: true })).toBeVisible()
    await expect(points).toBeVisible()
    await expect(homework).toBeVisible()
    await nav.getByRole('button', { name: 'My attendance', exact: true }).click()

    hold = new Promise<void>((resolve) => (release = resolve))
    connected = true
    await context.setOffline(false)
    await page.reload()
    await expect(page.locator(`.student-calendar-grid time[datetime="${date}"]`)).toBeVisible()
    await expect(page.getByText('Offline', { exact: true })).toHaveCount(0)

    active = false
    finishingAttendance = new Promise<void>((resolve) => (finishAttendance = resolve))
    release()
    await expect(page.getByRole('alert')).toContainText('no longer has access')
    await expect(page.locator(`.student-calendar-grid time[datetime="${date}"]`)).toHaveCount(0)

    assigned = otherStudentId
    active = true
    await page.reload()
    await expect(page.getByText('Loading records…')).toBeVisible()
    await expect(page.getByText('Cached Student', { exact: true })).toHaveCount(0)
    await expect(page.locator(`.student-calendar-grid time[datetime="${date}"]`)).toHaveCount(0)
    await expect(points).toHaveCount(0)
    await expect(homework).toHaveCount(0)
    finishAttendance()
    await expect(page.getByText('New Student', { exact: true })).toBeVisible()
    await nav.getByRole('button', { name: 'Profile settings', exact: true }).click()
    await expect(points).toHaveCount(0)
    await expect(homework).toHaveCount(0)
  },
)

test(
  'administrator opens a prewarmed board during a stalled refresh and preserves a draft',
  { tag: '@offline' },
  async ({ page }) => {
    const adminId = 'f2aa3abe-de37-4bc0-8e81-279ca99c9bbd'
    const teacherId = 'ba055442-3e70-4aed-879a-8e05ebbbec4f'
    const account = {
      role: 'administrator',
      id: adminId,
      name: 'Administrator',
      canRead: true,
      canWrite: true,
      expiresAt: null,
    }
    let boardRead = Promise.resolve()
    let releaseBoard = () => {}
    let profileName = 'Teacher Name'
    await mockSession(page, adminId, () => true)
    await page.route('**/api/me', (route) => route.fulfill({ json: { account } }))
    await page.route(/\/api\/notebook(?:\?.*)?$/, (route) =>
      route.fulfill({ json: { teacher: account, students: [], events: [] } }),
    )
    await page.route('**/api/admin', async (route) => {
      await boardRead
      await route.fulfill({
        json: {
          accounts: [
            {
              authUserId: teacherId,
              role: 'teacher',
              name: profileName,
              active: true,
              expiresAt: null,
              studentId: null,
              teacherId,
            },
          ],
          teachers: [],
          students: [],
        },
      })
    })

    let unavailable = true
    await page.route('**/api/admin', (route) =>
      unavailable ? route.fulfill({ status: 503 }) : route.fallback(),
    )
    await page.goto('/?page=app&view=settings&settingsSection=teachers')
    await expect(page.getByRole('navigation', { name: 'Main navigation' })).toBeVisible()
    await expect(
      page.getByRole('status').filter({ hasText: 'Connect to load administration records' }),
    ).toBeVisible()
    unavailable = false
    const prewarm = page.waitForResponse((response) => response.url().endsWith('/api/admin'))
    await page.goto('/?page=app')
    await prewarm
    await expect.poll(() => storedReplicas(page)).toContain('Teacher Name')

    boardRead = new Promise<void>((resolve) => (releaseBoard = resolve))
    await page.goto(`/?page=app&view=settings&account=${teacherId}`)
    await expect(page.getByText('Teacher Name', { exact: true })).toBeVisible()
    const name = page.getByLabel('Name', { exact: true })
    await name.fill('Unsaved edit')
    profileName = 'Updated name from another device'
    releaseBoard()
    await expect(page.getByText(profileName, { exact: true })).toBeVisible()
    await expect(name).toHaveValue('Unsaved edit')
  },
)

for (const language of ['en', 'ar']) {
  test(
    `a long student history can be browsed back to its oldest day offline in ${language}`,
    { tag: ['@offline', '@landscape'] },
    async ({ context, page }) => {
      const attendance = Array.from({ length: 240 }, (_, index) => ({
        courseId,
        date: new Date(Date.UTC(2026, 0, index + 1)).toISOString().slice(0, 10),
        status: index === 0 ? 'excused' : 'present',
      }))
      let online = true
      await page.addInitScript(
        (locale) => localStorage.setItem('halaqa-language-preference', locale),
        language,
      )
      await mockSession(page, userId, () => online)
      await page.route('**/api/me', (route) =>
        online
          ? route.fulfill({
              json: {
                account: {
                  role: 'student',
                  id: studentId,
                  name: 'Cached Student',
                  canRead: true,
                  canWrite: false,
                  expiresAt: null,
                },
              },
            })
          : route.abort('internetdisconnected'),
      )
      await page.route('**/api/student/attendance', (route) =>
        online
          ? route.fulfill({
              json: {
                student: { studentId, name: 'Cached Student', group: 'Group 2' },
                courses: [{ id: courseId, name: 'Synthetic course', open: true }],
                attendance,
              },
            })
          : route.abort('internetdisconnected'),
      )
      await page.route('**/api/device-accounts', (route) =>
        route.fulfill({ json: { accounts: [] } }),
      )
      await page.goto('/?page=app')
      const oldest = attendance[0].date
      const latest = attendance[attendance.length - 1].date
      const calendar = page.locator('.student-calendar-grid')
      const latestDay = calendar.locator(`time[datetime="${latest}"]`)
      await expect(latestDay).toBeVisible()
      await expect.poll(() => storedReplicas(page)).toContain(oldest)
      await page.evaluate(() => navigator.serviceWorker.ready)
      online = false
      await context.setOffline(true)
      await page.reload()
      await expect(latestDay).toBeVisible()
      const months = page.locator('.student-calendar-month button')
      const days = calendar.locator('time')
      await expect(months.last()).toBeDisabled()
      const dates = attendance.map((item) => item.date)
      for (const month of new Set(dates.map((day) => day.slice(0, 7)).reverse())) {
        if (!latest.startsWith(month)) await months.first().click()
        await expect
          .poll(() =>
            days.evaluateAll((items) => items.map((item) => item.getAttribute('datetime'))),
          )
          .toEqual(dates.filter((day) => day.startsWith(month)))
      }
      await expect(months.first()).toBeDisabled()
      const oldestDay = calendar
        .getByRole('cell')
        .filter({ has: page.locator(`time[datetime="${oldest}"]`) })
      await expect(oldestDay.locator('[data-status="excused"]')).toBeVisible()
      await expect(page.locator('.student-calendar-details')).toHaveCount(0)
      await page.reload()
      await expect(latestDay).toBeVisible()
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
        true,
      )
    },
  )
}
