import { expect, test, type Page } from '@playwright/test'
import { button, issuer, pairDevice, peerLayout, peerUrl, showNetwork } from './peerJourney'
import { mockSyntheticNotebook } from './syntheticNotebook'

// Pairing material is ephemeral. Keep it out of Playwright traces and reports.
test.use({ trace: 'off', screenshot: 'off' })

for (const language of ['en', 'ar'] as const) {
  test(
    'local network opens with cached authorization in ' + language,
    { tag: '@offline' },
    async ({ page, isMobile }, info) => {
      if (isMobile) await page.setViewportSize({ width: 320, height: 640 })
      await peerLayout(page, info, language)
    },
  )
}

async function disconnect(page: Page) {
  // Keep the LAN interface available for Chromium ICE. Block the server.
  await page.route('**/*', (route) => route.abort('internetdisconnected'))
  await page.evaluate(() => {
    Object.defineProperty(navigator, 'onLine', { configurable: true, value: false })
    window.dispatchEvent(new Event('offline'))
  })
}

test(
  'local network learns a staff revocation from the only browser back online',
  { tag: '@offline' },
  async ({ page: host, browser, baseURL }) => {
    test.setTimeout(60_000)
    let active = true
    const authorize = issuer(() => active)
    const teacher = await browser.newPage({ baseURL })
    const reader = await browser.newPage({ baseURL })
    try {
      const roster = await mockSyntheticNotebook(host, { names: ['Emil', 'Omar'] })
      const writer = await mockSyntheticNotebook(teacher, {
        sharedRoster: roster,
        role: 'teacher',
        userId: crypto.randomUUID(),
      })
      await mockSyntheticNotebook(reader, { sharedRoster: roster, userId: crypto.randomUUID() })
      await Promise.all(
        [host, teacher, reader].map(async (page) => {
          await page.context().grantPermissions(['camera'])
          await page.addInitScript(() => localStorage.setItem('halaqa-language-preference', 'en'))
          await authorize(page, page === teacher ? 'teacher' : 'administrator')
          await page.goto(peerUrl)
          await page.evaluate(() => navigator.serviceWorker.ready)
          await showNetwork(page)
          await button(page, page === host ? 'Host network' : 'Join network').click()
          await expect(
            button(page, page === host ? 'Add device' : 'Show pairing text'),
          ).toBeVisible()
          await disconnect(page)
          await page.clock.setFixedTime(new Date(Date.now() + 2 * 86_400_000))
        }),
      )
      await pairDevice(host, teacher)
      await button(teacher, 'Close network panel').click()
      await teacher
        .getByRole('group', { name: 'Attendance for Omar' })
        .getByRole('button', { name: /present/i })
        .click()
      await button(teacher, 'Record for this date').click()
      await expect(host.getByRole('dialog').getByText('Omar', { exact: true })).toBeVisible()
      await pairDevice(host, reader)
      await expect(reader.getByRole('dialog').getByText('Omar', { exact: true })).toBeVisible()
      active = false
      await reader.unroute('**/*')
      await reader.evaluate(() => {
        Object.defineProperty(navigator, 'onLine', { configurable: true, value: true })
        window.dispatchEvent(new Event('online'))
      })
      for (const page of [reader, host]) {
        await expect(page.getByText('No incoming changes yet.')).toBeVisible()
        await expect(page.getByRole('dialog').getByText('Connected', { exact: true })).toHaveCount(
          1,
        )
      }
      await expect(button(teacher, 'Local network')).not.toHaveAttribute(
        'aria-description',
        /Connected devices/,
      )
      expect(writer.events).toHaveLength(2)
      expect(roster.events).toHaveLength(2)
    } finally {
      await teacher.close()
      await reader.close()
    }
  },
)

