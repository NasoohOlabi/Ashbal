import { expect, test, type Page } from '@playwright/test'
import { makeEvent } from '../shared/ledger'
import { disconnect, expectQueued, reconnect } from './offlineCheckpoint'
import {
  attendanceUrl,
  collectStartupErrors,
  verifyEntryDownload,
  verifyNotebookRecovery,
  verifyWorkspaceDownload,
} from './startupRecoveryJourney'
import { courseId, mockSyntheticNotebook } from './syntheticNotebook'
import { attendanceToday } from '../src/queryState'

async function countFullReads(page: Page) {
  // A full snapshot has a string key. The catalog and focused pages have
  // array keys. Count main-thread reads instead of racing a wall-clock limit.
  await page.addInitScript(() => {
    const get = IDBObjectStore.prototype.get
    IDBObjectStore.prototype.get = function (key) {
      if (this.name === 'snapshots' && typeof key === 'string') performance.mark('full-log')
      return get.call(this, key)
    }
  })
  return () => page.evaluate(() => performance.getEntriesByName('full-log').length)
}

test.describe('Interrupted scanner download', { tag: ['@offline', '@landscape'] }, () => {
  // On first use there is no installed worker to supply the missing module.
  test.use({ serviceWorkers: 'block' })
  for (const language of ['en', 'ar'] as const) {
    test(`a missing scanner leaves attendance and navigation usable in ${language}`, async ({
      page,
    }) => {
      const ar = language === 'ar'
      await mockSyntheticNotebook(page, { role: 'teacher' })
      await page.addInitScript(
        (lang) => localStorage.setItem('halaqa-language-preference', lang),
        language,
      )
      const errors = await collectStartupErrors(page)
      let attempts = 0
      await page.route('**/assets/QrScanner-*.js', (route) => {
        attempts++
        return route.abort('failed')
      })
      await page.goto(attendanceUrl)
      const student = page.getByRole('button', { name: 'Omar', exact: true })
      await expect(student).toBeVisible()
      expect(attempts).toBe(0)
      await page.getByRole('link', { name: 'QR', exact: true }).click()
      await expect(
        page.getByText(ar ? 'ماسح الحضور غير متاح حاليًا.' : 'The QR scanner is unavailable.'),
      ).toBeVisible()
      expect(attempts).toBeGreaterThan(0)
      await expect(
        page.getByRole('navigation', { name: ar ? 'التنقل الرئيسي' : 'Main navigation' }),
      ).toBeVisible()
      await page.getByRole('button', { name: ar ? 'الجلسة' : 'Session', exact: true }).click()
      await expect(student).toBeVisible()
      expect(errors).toEqual([])
    })
  }
})

