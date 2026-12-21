import { expect, test, type Page } from '@playwright/test'
import { startDeploymentFixture } from './deploymentFixture'
import { mockSiteMessages } from './siteMessagesFixture'
import { courseId } from './syntheticNotebook'

const directory = process.env.ASHBAL_DEPLOYMENT_BUILD ?? 'dist'
const activationTimeout = 40_000

for (const language of ['en', 'ar'] as const) {
  test(
    `section switches discover a deployment without reconnecting in ${language}`,
    { tag: '@landscape' },
    async ({ page }) => {
      test.setTimeout(60_000)
      const fixture = await startDeploymentFixture(directory)
      try {
        await mockSiteMessages(page, language)
        await page.goto(fixture.origin + '/?page=app')
        const attendance = page.getByRole('button', {
          name: language === 'ar' ? 'الحضور' : 'Attendance',
          exact: true,
        })
        const dashboard = page.getByRole('button', {
          name: language === 'ar' ? 'الرئيسية' : 'Dashboard',
          exact: true,
        })
        await expect(attendance).toBeVisible()
        await page.waitForFunction(
          async () => (await navigator.serviceWorker.ready).active?.state === 'activated',
        )
        await expect.poll(() => fixture.connections).toBeGreaterThan(0)
        const connections = fixture.connections
        await page.evaluate(() => {
          navigator.serviceWorker.addEventListener('message', (event) => {
            if (event.data?.type === 'ashbal-pwa-update-ready')
              document.documentElement.dataset.readyUpdate = 'yes'
          })
        })
        fixture.deploy({ disconnect: false })
        await attendance.click()
        const html = page.locator('html')
        await expect(html).toHaveAttribute('data-ready-update', 'yes', {
          timeout: activationTimeout,
        })
        await expect(html).toHaveAttribute('data-deployment-asset-version', 'one')
        expect(fixture.connections).toBe(connections)
        await dashboard.click()
        await expect(html).toHaveAttribute('data-deployment-asset-version', 'two')
        await expect(dashboard).toHaveAttribute('aria-current', 'page')
      } finally {
        await fixture.close()
      }
    },
  )
}

test(
  'warm workspace applies a ready deployment exactly once on a safe tab switch',
  { tag: '@offline' },
  async ({ page, isMobile }) => {
    test.setTimeout(60_000)
    const fixture = await startDeploymentFixture(directory)
    try {
      await mockSiteMessages(page, 'en')
      await page.goto(fixture.origin + '/?page=app')
      const attendance = page.getByRole('button', { name: 'Attendance', exact: true })
      const dashboard = page.getByRole('button', { name: 'Dashboard', exact: true })
      const messages = page.getByRole('link', { name: 'Messages', exact: true })
      await expect(attendance).toBeVisible()
      await page.waitForFunction(
        async () => (await navigator.serviceWorker.ready).active?.state === 'activated',
      )
      await expect.poll(() => fixture.connections).toBeGreaterThan(0)
      if (isMobile) {
        const connections = fixture.connections
        await page.reload()
        await expect(attendance).toBeVisible()
        expect(await page.evaluate(() => !!navigator.serviceWorker.controller)).toBe(true)
        await expect.poll(() => fixture.connections).toBeGreaterThan(connections)
      }
      const documents: string[] = []
      await page.evaluate(() => {
        navigator.serviceWorker.addEventListener('message', (event) => {
          if (event.data?.type === 'ashbal-pwa-update-ready')
            document.documentElement.dataset.readyUpdate = 'yes'
        })
      })
      page.on('request', (request) => {
        if (request.isNavigationRequest()) documents.push(request.url())
      })
      const release = fixture.holdDownload({ failures: isMobile ? 0 : 1 })
      fixture.deploy()
      await expect
        .poll(
          () => fixture.requests.some((request) => request.path === '/assets/deployment-two.js'),
          { timeout: activationTimeout },
        )
        .toBe(true)
      await messages.click()
      await page.getByRole('button', { name: 'New assistant chat', exact: true }).click()
      const draft = page.getByRole('dialog').getByRole('textbox', { name: 'Your question' })
      await draft.fill('Synthetic pending question')
      expect(documents).toEqual([])
      release()
      const html = page.locator('html')
      await expect
        .poll(
          () =>
            page.evaluate(async () => {
              const registration = await navigator.serviceWorker.getRegistration()
              return {
                installing: registration?.installing?.state,
                waiting: registration?.waiting?.state,
                active: registration?.active?.state,
                ready: document.documentElement.dataset.readyUpdate,
                cached: !!(await caches.match('/assets/deployment-two.js')),
              }
            }),
          { timeout: activationTimeout },
        )
        .toEqual({ active: 'activated', ready: 'yes', cached: true })
      if (!isMobile)
        expect(
          fixture.requests.filter(({ path }) => path === '/assets/deployment-two.js'),
        ).toHaveLength(2)
      await expect(draft).toHaveValue('Synthetic pending question')
      await page.keyboard.press('Escape')
      await expect(draft).toBeHidden()
      await messages.click()
      expect(documents).toEqual([])
      await expect(html).toHaveAttribute('data-deployment-asset-version', 'one')
      await attendance.click()
      await expect(html).toHaveAttribute('data-deployment-asset-version', 'two')
      await expect(page.getByRole('button', { name: 'Omar', exact: true })).toBeVisible()
      await expect(page).toHaveURL(new RegExp('course=' + courseId))
      await dashboard.click()
      await messages.click()
      await expect(page.getByRole('button', { name: 'Open site assistant' })).toBeVisible()
      expect(documents).toHaveLength(1)
      expect(new URL(documents[0]).searchParams.get('tab')).toBe('attendance')
      await page.goBack()
      await expect(dashboard).toHaveAttribute('aria-current', 'page')
      await page.goForward()
      await expect(messages).toHaveAttribute('aria-current', 'page')
    } finally {
      await fixture.close()
    }
  },
)

