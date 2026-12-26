import { expect, test } from '@playwright/test'
import { offlineAttendanceSyncSchema } from '../shared/offlineAttendance'
import { disconnect, expectQueued, prepareOfflineShell, reconnect } from './offlineCheckpoint'
import { mockSyntheticNotebook } from './syntheticNotebook'

for (const language of ['en', 'ar']) {
  test(
    `a late account refresh keeps account creation locked offline in ${language}`,
    { tag: ['@offline', '@landscape'] },
    async ({ page }, testInfo) => {
      const { teacher } = await mockSyntheticNotebook(page)
      await page.addInitScript(
        (lang) => localStorage.setItem('halaqa-language-preference', lang),
        language,
      )
      await page.goto('/?page=app&view=settings&settingsSection=teachers')
      await prepareOfflineShell(page)
      const create = page.getByRole('button', {
        name: language === 'ar' ? 'إنشاء حسابات' : 'Create accounts',
        exact: true,
      })
      await expect(create).toBeEnabled()
      const started = Promise.withResolvers<void>()
      const release = Promise.withResolvers<void>()
      const name = 'Rechecked administrator'
      await page.route(
        '**/api/me',
        async (route) => {
          started.resolve()
          await release.promise
          await route.fulfill({ json: { account: { ...teacher, name } } })
        },
        { times: 1 },
      )
      try {
        await page.evaluate(() => window.dispatchEvent(new Event('focus')))
        await started.promise
        await disconnect(page, 'signed-in')
        await expect(create).toBeDisabled()
      } finally {
        release.resolve()
      }
      // Wait until the app has applied the reply, not just received its bytes.
      await expect
        .poll(() => page.evaluate(() => localStorage.getItem('ashbal-local-grant')))
        .toContain(name)
      await expect(create).toBeDisabled()
      await expect(
        page
          .getByText(language === 'ar' ? /لحفظ تغييرات الإدارة/ : /save administration changes/)
          .first(),
      ).toBeVisible()
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1),
      ).toBe(true)
      await testInfo.attach('Account access while offline', {
        body: await page.screenshot(),
        contentType: 'image/png',
      })
      await reconnect(page)
      await expect(create).toBeEnabled()
    },
  )
}

test(
  'attendance sync sends another edit while a post-save read is slow',
  { tag: '@offline' },
  async ({ page }) => {
    await mockSyntheticNotebook(page, { names: ['First student', 'Second student'] })
    await page.goto('/?page=app&tab=attendance')
    const first = page.getByRole('group', { name: 'Attendance for First student' })
    const second = page.getByRole('group', { name: 'Attendance for Second student' })
    await expect(first).toBeVisible()

    const read = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    let writes = 0
    await page.route('**/api/attendance/sync', (route) => {
      writes += 1
      return route.fallback()
    })
    await page.route('**/api/notebook', async (route) => {
      if (writes > 0) {
        read.resolve()
        await release.promise
      }
      return route.fallback()
    })

    try {
      await first.getByRole('button', { name: 'present' }).click()
      await read.promise
      const toast = page.locator('[data-workspace-toast][data-kind="success"]:visible')
      await expect(toast).toHaveCount(0)
      const secondSave = page.waitForResponse('**/api/attendance/sync', { timeout: 3_000 })
      await second.getByRole('button', { name: 'present' }).click()
      expect((await secondSave).ok()).toBe(true)
      expect(writes).toBe(2)
      await expect(toast).toHaveText('Changes saved.')
    } finally {
      release.resolve()
    }

    await page.reload()
    await expect(first.getByRole('button', { name: 'present' })).toHaveAttribute(
      'aria-pressed',
      'false',
    )
    await expect(second.getByRole('button', { name: 'present' })).toHaveAttribute(
      'aria-pressed',
      'true',
    )
  },
)