test.describe('Local notebook recovery', { tag: '@offline' }, () => {
  test('teacher and student forms reopen offline without reading the full event log', async ({
    page,
  }) => {
    const { students } = await mockSyntheticNotebook(page)
    const student = {
      ...students[0],
      firstName: 'Nina',
      lastName: 'Student',
      name: 'Nina Student',
      teacherId: null,
    }
    await page.route('**/api/admin', (route) =>
      route.fulfill({ json: { accounts: [], teachers: [], students: [student] } }),
    )
    const edit = '/?page=app&view=edit-student&course=all&student=' + student.studentId
    const teachers = '/?page=app&view=settings&settingsSection=teachers'
    const course = page.getByRole('link', { name: 'Synthetic course', exact: true })
    const add = page.getByRole('button', { name: 'Add teacher', exact: true })
    await page.goto(edit)
    await expect(course).toBeVisible()
    await page.goto(teachers)
    await expect(add).toBeEnabled()
    await disconnect(page)
    const reads = await countFullReads(page)
    await page.reload()
    await add.click()
    await page.getByLabel('Name', { exact: true }).fill('Local teacher')
    expect.soft(await reads()).toBe(0)
    await page.goto(edit)
    await expect(course).toBeVisible()
    await page.getByLabel('First name', { exact: true }).fill('Local')
    await expect(page.getByRole('button', { name: 'Save student' })).toBeEnabled()
    expect(await reads()).toBe(0)
  })

  test('a large notebook restores offline in a worker and on browsers without workers', async ({
    page,
  }) => {
    const { events, teacher, enrollments } = await mockSyntheticNotebook(page, { role: 'teacher' })
    for (let i = 0; i < 8100; i++) events.push({ ...events[0], id: crypto.randomUUID() })
    events.push(
      makeEvent(teacher.name, {
        kind: 'attendance',
        studentId: enrollments[1].studentId,
        enrollmentId: enrollments[1].id,
        date: attendanceToday(),
        status: 'excused',
      }),
    )
    const finalMark = page
      .getByRole('row')
      .filter({ has: page.getByRole('button', { name: 'Omar', exact: true }) })
      .getByText('excused', { exact: true })
    await page.goto(attendanceUrl)
    await expect(finalMark).toBeVisible()
    await disconnect(page)
    const reads = await countFullReads(page)
    const workers: string[] = []
    page.on('worker', (worker) => workers.push(worker.url()))
    await page.reload()
    await expect(finalMark).toBeVisible()
    expect(workers.some((url) => url.includes('notebookSnapshot.worker'))).toBe(true)
    expect(await reads()).toBe(0)

    workers.length = 0
    const present = page.getByLabel('Attendance for أحمد').getByRole('button', { name: 'present' })
    await expect(present).toHaveAttribute('aria-pressed', 'true')
    await present.click()
    await expectQueued(page, 1)
    await expect(present).toHaveAttribute('aria-pressed', 'false')
    expect(workers.filter((url) => url.includes('notebookSnapshot.worker'))).toHaveLength(0)
    expect(await reads()).toBe(0)

    // Navigation has its own restore policy. Count only the note save.
    await page.getByRole('button', { name: 'Omar', exact: true }).click()
    await page.getByRole('button', { name: 'Add note', exact: true }).click()
    await page.getByLabel('Note', { exact: true }).fill('Offline practice')
    workers.length = 0
    const beforeNote = await reads()
    await page.getByRole('button', { name: 'Save note' }).click()
    await expect(page.getByRole('list', { name: 'Student notes' })).toContainText(
      'Offline practice',
    )
    await expectQueued(page, 2)
    expect(workers.filter((url) => url.includes('notebookSnapshot.worker'))).toHaveLength(0)
    expect(await reads()).toBe(beforeNote)

    await page.addInitScript(() => Object.defineProperty(window, 'Worker', { value: undefined }))
    await page.goto(attendanceUrl)
    await expect(finalMark).toBeVisible()
    await expect(present).toHaveAttribute('aria-pressed', 'false')
    await expectQueued(page, 2)
    expect(await reads()).toBe(1)
  })

  test('a failed last tap still publishes the earlier offline commit', async ({ page }) => {
    await mockSyntheticNotebook(page, { role: 'teacher', names: ['First', 'Second'] })
    await page.goto(attendanceUrl)
    const present = (name: string) =>
      page.getByLabel('Attendance for ' + name).getByRole('button', { name: 'present' })
    await expect(present('First')).toHaveAttribute('aria-pressed', 'true')
    await disconnect(page)
    // Installing the worker can reload the page. Wait for the restored
    // controls before the two synchronous taps and the injected failure.
    await expect(present('First')).toHaveAttribute('aria-pressed', 'true')
    await expect(present('Second')).toHaveAttribute('aria-pressed', 'false')
    await expect(present('First')).toBeEnabled()
    await expect(present('Second')).toBeEnabled()
    await page.evaluate(() => {
      const original = IDBDatabase.prototype.transaction
      let writes = 0
      IDBDatabase.prototype.transaction = function (stores, mode, options) {
        const tx = original.call(this, stores, mode, options)
        if (mode === 'readwrite' && tx.objectStoreNames.contains('pending') && ++writes === 2)
          queueMicrotask(() => tx.abort())
        return tx
      }
      for (const name of ['First', 'Second'])
        document
          .querySelector<HTMLButtonElement>(`[aria-label="Attendance for ${name}"] button`)!
          .click()
    })
    await expect(page.getByRole('alert').first()).toContainText('Could not save these changes')
    await expectQueued(page, 1)
    await expect(present('Second')).toHaveAttribute('aria-pressed', 'false')
    await expect(present('First')).toHaveAttribute('aria-pressed', 'false')
    await page.reload()
    await expect(present('First')).toHaveAttribute('aria-pressed', 'false')
    await expectQueued(page, 1)
  })

  test('a validated daily view cancels a stale full restore and reopens from disk', async ({
    page,
  }) => {
    const notebook = await mockSyntheticNotebook(page, { role: 'teacher' })
    for (let i = 0; i < 8100; i++)
      notebook.events.push({ ...notebook.events[0], id: crypto.randomUUID() })
    const student = page.getByRole('button', { name: 'Omar', exact: true })
    await page.goto(attendanceUrl)
    await expect(student).toBeVisible()
    await page.addInitScript(() => {
      const NativeWorker = window.Worker
      window.Worker = class extends NativeWorker {
        constructor(url: URL | string, options?: WorkerOptions) {
          super(url, options)
          if (!String(url).includes('notebookSnapshot.worker')) return
          // Hold a full restore indefinitely. A valid focused response
          // must stop it without falling back to a second full read.
          this.postMessage = () => {
            performance.mark('restore-started')
          }
          this.terminate = () => {
            performance.mark('restore-stopped')
            super.terminate()
          }
        }
      }
    })
    const reads = await countFullReads(page)
    let restored = false
    await page.route('**/api/notebook*', async (route) => {
      if (!new URL(route.request().url()).searchParams.has('focusView')) return route.abort()
      // Preparing the offline shell can reload again after the focused
      // page is cached. That navigation no longer starts a full worker.
      if (!restored) {
        await page.waitForFunction(() => performance.getEntriesByName('restore-started').length > 0)
        restored = true
      }
      await route.fulfill({
        json: { ...notebook, events: [], focus: { kind: 'session', recordedEnrollmentIds: [] } },
      })
    })
    await page.reload()
    await expect(student).toBeVisible()
    expect(await page.evaluate(() => performance.getEntriesByName('restore-stopped').length)).toBe(
      1,
    )
    expect(await reads()).toBe(0)
    await disconnect(page)
    await page.reload()
    await expect(student).toBeVisible()
    expect(await page.evaluate(() => performance.getEntriesByName('restore-started').length)).toBe(
      0,
    )
  })

  test('an interrupted pairing download keeps the station link private', async ({ page }) => {
    const setup = '123456789A'
    await page.route('**/assets/QrScanner-*.js', (route) => route.abort('failed'))
    await page.goto('/attendance-station#code=' + setup)
    await expect(page.getByRole('status')).toContainText('reopen the original station link')
    expect(new URL(page.url()).hash).toBe('')
    await expect(page.locator('body')).not.toContainText(setup)
    await expect(page.getByRole('button', { name: 'Try again' })).toHaveCount(0)
    await page.evaluate(() => window.dispatchEvent(new Event('online')))
    await expect(page.getByRole('status')).toContainText('original station link')
    expect(new URL(page.url()).hash).toBe('')
  })

  test('a prepared workspace can open before timers or session checks finish', async ({ page }) => {
    const { events, teacher, enrollments } = await mockSyntheticNotebook(page, { role: 'teacher' })
    // The last mark must survive a multi-batch restore with timers paused.
    for (let i = 0; i < 5000; i++) events.push({ ...events[0], id: crypto.randomUUID() })
    events.push(
      makeEvent(teacher.name, {
        kind: 'attendance',
        studentId: enrollments[1].studentId,
        enrollmentId: enrollments[1].id,
        date: attendanceToday(),
        status: 'excused',
      }),
    )
    await page.goto(attendanceUrl)
    const omar = page.getByRole('button', { name: 'Omar', exact: true })
    await expect(omar).toBeVisible()
    await expect
      .poll(() => page.evaluate(() => !!localStorage.getItem('halaqa-offline-access')))
      .toBe(true)
    const now = Date.now()
    await page.clock.install({ time: new Date(now) })
    await page.clock.pauseAt(new Date(now + 10000))
    await page.route('**/api/**', () => {})
    await page.reload()
    await expect(page.getByRole('navigation', { name: 'Main navigation' })).toBeVisible()
    await expect(omar).toBeVisible()
    const row = page.getByRole('row').filter({ has: omar })
    await expect(row.getByText('excused', { exact: true })).toBeVisible()
    await page.clock.resume()
  })

  for (const language of ['ar', 'en'] as const) {
    for (const entry of ['home', 'station'] as const) {
      test(`an interrupted ${entry} download keeps a way forward in ${language}`, async ({
        page,
      }, info) => {
        if (info.project.name === 'mobile') await page.setViewportSize({ width: 320, height: 640 })
        await verifyEntryDownload(page, info, language, entry)
      })
    }

    test(`an interrupted workspace download reopens the requested page in ${language}`, async ({
      page,
    }, info) => {
      if (info.project.name === 'mobile') await page.setViewportSize({ width: 320, height: 640 })
      await verifyWorkspaceDownload(page, info, language)
    })

    test(`keeps navigation during an unavailable first read in ${language}`, async ({
      page,
    }, info) => {
      if (info.project.name === 'mobile') await page.setViewportSize({ width: 320, height: 640 })
      await verifyNotebookRecovery(page, info, language)
    })

    test(`installed launch and staff deep links stay navigable without any saved records in ${language}`, async ({
      page,
    }) => {
      const { students } = await mockSyntheticNotebook(page, { seedDefaultCourse: false })
      const ar = language === 'ar'
      const errors = await collectStartupErrors(page)
      await page.addInitScript((lang) => {
        localStorage.setItem('halaqa-language-preference', lang)
        Object.defineProperty(navigator, 'standalone', { value: true })
        const observer = new MutationObserver(() => {
          if (
            /The request failed|تعذّر إكمال الطلب/.test(
              document.querySelector('.workspace-auth')?.textContent ?? '',
            )
          )
            performance.mark('blocking-request-error')
        })
        observer.observe(document, { childList: true, subtree: true })
      }, language)
      await page.route('**/api/notebook*', (route) => route.fulfill({ status: 503 }))
      await page.route('**/api/admin', (route) => route.fulfill({ status: 503 }))
      const main = page.getByRole('main')
      const nav = page.getByRole('navigation', { name: ar ? 'التنقل الرئيسي' : 'Main navigation' })
      const unavailable = ar ? 'هذا الجهاز' : 'this device'
      const administration = ar ? 'سجلات الإدارة' : 'administration records'
      const student = students[0].studentId
      const destinations = [
        ['', unavailable],
        ['&tab=attendance', unavailable],
        ['&tab=roster&course=all', unavailable],
        [`&tab=summary&course=${courseId}`, unavailable],
        [`&view=student&student=${student}`, unavailable],
        [`&view=memorization&student=${student}`, unavailable],
        ['&view=history', unavailable],
        ['&view=courses', unavailable],
        [`&view=courses&courseView=students&course=${courseId}`, unavailable],
        ['&view=points&pointsView=manual', unavailable],
        ['&view=points&pointsAction=add', unavailable],
        ['&view=qr-scanner', unavailable],
        ['&view=settings&settingsSection=hub', ar ? 'قائمة الدورات' : 'course list'],
        ['&view=settings&settingsSection=teachers', administration],
        ['&view=settings&settingsSection=students', administration],
        ['&view=changes', ar ? 'لا توجد تغييرات' : 'No changes waiting to sync'],
      ] as const
      for (const [view, message] of destinations) {
        await test.step(view || 'Installed app launch', async () => {
          await page.goto('/?page=app' + view)
          await expect(nav).toBeVisible()
          await expect(main).toContainText(message)
          await expect(main).not.toContainText('Omar')
          await expect(page.locator('.workspace-auth')).toHaveCount(0)
          expect(
            await page.evaluate(() => performance.getEntriesByName('blocking-request-error')),
          ).toEqual([])
          expect(
            await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1),
          ).toBe(true)
        })
      }
      expect(errors).toEqual([])
    })
  }

  test('a stalled attendance read does not hold up the student register', async ({ page }) => {
    await mockSyntheticNotebook(page)
    const hold = Promise.withResolvers<void>()
    await page.route('**/api/notebook?focusView=session&**', async (route) => {
      await hold.promise
      await route.fallback()
    })
    const loading = page.waitForRequest('**/api/notebook?focusView=session&**')
    try {
      await page.goto(attendanceUrl)
      await loading
      await page
        .getByRole('navigation', { name: 'Main navigation' })
        .getByRole('button', { name: 'Students' })
        .click()
      await expect(page.getByRole('main')).toContainText('Omar')
      await expect(page.getByRole('region', { name: 'Attendance list' })).toHaveCount(0)
    } finally {
      hold.resolve()
    }
    await expect(page).toHaveURL(/tab=roster/)
  })

  test('saved attendance stays reachable while another day is still loading', async ({ page }) => {
    await focusedNotebook(page)
    const student = page.getByRole('button', { name: 'Omar' })
    await page.goto(attendanceUrl)
    await expect(student).toBeVisible()
    const hold = Promise.withResolvers<void>()
    await page.route('**/api/notebook*', async (route) => {
      await hold.promise
      await route.fallback()
    })
    try {
      await page.goto(`${attendanceUrl}&date=2020-02-02`)
      const saved = page.getByRole('button', { name: /Saved attendance.*Synthetic course/ })
      await expect(saved).toBeVisible()
      await expect(student).toHaveCount(0)
      await saved.click()
      await expect(student).toBeVisible()
    } finally {
      hold.resolve()
    }
  })

  test('a malformed first response never presents an empty notebook and retries automatically', async ({
    page,
  }) => {
    await mockSyntheticNotebook(page)
    let malformed = true
    await page.route('**/api/notebook*', (route) =>
      malformed ? route.fulfill({ json: { events: [], students: 'invalid' } }) : route.fallback(),
    )
    await page.goto(attendanceUrl)
    const main = page.getByRole('main')
    await expect(main.getByRole('status')).toContainText('verify these records')
    await expect(page.getByRole('navigation', { name: 'Main navigation' })).toBeVisible()
    await expect(main.getByRole('region', { name: 'Attendance list' })).toHaveCount(0)
    malformed = false
    await expect(main.getByRole('button', { name: 'Omar' })).toBeEnabled({ timeout: 10000 })
    await expect(main.getByText(/verify these records/)).toHaveCount(0)
  })

  test('a slow first read still prepares the complete notebook when data saving is off', async ({
    page,
  }) => {
    const notebook = await mockSyntheticNotebook(page)
    const held = Promise.withResolvers<void>()
    const requested = Promise.withResolvers<void>()
    await page.route('**/api/notebook*', async (route) => {
      if (!new URL(route.request().url()).searchParams.has('focusView')) return route.fallback()
      requested.resolve()
      await held.promise
      await route.fulfill({
        json: { ...notebook, focus: { kind: 'session', recordedEnrollmentIds: [] } },
      })
    })
    await page.clock.install()
    await page.goto(attendanceUrl)
    await requested.promise
    await page.clock.fastForward(600)
    held.resolve()
    await expect(page.getByRole('button', { name: 'Omar' })).toBeVisible()
    await expect
      .poll(() => page.evaluate(() => !!localStorage.getItem('halaqa-offline-access')), {
        timeout: 10000,
      })
      .toBe(true)
    await disconnect(page)
    await page.goto(`/?page=app&tab=roster&course=${courseId}`)
    await expect(page.getByRole('main')).toContainText('Omar')
  })

  test('denied device storage leaves navigation and reconnect usable', async ({ page }) => {
    await mockSyntheticNotebook(page)
    await page.addInitScript(() => {
      const open = IDBFactory.prototype.open
      IDBFactory.prototype.open = function (name, version) {
        if (name === 'halaqa-offline-attendance' && !document.documentElement.dataset.storageReady)
          throw new DOMException('Storage denied', 'SecurityError')
        return open.call(this, name, version)
      }
    })
    await page.goto(attendanceUrl)
    const student = page.getByRole('button', { name: 'Omar' })
    await expect(student).toBeVisible()
    await disconnect(page, 'signed-in')
    await page.reload()
    await expect(page.getByRole('navigation', { name: 'Main navigation' })).toBeVisible()
    await expect(page.getByRole('main').getByRole('status')).toContainText('this device')
    await expect(student).toHaveCount(0)
    await page.goto('/?page=app&view=changes')
    const main = page.getByRole('main')
    await expect(main.getByRole('alert')).toContainText('read saved changes')
    await expect(main).not.toContainText('Loading records')
    await expect(main).not.toContainText('No changes waiting to sync')
    await page.evaluate(() => {
      document.documentElement.dataset.storageReady = '1'
    })
    await main.getByRole('button', { name: 'Try again', exact: true }).click()
    await expect(main).toContainText('No changes waiting to sync')
    await page.goto(attendanceUrl)
    await reconnect(page)
    await expect(student).toBeVisible()
  })

  test('restarting offline preserves the workspace across staff destinations', async ({ page }) => {
    const { students, teacher } = await mockSyntheticNotebook(page)
    const errors = await collectStartupErrors(page)
    await page.goto(attendanceUrl)
    await expect(page.getByRole('button', { name: 'Omar' })).toBeVisible()
    await disconnect(page)
    const main = page.getByRole('main')
    const destinations = [
      ['tab=dashboard', 'Take attendance'],
      ['tab=roster', 'Omar'],
      ['tab=summary', 'Omar'],
      [`view=student&student=${students[0].studentId}`, 'Review the last two pages'],
      ['view=history', 'Review the last two pages'],
      ['view=courses', 'Synthetic course'],
      ['view=changes', 'No changes waiting to sync'],
      ['view=points', 'Points'],
      ['view=settings&settingsSection=hub', 'Settings'],
      ['view=messages', 'Messages'],
      ['view=profile', 'Profile settings'],
      ['view=telegram', 'Connect to'],
      ['tab=attendance', 'Omar'],
    ] as const
    for (const [view, content] of destinations) {
      await test.step(view, async () => {
        await page.goto(`/?page=app&course=${courseId}&${view}`)
        await expect(page.getByRole('navigation', { name: 'Main navigation' })).toBeVisible()
        await expect(main).toContainText(content)
        if (view === 'view=profile') {
          await expect(main.getByLabel('Name', { exact: true })).toHaveValue(teacher.name)
          await expect(main.getByRole('button', { name: 'Save changes' })).toBeEnabled()
          await expect(main.getByLabel('Choose photo')).toHaveCount(0)
        }
        await expect(page.locator('.workspace-auth')).toHaveCount(0)
        await expect(main).not.toContainText('The request failed')
        expect(
          await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1),
        ).toBe(true)
      })
    }
    expect(errors).toEqual([])
  })

  test('the first editable attendance list waits for a complete notebook commit', async ({
    page,
  }) => {
    await mockSyntheticNotebook(page)
    await page.addInitScript(() => {
      const transaction = IDBDatabase.prototype.transaction
      IDBDatabase.prototype.transaction = function (stores, mode, options) {
        const tx = transaction.call(this, stores, mode, options)
        if (
          mode === 'readwrite' &&
          tx.objectStoreNames.contains('snapshots') &&
          tx.objectStoreNames.contains('rosters')
        ) {
          IDBDatabase.prototype.transaction = transaction
          // Keep the write transaction open until the test releases it.
          const store = tx.objectStore('rosters')
          let held = true
          const hold = () => {
            if (held) store.count().onsuccess = hold
          }
          window.addEventListener(
            'release-notebook',
            () => {
              held = false
            },
            { once: true },
          )
          performance.mark('saving-notebook')
          hold()
        }
        return tx
      }
    })
    await page.goto(attendanceUrl)
    const present = page
      .getByLabel('Attendance for Omar')
      .getByRole('button', { name: 'present', disabled: false })
    await page.waitForFunction(() => performance.getEntriesByName('saving-notebook').length > 0)
    await expect(page.getByRole('navigation', { name: 'Main navigation' })).toBeVisible()
    await expect(present).toHaveCount(0)
    await page.evaluate(() => window.dispatchEvent(new Event('release-notebook')))
    await expect(present).toBeEnabled()
  })

  test('a failed refresh shares a slow full notebook restore', async ({ page }) => {
    await mockSyntheticNotebook(page)
    await page.goto(attendanceUrl)
    await expect(page.getByRole('button', { name: 'Omar' })).toBeVisible()
    await disconnect(page)
    await page.addInitScript(() => {
      const get = IDBObjectStore.prototype.get
      IDBObjectStore.prototype.get = function (key) {
        if (this.name === 'snapshots' && typeof key === 'string') {
          performance.mark('full-read')
          // Model a large read completing after the network probe has failed.
          const tx = this.transaction
          tx.addEventListener('complete', (event) => {
            event.stopImmediatePropagation()
            window.setTimeout(() => tx.oncomplete?.call(tx, event), 250)
          })
        }
        return get.call(this, key)
      }
    })
    await page.reload()
    await expect(page.getByRole('button', { name: 'Omar' })).toBeVisible()
    const failed = page.waitForEvent('requestfailed', (request) =>
      request.url().includes('/api/notebook'),
    )
    await page.getByRole('button', { name: 'Try again', exact: true }).click()
    await failed
    await page.getByRole('searchbox', { name: 'Find a student' }).fill('Omar')
    await expect(page.getByRole('button', { name: 'Omar' })).toBeVisible()
    expect(await page.evaluate(() => performance.getEntriesByName('full-read').length)).toBe(1)
  })

  test('a confirmed access denial hides even a saved focused session', async ({ page }) => {
    await focusedNotebook(page)
    await page.goto(attendanceUrl)
    const student = page.getByRole('button', { name: 'Omar' })
    await expect(student).toBeVisible()
    await disconnect(page, 'signed-in')
    await page.reload()
    await expect(student).toBeVisible()
    await page.route('**/api/me', (route) => route.fulfill({ status: 403 }))
    await page.route('**/api/notebook*', (route) => route.fulfill({ status: 403 }))
    await reconnect(page)
    await expect(page.getByRole('button', { name: 'Switch account', exact: true })).toBeVisible()
    await expect(student).toHaveCount(0)
    await expect
      .poll(() => page.evaluate(() => localStorage.getItem('ashbal-local-grant')))
      .toBeNull()
    await disconnect(page, 'public')
    await page.reload()
    await expect(page.getByRole('alert')).toContainText('Could not check your session')
    await expect(page.getByRole('navigation', { name: 'Main navigation' })).toHaveCount(0)
    await expect(student).toHaveCount(0)
  })

  test('a saved global default opens while the notebook read is stalled', async ({ page }) => {
    const notebook = await mockSyntheticNotebook(page, { seedDefaultCourse: false })
    notebook.courses[0].globalDefault = true
    await page.route('**/api/notebook*', (route) => route.fulfill({ json: notebook }))
    await page.goto(attendanceUrl)
    await expect(page.getByRole('button', { name: 'Omar' })).toBeVisible()
    await expect
      .poll(() => page.evaluate(() => !!localStorage.getItem('halaqa-offline-access')))
      .toBe(true)
    const reading = Promise.withResolvers<void>()
    const hold = Promise.withResolvers<void>()
    await page.route('**/api/notebook*', async (route) => {
      reading.resolve()
      await hold.promise
      await route.fallback()
    })
    try {
      await page.goto('/?page=app&tab=attendance')
      await reading.promise
      await expect(page.getByRole('button', { name: 'Omar' })).toBeVisible()
      await expect(page.getByLabel('Change course')).toHaveAccessibleDescription('Synthetic course')
      await expect(page.getByText('Loading records…')).toHaveCount(0)
    } finally {
      hold.resolve()
    }
  })

  test('a focused session survives restart, retains offline marks and never substitutes another day', async ({
    page,
  }) => {
    const { events } = await focusedNotebook(page)
    const mark = page
      .getByLabel('Attendance for Omar')
      .getByRole('button', { name: 'present', exact: true })
    await page.goto(attendanceUrl)
    await expect(mark).toBeEnabled()
    await disconnect(page, 'signed-in')
    await page.reload()
    await expect(mark).toBeEnabled()
    await mark.click()
    await expectQueued(page, 1)
    await page.reload()
    await expect(mark).toHaveAttribute('aria-pressed', 'true')
    await page.goto(`${attendanceUrl}&date=2020-02-02`)
    await expect(page.getByRole('navigation', { name: 'Main navigation' })).toBeVisible()
    await expect(page.getByRole('main').getByRole('status')).toContainText('this device')
    await expect(mark).toHaveCount(0)
    await page.getByRole('button', { name: /Saved attendance.*Synthetic course/ }).click()
    await expect(mark).toHaveAttribute('aria-pressed', 'true')
    await page.goto(`${attendanceUrl}&date=2020-02-02`)
    await page.getByRole('button', { name: 'My changes', exact: true }).click()
    await expect(page.getByLabel('Pending changes')).toContainText('Omar')
    await page.goto(attendanceUrl)
    await expect(mark).toHaveAttribute('aria-pressed', 'true')
    await reconnect(page)
    await expect.poll(() => events.length).toBe(3)
    await expect(page.getByText('Offline', { exact: true })).toHaveCount(0)
    await expect(mark).toHaveAttribute('aria-pressed', 'true')
    await page.reload()
    await expect(mark).toHaveAttribute('aria-pressed', 'true')
    expect(events).toHaveLength(3)
  })

  test('moving on immediately keeps recent pages until a full notebook takes over', async ({
    page,
  }) => {
    await focusedNotebook(page)
    const roster = '/?page=app&tab=roster&course=all'
    const summary = `/?page=app&tab=summary&course=${courseId}`
    const count = page.getByRole('row', { name: /Omar/ }).locator('td[data-label="absent"]')
    const day = (n: number) => `${attendanceUrl}&date=2026-01-0${n}`
    const present = page.getByLabel('Attendance for Omar').getByRole('button', { name: 'present' })
    const savedPages = () =>
      page.evaluate(
        () =>
          new Promise<number>((resolve, reject) => {
            const opening = indexedDB.open('halaqa-offline-attendance')
            opening.onerror = () => reject(opening.error)
            opening.onsuccess = () => {
              const db = opening.result
              const keys = db.transaction('snapshots').objectStore('snapshots').getAllKeys()
              keys.onsuccess = () =>
                resolve(
                  keys.result.filter((key) => Array.isArray(key) && key[0] === 'views').length,
                )
              keys.onerror = () => reject(keys.error)
              db.close()
            }
          }),
      )
    await page.goto(roster)
    await expect(page.getByRole('main')).toContainText('Omar')
    await page.goto(summary)
    await expect(count).toHaveText('1')
    for (let n = 1; n <= 5; n++) {
      await page.goto(day(n))
      await expect(present).toBeEnabled()
    }
    // One small index and separate register, summary and four session pages.
    await expect.poll(savedPages).toBe(7)
    await disconnect(page, 'signed-in')
    await page.goto(summary)
    await expect(count).toHaveText('1')
    await page.goto(roster)
    await expect(page.getByRole('main')).toContainText('Omar')
    await page.goto(day(1))
    await expect(page.getByRole('main')).toContainText('this device')
    await expect(present).toHaveCount(0)
    await page.goto(day(2))
    await expect(present).toBeEnabled()
    await page.unroute('**/api/notebook*')
    await reconnect(page)
    // A full commit replaces every focused page with just the shared catalog.
    await expect.poll(savedPages).toBe(1)
    await disconnect(page)
    await page.goto(day(1))
    await expect(present).toBeEnabled()
  })

  test('a saved mark survives a failed follow-up read in the session and the summary', async ({
    page,
  }) => {
    const { events } = await focusedNotebook(page)
    const summary = `/?page=app&tab=summary&course=${courseId}`
    const present = page
      .getByLabel('Attendance for Omar')
      .getByRole('button', { name: 'present', exact: true })
    const count = page.getByRole('row', { name: /Omar/ }).locator('td[data-label="present"]')
    await page.route('**/api/notebook*', (route) =>
      events.length > 2 ? route.fulfill({ status: 503 }) : route.fallback(),
    )
    await page.goto(summary)
    await expect(count).toHaveText('0')
    await page.goto(attendanceUrl)
    await expect(present).toBeEnabled()
    await disconnect(page, 'signed-in')
    await present.click()
    await expectQueued(page, 1)
    await page.goto(summary)
    await expect(count).toHaveText('1')
    await page.goto(attendanceUrl)
    await expect(present).toHaveAttribute('aria-pressed', 'true')

    const lostRead = page.waitForResponse(
      (response) => response.url().includes('/api/notebook') && response.status() === 503,
    )
    await reconnect(page)
    await lostRead
    await expect(present).toHaveAttribute('aria-pressed', 'true')
    await disconnect(page, 'signed-in')
    await page.reload()
    await expect(present).toHaveAttribute('aria-pressed', 'true')
    await page.goto(summary)
    await expect(count).toHaveText('1')
    await page.goto('/?page=app&view=changes')
    await expect(page.getByRole('main')).toContainText('No changes waiting to sync')
    expect(events).toHaveLength(3)
  })

  for (const personal of [true, false]) {
    test(`an implicit link restores the saved ${personal ? 'personal' : 'global'} course on a large notebook`, async ({
      page,
    }) => {
      const { courses } = await focusedNotebook(page, personal)
      courses[0].globalDefault = !personal
      await page.goto(attendanceUrl)
      const present = page
        .getByLabel('Attendance for أحمد')
        .getByRole('button', { name: 'present', exact: true })
      await expect(present).toHaveAttribute('aria-pressed', 'true')
      await page.goto(`/?page=app&tab=roster&course=${courseId}`)
      await expect(page.getByRole('main')).toContainText('Omar')
      await disconnect(page, 'signed-in')
      await page.goto('/?page=app&tab=attendance')
      await expect(present).toHaveAttribute('aria-pressed', 'true')
      await expect(page).toHaveURL(new RegExp(`course=${courseId}`))
      await page.goto('/?page=app&tab=roster')
      await expect(page.getByRole('main')).toContainText('Omar')
      await page.goto('/?page=app&tab=attendance&course=none')
      await expect(page.getByRole('main').getByRole('status')).toContainText('this device')
      await expect(present).toHaveCount(0)
    })
  }

  test('a pending mark appears only in the matching newest history on this device', async ({
    page,
  }) => {
    const { students, events } = await focusedNotebook(page)
    const newest = `/?page=app&view=courses&courseView=history&course=${courseId}`
    const otherStudent = newest + '&student=' + students[0].studentId
    const older = newest + '&before=101'
    const note = page.getByRole('listitem').filter({ hasText: 'Review the last two pages' })
    const pending = page.getByRole('listitem').filter({ hasText: 'Omar · ' })
    for (const url of [newest, otherStudent, older]) {
      await page.goto(url)
      await expect(note).toBeVisible()
      await expect(pending).toHaveCount(0)
    }
    await page.goto(attendanceUrl)
    const present = page
      .getByLabel('Attendance for Omar')
      .getByRole('button', { name: 'present', exact: true })
    await expect(present).toBeEnabled()
    await disconnect(page, 'signed-in')
    await present.click()
    await expectQueued(page, 1)
    await page.goto(newest)
    await expect(pending).toContainText('present')
    for (const url of [otherStudent, older]) {
      await page.goto(url)
      await expect(note).toBeVisible()
      await expect(pending).toHaveCount(0)
    }
    await page.goto(newest)
    await expect(pending).toContainText('present')
    expect(events).toHaveLength(2)
    await reconnect(page)
    await expect.poll(() => events.length).toBe(3)
    await page.reload()
    await expect(pending).toHaveCount(1)
  })

  test('focused roster, student, history and catalog reopen only at their saved scopes', async ({
    page,
  }) => {
    const { students } = await focusedNotebook(page)
    const roster = `/?page=app&tab=roster&course=${courseId}`
    const student = `/?page=app&view=student&student=${students[0].studentId}`
    const history = '/?page=app&view=history'
    const note = 'Review the last two pages together next session.'
    for (const offline of [false, true]) {
      if (offline) await disconnect(page, 'signed-in')
      await page.goto(roster)
      await expect(page.getByRole('main')).toContainText('Omar')
      await page.goto(student)
      await expect(page.getByRole('main')).toContainText(note)
      await page.goto(history)
      await expect(page.getByRole('main')).toContainText(note)
      await page.goto('/?page=app&view=courses')
      await expect(page.getByRole('row').filter({ hasText: 'Synthetic course' })).toBeVisible()
    }
    await page.goto(`/?page=app&view=student&student=${students[1].studentId}`)
    await expect(page.getByRole('main').getByRole('status')).toContainText('this device')
    await expect(page.getByText(note)).toHaveCount(0)
    await page.goto(`${history}&before=101`)
    await expect(page.getByRole('main').getByRole('status')).toContainText('this device')
    await expect(page.getByText(note)).toHaveCount(0)
  })
})

