import { expect, test, type Page } from '@playwright/test'
import { startDeploymentFixture } from './deploymentFixture'

const directory = process.env.ASHBAL_DEPLOYMENT_BUILD ?? 'dist'
const activationTimeout = 40_000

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
