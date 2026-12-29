import { expect, test, type Page, type Route } from '@playwright/test'

type Preparation = 'staff' | 'signed-in' | 'public'
const privateApi = '**/api/**'
const reject = (route: Route) => route.abort('internetdisconnected')

export function runningOffline() {
  return test.info().config.metadata.offline === true
}

export async function prepareOfflineShell(page: Page) {
  await expect
    .poll(() =>
      page.evaluate(async () => (await navigator.serviceWorker.getRegistration())?.active?.state),
    )
    .toBe('activated')
  if (!(await page.evaluate(() => Boolean(navigator.serviceWorker.controller)))) {
    await page.reload()
    await expect
      .poll(() => page.evaluate(() => Boolean(navigator.serviceWorker.controller)))
      .toBe(true)
  }
}

// Register after the synthetic routes so no mock can answer an offline API request.
export async function disconnect(page: Page, preparation: Preparation = 'staff') {
  await prepareOfflineShell(page)
  if (preparation !== 'public') {
    const key = preparation === 'staff' ? 'halaqa-offline-access' : 'ashbal-local-grant'
    await expect.poll(() => page.evaluate((key) => !!localStorage.getItem(key), key)).toBe(true)
  }
  await page.context().route(privateApi, reject)
  await page.route(privateApi, reject)
  await page.context().setOffline(true)
  await expect.poll(() => page.evaluate(() => navigator.onLine)).toBe(false)
}

export async function reconnect(page: Page) {
  await page.unroute(privateApi, reject)
  await page.context().unroute(privateApi, reject)
  await page.context().setOffline(false)
}

export async function offlineCheckpoint(page: Page, preparation?: Preparation) {
  if (runningOffline())
    await test.step('Disconnect the prepared device', () => disconnect(page, preparation))
  return runningOffline()
}

export async function expectQueued(page: Page, count: number) {
  await expect(
    page.getByRole('status').filter({
      hasText: new RegExp(`\\b${count} (pending changes|تغييرات معلقة)`),
    }),
  ).toBeVisible()
}

export function pendingAttendance(
  page: Page,
  userId: string,
  writer?: { id: string; role: string },
) {
  return page.evaluate(
    ({ userId, writer }) =>
      new Promise<unknown>((resolve, reject) => {
        const account =
          writer ?? JSON.parse(localStorage.getItem('ashbal-local-grant') ?? 'null')?.account
        if (!account) return reject(new Error('Missing writer for queue inspection'))
        const open = indexedDB.open('halaqa-offline-attendance')
        open.onerror = () => reject(open.error)
        open.onsuccess = () => {
          const db = open.result
          const get = db
            .transaction('pending')
            .objectStore('pending')
            .get(['writer', userId, account.id, account.role])
          get.onsuccess = () => resolve(get.result)
          get.onerror = () => reject(get.error)
          db.close()
        }
      }),
    { userId, writer },
  )
}