async function focusedNotebook(page: Page, seedDefaultCourse = true) {
  const notebook = await mockSyntheticNotebook(page, { seedDefaultCourse })
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'connection', { value: { saveData: true } })
  })
  await page.route('**/api/notebook*', async (route) => {
    const params = new URL(route.request().url()).searchParams
    const kind = params.get('focusView')
    const summary = {
      dates: [attendanceToday()],
      students: notebook.students.map(({ studentId }) => studentId),
      enrollments: notebook.enrollments.map(({ id }) => id),
      marks: [[0, 0, [0]]],
      notes: [[0, 1]],
    }
    const focus =
      kind === 'session'
        ? { kind, recordedEnrollmentIds: [notebook.enrollments[0].id] }
        : kind === 'history'
          ? { kind, nextBefore: null, reversedIds: [] }
          : kind === 'summary' || kind === 'register'
            ? { kind, summary }
            : { kind }
    const events =
      kind === 'summary' || kind === 'register' || kind === 'catalog'
        ? []
        : kind === 'session'
          ? notebook.events.filter(({ payload }) => payload.kind === 'attendance')
          : notebook.events
    await route.fulfill({ json: { ...notebook, events, focus } })
  })
  return notebook
}

for (const language of ['en', 'ar'] as const) {
  test(
    `legacy teacher roster links show a cached course during a stalled read in ${language}`,
    { tag: ['@landscape', '@offline'] },
    async ({ page }, info) => {
      const notebook = await mockSyntheticNotebook(page, {
        role: 'teacher',
        seedDefaultCourse: false,
      })
      await page.addInitScript(
        (lang) => localStorage.setItem('halaqa-language-preference', lang),
        language,
      )
      await page.route('**/api/notebook*', (route) => route.fulfill({ json: notebook }))
      await page.goto(attendanceUrl)
      await expect(page.getByRole('button', { name: 'Omar' })).toBeVisible()
      await expect
        .poll(() => page.evaluate(() => !!localStorage.getItem('halaqa-offline-access')))
        .toBe(true)
      await page.route('**/api/notebook*', () => {})
      await page.goto('/?page=app&tab=roster&course=all')
      const search = page.getByRole('searchbox', {
        name: language === 'ar' ? 'ابحث عن طالب' : 'Find a student',
      })
      await expect(search).toBeVisible()
      await expect(page.locator('.workspace-course-name')).toHaveText('Synthetic course')
      await info.attach('cached-roster-' + language, {
        body: await page.screenshot({
          scale: 'css',
          path: info.outputPath('cached-roster-' + language + '.png'),
        }),
        contentType: 'image/png',
      })
      await search.fill('Omar')
      await expect(page.getByText('Omar', { exact: true }).first()).toBeVisible()
    },
  )
}