test(
  'local network relays pending notebook changes without writing another device’s queue',
  { tag: '@offline' },
  async ({ page: host, browser, baseURL }) => {
    test.setTimeout(90000)
    const authorize = issuer()
    const author = await browser.newPage({ baseURL })
    const reader = await browser.newPage({ baseURL })
    try {
      const roster = await mockSyntheticNotebook(host, { names: ['Emil', 'Omar'] })
      const writer = await mockSyntheticNotebook(author, {
        role: 'teacher',
        userId: crypto.randomUUID(),
        sharedRoster: roster,
      })
      const other = await mockSyntheticNotebook(reader, {
        userId: crypto.randomUUID(),
        sharedRoster: roster,
      })
      await Promise.all(
        [host, author, reader].map(async (page) => {
          await page.context().grantPermissions(['camera'])
          await page.addInitScript(() => localStorage.setItem('halaqa-language-preference', 'en'))
          await authorize(page, page === author ? 'teacher' : 'administrator')
          await page.goto(peerUrl)
          await page.evaluate(() => navigator.serviceWorker.ready)
          await showNetwork(page)
          await button(page, page === host ? 'Host network' : 'Join network').click()
          await expect(
            button(page, page === host ? 'Add device' : 'Show pairing text'),
          ).toBeVisible()
          await disconnect(page)
        }),
      )
      await pairDevice(host, author)
      await button(author, 'Close network panel').click()
      const mark = (page: Page) =>
        page
          .getByRole('group', { name: 'Attendance for Omar' })
          .getByRole('button', { name: /present/i })
      await mark(author).click()
      await button(author, 'Record for this date').click()
      await expect(host.getByRole('dialog').getByText('Omar', { exact: true })).toBeVisible()
      // A later peer receives the original signed edit through the coordinator.
      await pairDevice(host, reader)
      await expect(reader.getByRole('dialog').getByText('Omar', { exact: true })).toBeVisible()
      await button(reader, 'Close network panel').click()
      await expect(reader.getByText(/Pending on peer/)).toBeVisible()
      await expect(mark(reader)).toHaveAttribute('aria-pressed', 'false')
      await button(author, 'Omar').click()
      await button(author, 'Add note').click()
      const note = 'Shared revision ' + 'مراجعة '.repeat(400)
      await author.getByRole('textbox', { name: 'Note', exact: true }).fill(note)
      await button(author, 'Save note').click()
      await expect(host.getByRole('dialog').getByText(/Shared revision/)).toBeVisible()
      await showNetwork(reader)
      await expect(reader.getByRole('dialog').getByText(/Shared revision/)).toBeVisible()
      expect(roster.events).toHaveLength(2)
      expect(other.events).toHaveLength(2)
      expect(writer.events).toHaveLength(2)
      // Re-pair offline. Signed backlog and local copies must collapse to one row.
      await button(reader, 'Leave network').click()
      await button(reader, 'Join network').click()
      await expect(reader.getByRole('dialog').getByText(/Shared revision/)).toHaveCount(1)
      await pairDevice(host, reader)
      await expect(reader.getByRole('dialog').getByText(/Shared revision/)).toHaveCount(1)
      await author.unroute('**/*')
      await author.evaluate(() => {
        Object.defineProperty(navigator, 'onLine', { configurable: true, value: true })
        window.dispatchEvent(new Event('online'))
      })
      await expect.poll(() => writer.events.length, { timeout: 20000 }).toBe(4)
      for (const page of [host, reader]) {
        await expect(page.getByText('No incoming changes yet.')).toBeVisible()
      }
      await disconnect(author)
      await author.getByRole('button', { name: /^Edit (student|phone)$/ }).click()
      await author.getByRole('textbox', { name: 'First name', exact: true }).fill('Omar')
      await author.getByRole('textbox', { name: 'Last name', exact: true }).fill('Example')
      await author
        .getByRole('textbox', { name: 'Location', exact: true })
        .fill('Synthetic location')
      await button(author, 'Save').click()
      await expect(reader.getByRole('dialog').getByText('Synthetic location')).toBeVisible()
      // Seed a durable admin grade operation without entering course administration.
      await host.evaluate(async (id) => {
        const { userId, generation, account } = JSON.parse(
          localStorage.getItem('ashbal-local-grant')!,
        )
        await new Promise<void>((resolve, reject) => {
          const opening = indexedDB.open('ashbal-grade-sync', 1)
          opening.onerror = () => reject(opening.error)
          opening.onsuccess = () => {
            const db = opening.result
            const tx = db.transaction('grades', 'readwrite')
            tx.onabort = () => reject(tx.error)
            tx.oncomplete = () => {
              db.close()
              resolve()
            }
            tx.objectStore('grades').add(
              {
                label: 'Omar',
                outcome: null,
                operation: {
                  id,
                  kind: 'grade-edit',
                  requestId: crypto.randomUUID(),
                  grant: { id: account.id, expiresAt: null },
                  fields: { notes: { previous: '', next: 'Private grade remark' } },
                },
              },
              [userId, generation, id],
            )
          }
        })
        window.dispatchEvent(new Event('ashbal-grade-queue-change'))
      }, roster.enrollments[1].id)
      await expect(reader.getByRole('dialog').getByText('Private grade remark')).toBeVisible()
      await showNetwork(author)
      await expect(author.getByText('Private grade remark')).toHaveCount(0)
      await reader.unroute('**/*')
      await reader.route('**/peers/authorize', (route) => route.fulfill({ status: 403 }))
      await reader.evaluate(() => {
        Object.defineProperty(navigator, 'onLine', { configurable: true, value: true })
        window.dispatchEvent(new Event('online'))
      })
      await expect(reader.getByRole('dialog').getByRole('alert')).toContainText('denied')
      await expect(reader.getByText('Private grade remark')).toHaveCount(0)
      await expect(host.getByRole('dialog').getByText('Synthetic location')).toBeVisible()
      expect(roster.events).toHaveLength(2)
      expect(other.events).toHaveLength(2)
    } finally {
      await Promise.all([reader.close(), author.close()])
    }
  },
)