test(
  'administrator reconnects and syncs attendance from Settings',
  { tag: '@offline' },
  async ({ context, page }) => {
    await mockSyntheticNotebook(page)
    let connected = true
    await page.route('**/api/**', (route) =>
      connected ? route.fallback() : route.abort('internetdisconnected'),
    )
    let notebookReads = 0
    page.on('request', (request) => {
      if (request.url().endsWith('/api/notebook')) notebookReads++
    })
    await page.goto('/?page=app&view=settings&settingsSection=students')
    await expect(page.getByRole('heading', { name: 'Students', exact: true })).toBeVisible()
    expect(notebookReads).toBe(0)
    await page
      .getByRole('navigation', { name: 'Main navigation' })
      .getByRole('button', { name: 'Attendance', exact: true })
      .click()
    const attendance = page.getByRole('group', { name: / Omar$/ })
    await expect(attendance).toBeVisible()
    await expect
      .poll(() => page.evaluate(() => Boolean(localStorage.getItem('halaqa-offline-access'))))
      .toBe(true)

    connected = false
    await context.setOffline(true)
    await expect(page.getByText('Offline', { exact: true })).toBeVisible()
    await attendance.getByRole('button', { name: 'present', exact: true }).click()
    await expect(page.getByText('Offline · 1 pending changes', { exact: true })).toBeVisible()
    await page
      .getByRole('navigation', { name: 'Main navigation' })
      .getByRole('button', { name: 'Settings', exact: true })
      .click()
    const settings = page.getByRole('heading', { name: 'Settings', exact: true })
    await expect(page).toHaveURL(/settingsSection=hub/)
    await expect(settings).toBeVisible()
    const warning = page.locator('[data-workspace-toast][data-kind="warning"]:visible')
    await expect(warning).toContainText(
      'Connect to the Al-Bouti Mosque Youth Course to save administration changes.',
    )
    await expect(
      page
        .locator('main')
        .getByText('Connect to the Al-Bouti Mosque Youth Course to save administration changes.'),
    ).toHaveCount(0)
    await page.getByRole('button', { name: 'Profile', exact: true }).click()
    await page.getByRole('button', { name: 'My changes', exact: true }).click()
    await expect(page.getByRole('heading', { name: 'My changes', exact: true })).toBeVisible()
    await expect(page.getByText('Omar', { exact: true })).toBeVisible()
    await page.getByRole('button', { name: 'Back', exact: true }).click()
    await expect(settings).toBeVisible()

    const delivery = Promise.withResolvers<void>()
    await page.route('**/api/attendance/sync', async (route) => {
      await delivery.promise
      return route.fallback()
    })
    const synced = page.waitForResponse(
      (response) => response.url().endsWith('/api/attendance/sync') && response.ok(),
    )
    const waiting = warning.filter({ hasText: 'Saved on this device. Waiting to sync.' })
    try {
      connected = true
      await context.setOffline(false)
      await expect(waiting).toBeVisible()
      await expect(settings).toBeVisible()
      await waiting.getByRole('button', { name: 'My changes', exact: true }).click()
      await expect(page.getByRole('heading', { name: 'My changes', exact: true })).toBeVisible()
      await page.getByRole('button', { name: 'Back', exact: true }).click()
    } finally {
      delivery.resolve()
    }
    await synced
    await expect(waiting).toHaveCount(0)
    await expect(page.locator('[data-workspace-toast][data-kind="success"]:visible')).toHaveText(
      'Changes saved.',
    )
    await expect(settings).toBeVisible()
    await page
      .getByRole('navigation', { name: 'Main navigation' })
      .getByRole('button', { name: 'Attendance', exact: true })
      .click()
    await expect(attendance.getByRole('button', { name: 'present', exact: true })).toHaveAttribute(
      'aria-pressed',
      'true',
    )
  },
)

for (const language of ['en', 'ar']) {
  test(
    `reconnect commits mixed attendance results together in ${language}`,
    { tag: ['@offline', '@landscape'] },
    async ({ page }) => {
      const names = ['First student', 'Second student', 'Third student']
      const { teacher } = await mockSyntheticNotebook(page, { names })
      await page.addInitScript(
        (lang) => localStorage.setItem('halaqa-language-preference', lang),
        language,
      )
      await page.goto('/?page=app&tab=attendance')
      await disconnect(page)
      const mark = (name: string) =>
        page
          .getByRole('group', {
            name: (language === 'ar' ? 'الحضور للطالب ' : 'Attendance for ') + name,
          })
          .getByRole('button', { name: language === 'ar' ? 'حاضر' : 'present', exact: true })
      for (const name of names) await mark(name).click()
      await mark(names[1]).click()
      await expectQueued(page, 4)

      const confirmedId = crypto.randomUUID()
      const posted: string[][] = []
      const followUp = Promise.withResolvers<void>()
      const release = Promise.withResolvers<void>()
      await page.route('**/api/attendance/sync', async (route) => {
        const { records } = offlineAttendanceSyncSchema.parse(route.request().postDataJSON())
        posted.push(records.map(({ event }) => event.id))
        if (posted.length > 1) {
          followUp.resolve()
          await release.promise
          return route.fallback()
        }
        const [clear, unchanged, conflict] = records
        return route.fulfill({
          json: {
            outcomes: [
              {
                id: clear.event.id,
                kind: 'saved',
                current: { eventId: clear.event.id, status: null },
              },
              {
                id: unchanged.event.id,
                kind: 'unchanged',
                current: { eventId: confirmedId, status: 'present' },
              },
              { id: conflict.event.id, kind: 'conflict', current: null },
            ],
          },
        })
      })
      await page.evaluate(() => {
        let changes = 0
        window.addEventListener('halaqa-offline-queue-change', () => {
          document.body.dataset.queueChanges = String(++changes)
        })
      })
      try {
        await reconnect(page)
        await followUp.promise
        await expect(page.locator('body')).toHaveAttribute('data-queue-changes', '1')
        const queued = await page.evaluate(
          (userId) =>
            new Promise<unknown>((resolve, reject) => {
              const open = indexedDB.open('halaqa-offline-attendance')
              open.onerror = () => reject(open.error)
              open.onsuccess = () => {
                const db = open.result
                const get = db.transaction('pending').objectStore('pending').get(userId)
                get.onsuccess = () => resolve(get.result)
                get.onerror = () => reject(get.error)
                db.close()
              }
            }),
          teacher.id,
        )
        expect(queued).toMatchObject([
          { event: { id: posted[0][2] }, outcome: { kind: 'conflict' } },
          { event: { id: posted[1][0] }, expectedEventId: confirmedId, outcome: null },
        ])
      } finally {
        release.resolve()
      }
    },
  )
}
