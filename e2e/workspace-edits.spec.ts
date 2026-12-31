import { expect, test, type Page } from '@playwright/test'
import { makeEvent } from '../shared/ledger'
import { courseSchema } from '../shared/neon'
import { memorizationRecordSchema } from '../shared/workspaceEdits'
import { disconnect, expectQueued, reconnect } from './offlineCheckpoint'
import { clickRecordAction, recordActions } from './recordActions'
import { courseId, mockSyntheticNotebook } from './syntheticNotebook'

const list = '/?page=app&view=courses'
const edit = list + '&courseView=edit&course=' + courseId
const create = list + '&courseView=create'
const changes = '/?page=app&view=changes'
const name = (page: Page) => page.getByLabel('Course name', { exact: true })
const save = (page: Page) => page.getByRole('button', { name: 'Save course', exact: true })
const link = (page: Page, title: string) => page.getByRole('link', { name: title, exact: true })
const queue = (page: Page) => page.getByRole('region', { name: 'Workspace changes' })

async function prepare(page: Page) {
  const notebook = await mockSyntheticNotebook(page)
  notebook.courses[0].revision = '4'
  await page.goto(edit)
  await expect(name(page)).toHaveValue('Synthetic course')
  await disconnect(page)
  await page.reload()
  await expect(name(page)).toHaveValue('Synthetic course')
  return notebook
}

async function rename(page: Page, title: string) {
  await name(page).fill(title)
  await save(page).click()
  await expect(link(page, title)).toBeVisible()
}