test(
  'a failed replacement keeps the last complete notebook available offline',
  { tag: '@offline' },
  async ({ page, context }) => {
    test.setTimeout(60_000)
    const fixture = await startDeploymentFixture(directory)
    try {
      await mockSiteMessages(page, 'en')
      const url = fixture.origin + '/?page=app&course=' + courseId
      await page.goto(url)
      const attendance = page.getByRole('button', { name: 'Attendance', exact: true })
      await expect(attendance).toBeVisible()
      await page.waitForFunction(
        async () => (await navigator.serviceWorker.ready).active?.state === 'activated',
      )
      await expect.poll(() => fixture.connections).toBeGreaterThan(0)
      const release = fixture.holdDownload({ failures: 2 })
      fixture.deploy()
      const attempts = () =>
        fixture.requests.filter(({ path }) => path === '/assets/deployment-two.js').length
      await expect.poll(attempts, { timeout: activationTimeout }).toBe(1)
      release()
      await expect.poll(attempts, { timeout: activationTimeout }).toBe(2)
      await expect
        .poll(() =>
          page.evaluate(
            async () => (await navigator.serviceWorker.getRegistration())?.installing?.state,
          ),
        )
        .toBeUndefined()
      await attendance.click()
      await expect(attendance).toHaveAttribute('aria-current', 'page')
      await expect(page.locator('html')).toHaveAttribute('data-deployment-asset-version', 'one')
      await expect
        .poll(() => page.evaluate(() => !!localStorage.getItem('halaqa-offline-access')))
        .toBe(true)
      await page.route('**/api/**', (route) => route.abort('internetdisconnected'))
      await context.setOffline(true)
      await page.reload()
      await expect(page.locator('html')).toHaveAttribute('data-deployment-asset-version', 'one')
      await expect(page.getByRole('button', { name: 'Omar', exact: true })).toBeVisible()
    } finally {
      await context.setOffline(false)
      await fixture.close()
    }
  },
)

test(
  'a ready update waits through offline navigation and in-place attendance work',
  { tag: '@offline' },
  async ({ page, context }) => {
    test.setTimeout(60_000)
    const fixture = await startDeploymentFixture(directory)
    try {
      await mockSiteMessages(page, 'en')
      await page.goto(fixture.origin + '/?page=app&tab=attendance&course=' + courseId)
      const attendance = page.getByRole('button', { name: 'Attendance', exact: true })
      const dashboard = page.getByRole('button', { name: 'Dashboard', exact: true })
      const omar = page.getByRole('button', { name: 'Omar', exact: true })
      await expect(omar).toBeVisible()
      await page.evaluate(async () => {
        await navigator.serviceWorker.ready
        navigator.serviceWorker.addEventListener('message', (event) => {
          if (event.data?.type === 'ashbal-pwa-update-ready')
            document.documentElement.dataset.readyUpdate = 'yes'
        })
      })
      await expect.poll(() => fixture.connections).toBeGreaterThan(0)
      fixture.deploy()
      const html = page.locator('html')
      await expect(html).toHaveAttribute('data-ready-update', 'yes', { timeout: activationTimeout })
      await omar.click()
      await page.getByRole('button', { name: 'Add note', exact: true }).click()
      const note = page.getByRole('textbox', { name: 'Note', exact: true })
      await note.fill('Synthetic note')
      await page.evaluate(() => window.dispatchEvent(new Event('focus')))
      await expect(note).toHaveValue('Synthetic note')
      await dashboard.click()
      await expect(dashboard).toHaveAttribute('aria-current', 'page')
      await expect(html).toHaveAttribute('data-deployment-asset-version', 'one')
      await context.setOffline(true)
      await expect(page.getByRole('button', { name: 'Try again' })).toBeVisible()
      await attendance.click()
      await expect(omar).toBeVisible()
      await expect(html).toHaveAttribute('data-deployment-asset-version', 'one')
      await context.setOffline(false)
      await expect(page.getByRole('button', { name: 'Try again' })).toBeHidden()
      await dashboard.click()
      await expect(html).toHaveAttribute('data-deployment-asset-version', 'two')
      await expect(dashboard).toHaveAttribute('aria-current', 'page')
    } finally {
      await context.setOffline(false)
      await fixture.close()
    }
  },
)