test.describe('Local workspace delivery', { tag: '@offline' }, () => {
  test('an upgrade replays only the active v1 journal and points records with their saved IDs', async ({
    page,
  }) => {
    const { teacher, courses, students } = await mockSyntheticNotebook(page)
    courses[0].revision = '4'
    const generation = crypto.randomUUID()
    const body = { id: courseId, name: 'Before upgrade' }
    const entry = {
      id: crypto.randomUUID(),
      time: '2026-11-18T10:00:00.000Z',
      base: '4',
      change: { path: '/api/admin/courses', body },
      create: false,
      targets: ['course:' + courseId],
      remaining: ['catalog'],
      state: 'pending',
    }
    const points = {
      path: '/api/points/manual',
      body: {
        id: crypto.randomUUID(),
        studentId: students[0].studentId,
        teacherId: teacher.id,
        date: '2026-11-18',
        points: 3,
        reason: 'Saved before upgrade',
      },
    }
    // Load a same-origin resource without starting the app. Write the original
    // IndexedDB layout and localStorage keys independently of the new adapters.
    await page.goto('/sw.js')
    await page.evaluate(
      async ({ teacher, generation, entry, points }) => {
        const userId = teacher.id
        localStorage.setItem(
          'ashbal-local-grant',
          JSON.stringify({ userId, generation, account: teacher }),
        )
        await new Promise<void>((resolve, reject) => {
          const open = indexedDB.open('ashbal-workspace-edits', 1)
          open.onerror = () => reject(open.error)
          open.onupgradeneeded = () => {
            const store = open.result.createObjectStore('edits', {
              keyPath: 'sequence',
              autoIncrement: true,
            })
            store.createIndex('by-grant', 'scope')
          }
          open.onsuccess = () => {
            const db = open.result
            const tx = db.transaction('edits', 'readwrite')
            tx.onabort = () => reject(tx.error)
            tx.oncomplete = () => resolve()
            for (const grant of [crypto.randomUUID(), generation]) {
              const active = grant === generation
              tx.objectStore('edits').add({
                scope: [userId, grant],
                entry: { ...entry, id: active ? entry.id : crypto.randomUUID() },
              })
              const request = active
                ? points
                : { ...points, body: { ...points.body, id: crypto.randomUUID() } }
              localStorage.setItem(
                'ashbal-points-v1:' + grant + ':pending',
                JSON.stringify([{ request, rejected: false }]),
              )
            }
            db.close()
          }
        })
      },
      { teacher, generation, entry, points },
    )
    const writes: unknown[] = []
    const awards: unknown[] = []
    await page.route('**/api/admin/courses', (route) => {
      const request = route.request()
      const headers = request.headers()
      writes.push({
        id: headers['x-edit-id'],
        time: headers['x-edit-time'],
        base: headers['x-edit-base'],
        body: request.postDataJSON(),
      })
      courses[0] = { ...courses[0], name: body.name, revision: '5' }
      return route.fulfill({ json: { workspaceSaved: true, revision: '5' } })
    })
    await page.route('**/api/points/manual', (route) => {
      awards.push(route.request().postDataJSON())
      return route.fulfill({ json: { ok: true } })
    })
    await page.goto(list)
    await expect.poll(() => writes.length).toBe(1)
    await expect.poll(() => awards.length).toBe(1)
    await expect(link(page, body.name)).toBeVisible()
    await page.goto(changes)
    await expect(page.getByText('No changes waiting to sync.')).toBeVisible()
    await page.reload()
    await expect(page.getByText('No changes waiting to sync.')).toBeVisible()
    expect(writes).toEqual([{ id: entry.id, time: entry.time, base: entry.base, body }])
    expect(awards).toEqual([points.body])
  })

  test('offline corrections target confirmed marks while new marks wait for delivery', async ({
    page,
  }) => {
    const { events } = await mockSyntheticNotebook(page, { names: ['Rana', 'Lina'] })
    const original = events[0].id
    const present = (name: string) =>
      page
        .getByLabel('Attendance for ' + name)
        .getByRole('button', { name: 'present', exact: true })
    const correct = (name: string) =>
      page.getByRole('button', { name: 'Correct this mark: ' + name, exact: true })
    await page.goto('/?page=app&tab=attendance&course=' + courseId)
    await expect(correct('Rana')).toBeVisible()
    await disconnect(page)
    await present('Lina').click()
    await expectQueued(page, 1)
    await page.reload()
    await expect(present('Lina')).toHaveAttribute('aria-pressed', 'true')
    await expect(correct('Lina')).toHaveCount(0)
    await correct('Rana').click()
    const reason = 'Wrong row selected'
    await page.getByLabel('Reason', { exact: true }).fill(reason)
    await page.getByRole('button', { name: 'Append correction' }).click()
    await expectQueued(page, 2)
    await page.reload()
    await expect(present('Rana')).toHaveAttribute('aria-pressed', 'false')
    await expect(present('Lina')).toHaveAttribute('aria-pressed', 'true')
    expect(events).toHaveLength(2)
    await reconnect(page)
    await expect.poll(() => events.length).toBe(4)
    expect(events.filter(({ payload }) => payload.kind === 'reversal')).toMatchObject([
      { payload: { targetId: original, reason } },
    ])
    await expect(correct('Lina')).toBeVisible()
    await page.reload()
    await expect(present('Rana')).toHaveAttribute('aria-pressed', 'false')
    await expect(present('Lina')).toHaveAttribute('aria-pressed', 'true')
    expect(events).toHaveLength(4)
  })

  test('lost response replays once and a stale follow-up survives restart for review', async ({
    page,
  }) => {
    const writes: { id: string; time: string; base: string; body: string | null }[] = []
    const { courses } = await prepare(page)
    await rename(page, 'First rename')
    await page.goto(edit)
    await expect(name(page)).toHaveValue('First rename')
    await rename(page, 'Second rename')
    await page.reload()
    await expect(link(page, 'Second rename')).toBeVisible()
    await page.goto(changes)
    await expect(queue(page).locator('time')).toHaveCount(2)
    await page.route('**/api/admin/courses', async (route) => {
      const request = route.request()
      const headers = request.headers()
      writes.push({
        id: headers['x-edit-id'],
        time: headers['x-edit-time'],
        base: headers['x-edit-base'],
        body: request.postData(),
      })
      const change = courseSchema.parse(request.postDataJSON())
      if (writes.length === 1) {
        courses[0] = { ...courses[0], name: change.name, revision: '5' }
        return route.abort('failed')
      }
      if (writes.length === 2) {
        courses[0] = { ...courses[0], name: 'Another administrator', revision: '6' }
        return route.fulfill({
          json: { workspaceSaved: true, saved: true, replayed: true, revision: '5' },
        })
      }
      return route.fulfill({ status: 409, json: { error: 'Conflict' } })
    })
    await reconnect(page)
    await expect(queue(page)).toContainText('Conflict — review required')
    expect(writes).toHaveLength(3)
    expect(writes[0]).toMatchObject({ base: '4', id: expect.any(String), time: expect.any(String) })
    expect(writes[1]).toEqual(writes[0])
    expect(writes[2].base).toBe('5')
    expect(writes[2].id).not.toBe(writes[0].id)
    await page.reload()
    await expect(queue(page)).toContainText('Second rename')
    await expect(queue(page).locator('time')).toHaveCount(1)
    await page.goto(list)
    await expect(link(page, 'Another administrator')).toBeVisible()
    await page.goto(changes)
    page.once('dialog', (dialog) => dialog.accept())
    await queue(page).getByRole('button', { name: 'Discard local change' }).click()
    await expect(page.getByText('No changes waiting to sync.')).toBeVisible()
    await page.reload()
    await expect(queue(page)).toHaveCount(0)
    expect(writes).toHaveLength(3)
  })

  test('simultaneous offline tabs retain both creates and a surviving tab delivers them', async ({
    page,
    context,
  }) => {
    const { courses } = await prepare(page)
    const other = await context.newPage()
    await Promise.all([page.goto(create), other.goto(create)])
    await name(page).fill('Morning group')
    await name(other).fill('Evening group')
    await Promise.all([save(page).click(), save(other).click()])
    for (const tab of [page, other]) {
      await expect(link(tab, 'Morning group')).toBeVisible()
      await expect(link(tab, 'Evening group')).toBeVisible()
    }
    await other.close()
    await page.reload()
    await expect(link(page, 'Morning group')).toBeVisible()
    await expect(link(page, 'Evening group')).toBeVisible()
    // Navigating after the mock receives a write can interrupt its acknowledgement
    // and legitimately replay the same edit. Observe the queue before reconnecting.
    await page.goto(changes)
    await expect(queue(page).locator('time')).toHaveCount(2)
    const ids: string[] = []
    await page.route('**/api/admin/courses', (route) => {
      const course = courseSchema.parse(route.request().postDataJSON())
      ids.push(route.request().headers()['x-edit-id'])
      courses.push(course)
      return route.fulfill({ json: { workspaceSaved: true, revision: String(4 + ids.length) } })
    })
    await reconnect(page)
    await expect(page.getByText('No changes waiting to sync.')).toBeVisible()
    expect(new Set(ids).size).toBe(2)
    expect(ids).toHaveLength(2)
    expect(courses.map((c) => c.name).sort()).toEqual([
      'Evening group',
      'Morning group',
      'Synthetic course',
    ])
  })

  test('roster form follows a fresh read until typing, then keeps its draft and observed revision', async ({
    page,
  }) => {
    const { students } = await mockSyntheticNotebook(page)
    const student = {
      ...students[0],
      name: 'Old Student',
      firstName: 'Old',
      lastName: 'Student',
      teacherId: null,
      revision: '4',
    }
    await page.route('**/api/admin', (route) =>
      route.fulfill({ json: { accounts: [], teachers: [], students: [student] } }),
    )
    let sentBase: string | undefined
    await page.route('**/api/admin/students', (route) => {
      sentBase = route.request().headers()['x-edit-base']
      return route.fulfill({ status: 409, json: { error: 'Conflict' } })
    })
    await page.goto('/?page=app&view=edit-student&course=all&student=' + student.studentId)
    const first = page.getByLabel('First name', { exact: true })
    await expect(first).toHaveValue('Old')
    await disconnect(page, 'signed-in')
    await page.reload()
    await expect(first).toHaveValue('Old')
    Object.assign(student, { firstName: 'New', name: 'New Student', revision: '5' })
    await reconnect(page)
    await expect(first).toHaveValue('New')
    await first.fill('Unsaved')
    Object.assign(student, { firstName: 'Someone', name: 'Someone Student', revision: '6' })
    const response = page.waitForResponse(
      (r) => new URL(r.url()).pathname === '/api/admin' && r.status() === 200,
    )
    await page.evaluate(() => window.dispatchEvent(new Event('focus')))
    await response
    await expect(first).toHaveValue('Unsaved')
    await page.getByRole('button', { name: 'Save student', exact: true }).click()
    await expect.poll(() => sentBase).toBe('5')
    await expect(page.getByRole('button', { name: 'Save student', exact: true })).toBeEnabled()
    await expect(first).toHaveValue('Unsaved')
  })

  test('offline sign-out isolates queued edits even after the same account signs back in', async ({
    page,
    context,
  }) => {
    const writes: string[] = []
    await context.route('**/api/admin/courses', (route) => {
      writes.push(route.request().headers()['x-edit-id'])
      return route.fulfill({ json: { workspaceSaved: true, revision: '5' } })
    })
    await prepare(page)
    await rename(page, 'Private draft')
    await page.goto(changes)
    await expect(queue(page)).toContainText('Private draft')
    const previous = await page.evaluate(
      () => JSON.parse(localStorage.getItem('ashbal-local-grant')!).generation,
    )
    await page.getByRole('button', { name: 'Profile', exact: true }).click()
    await page.getByRole('button', { name: 'Sign out', exact: true }).click()
    await expect(page.getByRole('alert')).toContainText('Could not confirm sign-out')
    await expect(queue(page)).toHaveCount(0)
    expect(await page.evaluate(() => localStorage.getItem('ashbal-local-grant'))).toBeNull()
    await reconnect(page)
    await page.getByRole('button', { name: 'Sign out', exact: true }).click()
    await expect(page.getByRole('button', { name: 'Sign in', exact: true })).toBeVisible()
    const fresh = await context.newPage()
    await mockSyntheticNotebook(fresh)
    await fresh.goto(list)
    await expect(link(fresh, 'Synthetic course')).toBeVisible()
    await expect(link(fresh, 'Private draft')).toHaveCount(0)
    expect(
      await fresh.evaluate(
        () => JSON.parse(localStorage.getItem('ashbal-local-grant')!).generation,
      ),
    ).not.toBe(previous)
    await fresh.goto(changes)
    await expect(fresh.getByText('No changes waiting to sync.')).toBeVisible()
    expect(writes).toEqual([])
    await fresh.close()
  })

  test('a page opened offline delivers pending edits even when no online event arrives', async ({
    page,
  }) => {
    await prepare(page)
    await rename(page, 'Recovered without a signal')
    const sent: string[] = []
    await page.route('**/api/admin/courses', (route) => {
      sent.push(courseSchema.parse(route.request().postDataJSON()).name)
      return route.fulfill({ json: { workspaceSaved: true, revision: '5' } })
    })
    await page.addInitScript(() => {
      window.addEventListener('online', (event) => event.stopImmediatePropagation(), true)
    })
    await page.goto(changes)
    await expect(queue(page)).toContainText('Recovered without a signal')
    expect(sent).toEqual([])
    await reconnect(page)
    await expect.poll(() => sent).toEqual(['Recovered without a signal'])
    await expect(page.getByText('No changes waiting to sync.')).toBeVisible()
    await page.reload()
    await expect(page.getByText('No changes waiting to sync.')).toBeVisible()
    expect(sent).toHaveLength(1)
  })

  test('saved pages remain visible alongside older history on offline and connected restarts', async ({
    page,
  }) => {
    const { students, enrollments } = await mockSyntheticNotebook(page, { role: 'teacher' })
    const student = students[0].studentId
    const membership = enrollments[0].id
    const url = (view: string) =>
      '/?page=app&view=' + view + '&course=' + courseId + '&student=' + student
    const pages = [7, 8, 41, 42].map((page) => ({
      id: crypto.randomUUID(),
      page,
      memorizedOn: '2025-03-12',
      enrollmentId: membership,
    }))
    await page.route('**/api/memorization?*', (route) =>
      route.fulfill({
        json: {
          pages,
          enrollments: [
            { id: membership, courseId, name: 'Synthetic course', active: true, open: true },
          ],
        },
      }),
    )
    await page.route('**/api/memorization/record', (route) => {
      const record = memorizationRecordSchema.parse(route.request().postDataJSON())
      expect(record).toMatchObject({ studentId: student, fromPage: 56, toPage: 57 })
      for (const page of [56, 57])
        pages.push({
          id: crypto.randomUUID(),
          page,
          memorizedOn: record.memorizedOn,
          enrollmentId: membership,
        })
      return route.fulfill({ json: { workspaceSaved: true } })
    })
    await page.goto(url('record-pages'))
    const from = page.getByLabel('From page', { exact: true })
    await expect(from).toBeVisible()
    await disconnect(page)
    await page.reload()
    await from.fill('56')
    await page.getByLabel('To page', { exact: true }).fill('57')
    await page.getByRole('button', { name: 'Save pages' }).click()
    await expect(page.getByText('Saved.', { exact: true })).toBeVisible()
    await page.goto(url('student'))
    await page.getByRole('button', { name: 'Open memorization', exact: true }).click()
    const range = page.getByText('56 → 57', { exact: true })
    await expect(range).toBeVisible()
    await page.reload()
    await expect(range).toBeVisible()
    expect(pages).toHaveLength(4)
    await reconnect(page)
    await expect.poll(() => pages.length).toBe(6)
    await page.reload()
    await expect(range).toBeVisible()
    await expect(page.getByText('7 → 8', { exact: true })).toBeVisible()
    await page.locator('.memo-history summary').click()
    await expect(range).toBeHidden()
    expect(pages).toHaveLength(6)
  })

  test('blocked cross-tab notifications leave offline saves and navigation available', async ({
    page,
    context,
  }) => {
    await context.addInitScript(() => {
      window.BroadcastChannel = new Proxy(BroadcastChannel, {
        construct() {
          throw new DOMException('Channel unavailable', 'SecurityError')
        },
      })
    })
    const errors: string[] = []
    page.on('pageerror', (error) => errors.push(error.name))
    await prepare(page)
    await page.goto(list)
    await expect(link(page, 'Synthetic course')).toBeVisible()
    const other = await context.newPage()
    await other.goto(edit)
    await rename(other, 'Offline without broadcasts')
    await other.close()
    await page.bringToFront()
    await page.evaluate(() => window.dispatchEvent(new Event('focus')))
    await expect(link(page, 'Offline without broadcasts')).toBeVisible()
    await page.goto(changes)
    await expect(queue(page)).toContainText('Offline without broadcasts')
    await expect(queue(page).locator('time')).toHaveCount(1)
    expect(errors).toEqual([])
  })

  test('a failed notification cannot turn a committed offline save into a failed submission', async ({
    page,
  }) => {
    await prepare(page)
    await page.evaluate(() => {
      BroadcastChannel.prototype.postMessage = () => {
        throw new DOMException('Channel closed', 'InvalidStateError')
      }
    })
    await rename(page, 'Committed without notification')
    await page.goto(changes)
    await expect(queue(page)).toContainText('Committed without notification')
    await expect(queue(page).locator('time')).toHaveCount(1)
  })

  test('a stalled journal cannot hide navigation or report that saved work is empty', async ({
    page,
  }) => {
    await prepare(page)
    await rename(page, 'Held locally')
    await page.addInitScript(() => {
      const open = IDBFactory.prototype.open
      Object.defineProperty(IDBFactory.prototype, 'open', {
        configurable: true,
        value(this: IDBFactory, name: string, version?: number) {
          if (name === 'ashbal-workspace-edits' && !document.documentElement.dataset.storageReady) {
            // Capture the first frame while IndexedDB is blocked, before the
            // read-only fallback takes over.
            requestAnimationFrame(() => {
              document.documentElement.dataset.journalLoading = String(
                Boolean(document.querySelector('[aria-busy="true"] main [role="status"]')),
              )
            })
            // No success or error event, as with a blocked browser storage process.
            return new EventTarget()
          }
          return open.call(this, name, version)
        },
      })
    })
    await page.goto(changes)
    const main = page.getByRole('main')
    await expect(page.getByRole('navigation', { name: 'Main navigation' })).toBeVisible()
    await expect(page.locator('html')).toHaveAttribute('data-journal-loading', 'true')
    await expect(main.getByRole('alert')).toContainText('read saved changes')
    await expect(main).not.toContainText('No changes waiting to sync')
    await page.evaluate(() => {
      document.documentElement.dataset.storageReady = '1'
    })
    await main.getByRole('button', { name: 'Try again', exact: true }).click()
    await expect(queue(page)).toContainText('Held locally')
    await expect(queue(page).locator('time')).toHaveCount(1)
    await expect(main.getByRole('alert')).toHaveCount(0)
  })

  test('a failed local read immediately after commit preserves the original operation', async ({
    page,
  }) => {
    const { courses } = await prepare(page)
    await name(page).fill('Already committed')
    await page.evaluate(() => {
      const original = IDBIndex.prototype.getAll
      IDBIndex.prototype.getAll = function (...args: Parameters<typeof original>) {
        const request = original.apply(this, args)
        if (this.name === 'by-grant') {
          IDBIndex.prototype.getAll = original
          this.objectStore.transaction.abort()
        }
        return request
      }
    })
    await save(page).click()
    await expect(link(page, 'Already committed')).toBeVisible()
    await page.goto(changes)
    await expect(queue(page).locator('time')).toHaveCount(1)
    let attempts = 0
    await page.route('**/api/admin/courses', (route) => {
      attempts++
      const change = courseSchema.parse(route.request().postDataJSON())
      courses[0] = { ...courses[0], name: change.name, revision: '5' }
      return route.fulfill({ json: { workspaceSaved: true, revision: '5' } })
    })
    await reconnect(page)
    await expect(page.getByText('No changes waiting to sync.')).toBeVisible()
    expect(attempts).toBe(1)
    expect(courses[0].name).toBe('Already committed')
  })

  test('aborted IndexedDB commit keeps the form and produces no phantom edit', async ({ page }) => {
    await prepare(page)
    await name(page).fill('Still a draft')
    await page.evaluate(() => {
      const original = IDBObjectStore.prototype.add
      IDBObjectStore.prototype.add = function (value: unknown, key?: IDBValidKey) {
        if (this.name === 'edits') {
          IDBObjectStore.prototype.add = original
          const request = original.call(this, value, key)
          this.transaction.abort()
          return request
        }
        return original.call(this, value, key)
      }
    })
    await save(page).click()
    await expect(page.getByRole('alert')).toContainText(
      'Could not save these changes on this device.',
    )
    await expect(name(page)).toHaveValue('Still a draft')
    await expect(save(page)).toBeEnabled()
    await save(page).click()
    await expect(link(page, 'Still a draft')).toBeVisible()
    await page.goto(changes)
    await expect(queue(page).locator('time')).toHaveCount(1)
    await expect(queue(page)).toContainText('Still a draft')
  })
})

for (const language of ['en', 'ar'] as const) {
  test(
    `hydrated history pages the full ledger and offline corrections in ${language}`,
    { tag: ['@offline', '@landscape'] },
    async ({ page }, info) => {
      const ar = language === 'ar'
      if (info.project.name === 'mobile') await page.setViewportSize({ width: 390, height: 844 })
      await page.addInitScript((locale) => {
        localStorage.setItem('halaqa-language-preference', locale)
        window.addEventListener('ashbal-roster-cached', () => {
          document.documentElement.dataset.fullNotebook = 'cached'
        })
      }, language)
      const notebook = await mockSyntheticNotebook(page, { names: ['Rana', 'Omar'] })
      const { students, events, teacher } = notebook
      Object.assign(notebook.enrollments[1], { groupId: crypto.randomUUID(), groupName: 'Second' })
      for (let i = 1; i <= 202; i++) {
        events.push(
          makeEvent(teacher.name, {
            kind: 'note',
            studentId: students[1].studentId,
            date: '2025-11-18',
            tags: ['reading'],
            text: `Lesson ${i}.`,
          }),
        )
      }
      events.push(
        makeEvent(teacher.name, {
          kind: 'reversal',
          targetId: events[1].id,
          reason: 'Earlier correction',
        }),
      )
      await page.route('**/api/notebook*', (route) => {
        if (!new URL(route.request().url()).searchParams.has('focusView')) return route.fallback()
        return route.fulfill({
          json: {
            ...notebook,
            events: events.slice(-100),
            focus: { kind: 'history', nextBefore: '106', reversedIds: [] },
          },
        })
      })
      const history = '/?page=app&view=history&course=' + courseId
      const records = page.locator('section.panel ol')
      const rows = records.getByRole('listitem')
      const older = page.getByRole('button', { name: ar ? 'سجلات أقدم' : 'Older records' })
      const newest = page.getByRole('button', { name: ar ? 'أحدث السجلات' : 'Newest records' })
      const undo = ar ? 'تراجع' : 'Undo'
      const undone = ar ? 'تم التراجع' : 'Undone'
      // Activate the service worker before History so disconnect won't reload
      // online and cache a new focused page just before the offline restart.
      await page.goto('/')
      await page.evaluate(async () => {
        await navigator.serviceWorker.ready
      })
      await page.goto(history)
      await expect(rows).toHaveCount(100)
      await expect(page.locator('html')).toHaveAttribute('data-full-notebook', 'cached', {
        timeout: 15000,
      })
      await expect(rows).toHaveCount(100)
      await expect(rows.first()).toContainText('Earlier correction')
      await expect(rows.last()).toContainText('Lesson 104.')
      await older.click()
      await expect(rows.first()).toContainText('Lesson 103.')
      await expect(rows.last()).toContainText('Lesson 4.')
      await expect(rows).toHaveCount(100)
      await expect(records).toBeFocused()
      await expect(page).toHaveURL(/historyEnd=105/)
      await expect(page).not.toHaveURL(/before=/)
      await older.scrollIntoViewIfNeeded()
      for (const button of [newest, older]) {
        await expect(button).toBeInViewport()
        await expect(button).toHaveAttribute('title', await button.innerText())
        expect((await button.boundingBox())?.height).toBeGreaterThanOrEqual(44)
      }
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
        true,
      )
      await info.attach('history-pages-' + language, {
        body: await page.screenshot({ scale: 'css' }),
        contentType: 'image/png',
      })
      const search = page.getByRole('searchbox', { name: ar ? 'ابحث عن طالب' : 'Find a student' })
      await search.fill('Rana')
      await expect(rows).toHaveCount(3)
      await expect(page).not.toHaveURL(/historyEnd=/)
      await expect(newest).toHaveCount(0)
      await search.clear()
      await expect(rows.first()).toContainText('Earlier correction')
      await older.click()
      const group = page.getByRole('combobox', { name: ar ? 'المجموعة' : 'Group', exact: true })
      await group.selectOption('الحلقة الأولى')
      await expect(rows).toHaveCount(3)
      await group.selectOption('')
      await expect(rows.last()).toContainText('Lesson 104.')

      await disconnect(page, 'signed-in')
      await page.reload()
      await expect(rows).toHaveCount(100)
      await older.click()
      await expect(rows.first()).toContainText('Lesson 103.')
      await older.click()
      await expect(rows).toHaveCount(5)
      await page.reload()
      await expect(rows).toHaveCount(5)
      await expect(older).toHaveCount(0)
      const original = rows.filter({ hasText: 'Review the last two pages' })
      await expect(original).toContainText(undone)
      await recordActions(original).click()
      await expect(original.getByRole('button', { name: undo, exact: true })).toHaveCount(0)
      await page.keyboard.press('Escape')
      await expect(recordActions(original)).toBeFocused()
      const target = rows.filter({ hasText: 'Lesson 3.' })
      await clickRecordAction(target, undo)
      await page.getByLabel(ar ? 'السبب' : 'Reason', { exact: true }).fill('Offline correction')
      await page.getByRole('button', { name: ar ? 'إضافة تصحيح' : 'Append correction' }).click()
      await expectQueued(page, 1)
      await expect(target).toContainText(undone)
      await expect(rows).toHaveCount(5)
      await newest.click()
      await expect(rows).toHaveCount(100)
      await expect(rows.first()).toContainText('Offline correction')
      await page.goto(history + '&student=' + students[0].studentId)
      await expect(rows).toHaveCount(3)
      await expect(rows.first()).toContainText('Earlier correction')
      await expect(original).toContainText(undone)
      expect(events).toHaveLength(205)
    },
  )

  test(
    `a local correction stays on its history page and student across restart in ${language}`,
    { tag: ['@offline', '@landscape'] },
    async ({ page }, info) => {
      const ar = language === 'ar'
      await page.addInitScript((locale) => {
        localStorage.setItem('halaqa-language-preference', locale)
        Object.defineProperty(navigator, 'connection', { value: { saveData: true } })
      }, language)
      const notebook = await mockSyntheticNotebook(page, { names: ['Rana', 'Lina'] })
      const { students, events } = notebook
      const other = makeEvent(notebook.teacher.name, {
        kind: 'note',
        date: '2025-11-18',
        studentId: students[1].studentId,
        tags: ['reading'],
        text: 'Follow up with Lina',
      })
      const first = events[1]
      const history = list + '&courseView=history&course=' + courseId
      const filtered = history + '&student=' + students[1].studentId
      await page.route('**/api/notebook*', async (route) => {
        const params = new URL(route.request().url()).searchParams
        if (params.get('focusView') !== 'history') return route.abort()
        const older = params.get('focusBefore') === '101'
        const student = params.get('focusStudent') === students[1].studentId
        await route.fulfill({
          json: {
            ...notebook,
            events: older || student ? [other] : events.slice(1),
            focus: {
              kind: 'history',
              nextBefore: older || student ? null : '101',
              reversedIds: older || student ? [other.id] : events.length > 2 ? [first.id] : [],
            },
          },
        })
      })
      const row = (text: string) => page.getByRole('listitem').filter({ hasText: text })
      const original = row('Review the last two pages')
      const previous = row('Follow up with Lina')
      const undone = ar ? 'تم التراجع' : 'Undone'
      const reason = ar ? 'تصحيح ملاحظة رنا' : 'Correct the note for Rana'
      const correction = page.getByText((ar ? 'تصحيح: ' : 'Correction: ') + reason, { exact: true })
      const older = page.getByRole('button', { name: ar ? 'سجلات أقدم' : 'Older records' })
      const newest = page.getByRole('button', { name: ar ? 'أحدث السجلات' : 'Newest records' })
      await page.goto(filtered)
      await expect(previous).toBeVisible()
      await page.goto(history)
      await older.click()
      await expect(previous).toContainText(undone)
      await newest.click()
      await expect(original).toBeVisible()
      await disconnect(page, 'signed-in')
      await clickRecordAction(original, ar ? 'تراجع' : 'Undo')
      await page.getByLabel(ar ? 'السبب' : 'Reason', { exact: true }).fill(reason)
      await page.getByRole('button', { name: ar ? 'إضافة تصحيح' : 'Append correction' }).click()
      await expect(correction).toBeVisible()
      await expectQueued(page, 1)
      await page.reload()
      await expect(correction).toBeVisible()
      await expect(original).toContainText(undone)
      await original.evaluate((row) => row.scrollIntoView({ block: 'center', behavior: 'instant' }))
      await expect(correction).toBeInViewport()
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
        true,
      )
      await info.attach('offline-history-' + language, {
        body: await page.screenshot({ scale: 'css' }),
        contentType: 'image/png',
      })
      await older.click()
      await expect(previous).toContainText(undone)
      await expect(correction).toHaveCount(0)
      await page.goto(filtered)
      await expect(previous).toBeVisible()
      await expect(correction).toHaveCount(0)
      await page.goto(history)
      await expect(correction).toBeVisible()
      expect(events).toHaveLength(2)
      await reconnect(page)
      await expect.poll(() => events.length).toBe(3)
      await page.reload()
      await expect(correction).toBeVisible()
      await older.click()
      await expect(previous).toContainText(undone)
      await expect(correction).toHaveCount(0)
      await newest.click()
      await expect(correction).toBeVisible()
      await expect(original).toContainText(undone)
      expect(events).toHaveLength(3)
    },
  )

  test(
    `an offline profile rename stays reviewable after a conflict in ${language}`,
    { tag: ['@offline', '@landscape'] },
    async ({ page }, info) => {
      const ar = language === 'ar'
      await page.addInitScript(
        (locale) => localStorage.setItem('halaqa-language-preference', locale),
        language,
      )
      await mockSyntheticNotebook(page, { role: 'teacher' })
      const field = page.getByLabel(ar ? 'الاسم' : 'Name', { exact: true })
      const proposed = ar ? 'المعلّم التجريبي' : 'Offline teacher'
      await page.goto('/?page=app&view=profile')
      await expect(field).toHaveValue('Synthetic User')
      await disconnect(page, 'signed-in')
      await page.reload()
      await expect(field).toHaveValue('Synthetic User')
      await field.fill(proposed)
      await page.getByRole('button', { name: ar ? 'حفظ التغييرات' : 'Save changes' }).click()
      await expect(
        page.getByText(ar ? /على هذا الجهاز بانتظار المزامنة/ : /Profile saved on this device/),
      ).toBeVisible()
      await page.reload()
      await expect(field).toHaveValue(proposed)
      let attempts = 0
      await page.route('**/api/me/profile', (route) => {
        attempts++
        expect(route.request().postDataJSON()).toEqual({
          name: proposed,
          previousName: 'Synthetic User',
        })
        return route.fulfill({ status: 409, json: { error: 'Conflict' } })
      })
      await reconnect(page)
      const review = page
        .getByRole('alert')
        .getByRole('button', { name: ar ? 'مراجعة التغييرات' : 'Review changes' })
      await expect(review).toBeVisible()
      await expect(field).toHaveValue('Synthetic User')
      await review.click()
      const local = page.getByRole('region', {
        name: ar ? 'تغييرات مساحة العمل' : 'Workspace changes',
      })
      await expect(local).toContainText(proposed)
      await expect(review).toHaveCount(0)
      await expect(
        page.getByText(ar ? '1 بحاجة إلى مراجعة' : '1 for review', { exact: true }),
      ).toBeVisible()
      await expect(page.getByRole('button', { name: ar ? 'مزامنة الآن' : 'Sync now' })).toHaveCount(
        0,
      )
      await expect(local).toContainText(ar ? 'تعارض — يلزم المراجعة' : 'Conflict — review required')
      const discard = local.getByRole('button', {
        name: ar ? 'تجاهل التغيير المحلي' : 'Discard local change',
      })
      await expect(discard).toBeVisible()
      expect((await discard.boundingBox())?.height).toBeGreaterThanOrEqual(44)
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1),
      ).toBe(true)
      await info.attach('profile-review-' + language, {
        body: await page.screenshot({ fullPage: true, animations: 'disabled', scale: 'css' }),
        contentType: 'image/png',
      })
      page.once('dialog', (dialog) => dialog.accept())
      await discard.click()
      await expect(local).toHaveCount(0)
      expect(attempts).toBe(1)
    },
  )
}