async function openSignedInHome(
  page: Page,
  fixture: Awaited<ReturnType<typeof startDeploymentFixture>>,
  language = 'en',
) {
  await page.addInitScript(
    (value) => localStorage.setItem('halaqa-language-preference', value),
    language,
  )
  await page.goto(fixture.origin)
  await expect(page.locator('html')).toHaveAttribute('data-deployment-asset-version', 'one')
  await page.waitForFunction(
    async () => (await navigator.serviceWorker.getRegistration())?.active?.state === 'activated',
    null,
    { timeout: activationTimeout },
  )
  await expect.poll(() => fixture.connections).toBe(1)
}

test(
  'a deployment preserves the signed-in homepage until the next navigation',
  { tag: '@offline' },
  async ({ page }, testInfo) => {
    test.setTimeout(60_000)
    const fixture = await startDeploymentFixture(directory)
    try {
      const mobile = testInfo.project.name === 'mobile'
      if (mobile) await page.setViewportSize({ width: 320, height: 568 })
      await openSignedInHome(page, fixture, mobile ? 'ar' : 'en')
      const app = page.getByRole('button', { name: mobile ? 'الذهاب إلى التطبيق' : 'Go to app' })
      await expect(app).toBeVisible()
      const position = await page.evaluate(() => {
        window.scrollTo({ top: 200, behavior: 'instant' })
        return window.scrollY
      })
      expect(position).toBeGreaterThan(0)
      const previous = await page.evaluateHandle(
        async () => (await navigator.serviceWorker.ready).active,
      )
      fixture.deploy()
      await expect
        .poll(() => previous.evaluate((worker) => worker?.state), { timeout: activationTimeout })
        .toBe('redundant')
      await previous.dispose()
      await expect(
        page.waitForEvent('framenavigated', {
          predicate: (frame) => frame === page.mainFrame(),
          timeout: 3500,
        }),
      ).rejects.toThrow('Timeout')
      await expect(page.locator('meta[name="test-version"]')).toHaveAttribute('content', 'one')
      expect(await page.evaluate(() => window.scrollY)).toBe(position)

      const response = await page.reload()
      expect(response?.fromServiceWorker()).toBe(false)
      await expect(page.locator('html')).toHaveAttribute('data-deployment-asset-version', 'two', {
        timeout: activationTimeout,
      })
      await expect(page.locator('meta[name="test-version"]')).toHaveAttribute('content', 'two')
      await expect(app).toBeVisible()
    } finally {
      await fixture.close()
    }
  },
)

test(
  'a reconnect to the same worker checks once and keeps the current page',
  { tag: '@offline' },
  async ({ page }) => {
    test.setTimeout(60_000)
    const fixture = await startDeploymentFixture(directory)
    try {
      await page.addInitScript(() => {
        const update = ServiceWorkerRegistration.prototype.update
        ServiceWorkerRegistration.prototype.update = function () {
          const { dataset } = document.documentElement
          dataset.workerChecks = String(Number(dataset.workerChecks ?? 0) + 1)
          return update.call(this)
        }
      })
      await openSignedInHome(page, fixture)
      await expect(page.getByRole('button', { name: 'Go to app' })).toBeVisible()
      const root = page.locator('html')
      const expectedChecks = String(Number(await root.getAttribute('data-worker-checks')) + 1)
      fixture.reconnect()
      await expect(root).toHaveAttribute('data-worker-checks', expectedChecks)
      await expect(
        page.waitForEvent('framenavigated', {
          predicate: (frame) => frame === page.mainFrame(),
          timeout: 3500,
        }),
      ).rejects.toThrow('Timeout')
      await expect(root).toHaveAttribute('data-worker-checks', expectedChecks)
      await expect(root).toHaveAttribute('data-deployment-asset-version', 'one')
    } finally {
      await fixture.close()
    }
  },
)

test('the anonymous homepage skips the authenticated socket', async ({ page }) => {
  test.setTimeout(60_000)
  const fixture = await startDeploymentFixture(directory, { signedIn: false })
  try {
    await page.addInitScript(() => localStorage.setItem('halaqa-language-preference', 'en'))
    await page.goto(fixture.origin)
    await expect(page.getByRole('button', { name: 'Sign in', exact: true }).first()).toBeVisible()
    await page.waitForFunction(
      async () => !!(await navigator.serviceWorker.getRegistration())?.active,
    )
    expect(fixture.requests.some(({ path }) => path === '/api/auth/get-session')).toBe(true)
    expect(fixture.requests.filter(({ path }) => path.startsWith('/socket.io'))).toEqual([])
  } finally {
    await fixture.close()
  }
})
