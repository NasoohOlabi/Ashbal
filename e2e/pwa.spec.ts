import {
  expectQueued,
  offlineCheckpoint,
  pendingAttendance,
  prepareOfflineShell,
} from './offlineCheckpoint'
import { createNotebookOrigin } from './notebookOrigin'
import { iconFilename, loadSite, siteAssets } from '../scripts/site'
import { courseId, mockSyntheticNotebook } from './syntheticNotebook'
import { expect, test, type Page } from '@playwright/test'
import { createServer } from 'node:http'
import type { Socket } from 'node:net'
import { readFile, readdir, mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { Server as SocketServer } from 'socket.io'
import { z } from 'zod'

let sync: SocketServer
const connections = new Set<Socket>()
let notebook: ReturnType<typeof createNotebookOrigin> | undefined
let origin = ''
const prefix = '/notebook/'
const workerActivationTimeout = 40_000
const assets = new Map<string, Buffer>()
let delayNavigation = false
let navigationFailure = 0
let legacyWorker = false
let htmlVersion = 'one'
const legacyWorkerSource = `
const scope = new URL(self.registration.scope)
const cacheName = 'ashbal-' + encodeURIComponent(scope.pathname) + '-legacy'
const index = new URL('index.html', scope).href
self.addEventListener('install', event => event.waitUntil(caches.open(cacheName).then(cache => cache.add(index))))
self.addEventListener('fetch', event => {
  if (event.request.mode === 'navigate') event.respondWith(caches.open(cacheName).then(cache => cache.match(index)))
})
`

test.beforeAll(async () => {
  async function readAssets(directory: string, path = '') {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      if (entry.isDirectory())
        await readAssets(join(directory, entry.name), path + entry.name + '/')
      else assets.set(path + entry.name, await readFile(join(directory, entry.name)))
    }
  }
  await readAssets('dist')
  // Real releases change the same build ID in the HTML and worker cache key.
  // Changing only a worker comment let the next install overwrite the active cache.
  const buildId = assets
    .get('index.html')
    ?.toString()
    .match(/name="ashbal-pwa-build" content="([^"]+)"/)?.[1]
  if (!buildId || !assets.get('sw.js')?.includes(buildId))
    throw new Error('Expected matching PWA build IDs in the page and worker')
  const revision = (body: Buffer) => body.toString().replace(buildId, buildId + '-' + htmlVersion)
  const server = createServer((request, response) => {
    const url = new URL(request.url ?? '/', 'http://localhost')
    if (notebook?.disconnected) {
      notebook.dropped++
      request.socket.destroy()
      return
    }
    if (notebook && url.pathname.startsWith('/api/')) {
      void notebook.serve(request, response, url.pathname).catch(() => response.destroy())
      return
    }
    if (request.method === 'GET' && url.pathname === '/api/public/dawn-attendance-journey') {
      response.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' })
      response.end(JSON.stringify({ dates: ['2026-11-01'], patterns: { '1': 3 } }))
      return
    }
    if (!url.pathname.startsWith(prefix)) {
      response.writeHead(404).end()
      return
    }
    if (url.pathname === prefix + 'api/private') {
      response.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' })
      response.end(JSON.stringify({ value: 'synthetic-private-data', method: request.method }))
      return
    }
    const file = url.pathname.slice(prefix.length) || 'index.html'
    if (navigationFailure && url.pathname === prefix) {
      response.writeHead(navigationFailure, { 'cache-control': 'no-store' }).end('Unavailable')
      return
    }
    const body = assets.get(file)
    if (!body) {
      response.writeHead(404).end()
      return
    }
    const types: Record<string, string> = {
      html: 'text/html',
      js: 'text/javascript',
      css: 'text/css',
      svg: 'image/svg+xml',
      webmanifest: 'application/manifest+json',
      png: 'image/png',
      jpg: 'image/jpeg',
      woff2: 'font/woff2',
    }
    response.writeHead(200, {
      'content-type': types[file.split('.').pop() ?? ''] ?? 'application/octet-stream',
      'cache-control': file === 'index.html' ? 'no-cache' : 'no-store',
    })
    const content =
      file === 'sw.js'
        ? legacyWorker
          ? legacyWorkerSource
          : revision(body)
        : file === 'index.html'
          ? revision(body).replace(
              '</head>',
              `<meta name="test-version" content="${htmlVersion}"></head>`,
            )
          : body
    if (delayNavigation && file === 'index.html') setTimeout(() => response.end(content), 5000)
    else response.end(content)
  })
  // Keep the draft tab connected. A missing socket endpoint makes it retry
  // polling through the outgoing worker throughout the activation check.
  sync = new SocketServer(server)
  server.on('connection', (socket) => {
    connections.add(socket)
    socket.once('close', () => connections.delete(socket))
    if (notebook?.disconnected) {
      notebook.dropped++
      socket.destroy()
    }
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('Missing PWA test listener')
  origin = `http://127.0.0.1:${address.port}`
})

test.afterAll(async () => {
  // A browser can leave a worker fetch or a socket upgrade in flight on exit.
  for (const socket of connections) socket.destroy()
  await sync.close()
})

const publicDatabase = 'ashbal-' + encodeURIComponent(prefix) + '-public-files'

async function publicFileKeys(page: Page) {
  const keys = await page.evaluate(
    (name) =>
      new Promise<IDBValidKey[]>((resolve, reject) => {
        const open = indexedDB.open(name)
        open.onerror = () => reject(open.error)
        open.onsuccess = () => {
          const db = open.result
          const tx = db.transaction('files')
          const read = tx.objectStore('files').getAllKeys()
          tx.oncomplete = () => resolve(read.result)
          tx.onabort = () => reject(tx.error)
          db.close()
        }
      }),
    publicDatabase,
  )
  return z.array(z.tuple([z.string(), z.string()])).parse(keys)
}

async function openInEnglish(page: Page) {
  await page.goto(origin + prefix)
  await page.getByRole('button', { name: 'English', exact: true }).click()
}

async function activateWorkerUpdate(page: Page, serveUpdate: () => void) {
  const previous = await page.evaluateHandle(
    async () => (await navigator.serviceWorker.ready).active,
  )
  try {
    serveUpdate()
    await page.evaluate(async () => {
      await (await navigator.serviceWorker.ready).update()
    })
    await expect
      .poll(
        () =>
          previous.evaluate(async (worker) => {
            const registration = await navigator.serviceWorker.getRegistration()
            return {
              previous: worker?.state,
              installing: registration?.installing?.state,
              waiting: registration?.waiting?.state,
              active: registration?.active?.state,
            }
          }),
        // Chromium can wait for the outgoing worker to become idle before activation.
        {
          message: 'replacement worker activates after precaching',
          timeout: workerActivationTimeout,
        },
      )
      .toEqual({
        previous: 'redundant',
        installing: undefined,
        waiting: undefined,
        active: 'activated',
      })
  } finally {
    await previous.dispose()
  }
}

test(
  'a saved account signs in with the app origin and no referrer',
  { tag: '@session-origin' },
  async ({ context, page }) => {
    const device = createNotebookOrigin()
    device.signedIn = false
    device.unavailable = false
    notebook = device
    try {
      await context.addInitScript(() => localStorage.setItem('halaqa-language-preference', 'en'))
      await page.goto(origin + prefix + '?page=app')
      await page.getByRole('button', { name: /Synthetic User.*Sign in/ }).click()
      await expect(page.locator('.dashboard-actions')).toBeVisible()
      expect(device.writes).toStrictEqual([
        { path: '/api/device-accounts/switch', method: 'POST', origin, referer: undefined },
      ])
    } finally {
      notebook = undefined
    }
  },
)

test(
  'an installed notebook survives two closed tabs and uploads one mark after socket loss',
  { tag: ['@offline', '@socket-loss'] },
  async ({ context, page }) => {
    const device = createNotebookOrigin()
    notebook = device
    const url = origin + prefix + '?page=app&tab=attendance&course=' + courseId
    const present = (tab: Page) =>
      tab.getByLabel('Attendance for Omar').getByRole('button', { name: 'present', exact: true })
    try {
      await context.addInitScript(() => {
        localStorage.setItem('halaqa-language-preference', 'en')
        Object.defineProperty(navigator, 'standalone', { value: true })
      })
      await page.goto(url)
      await prepareOfflineShell(page)
      const main = page.getByRole('main')
      await expect(page.getByRole('navigation', { name: 'Main navigation' })).toBeVisible()
      await expect(main.getByRole('status')).toContainText('this device')
      // An automatic probe can finish between finding Retry and tapping it.
      // Let the probe and the user share the read, then release its response.
      const resume = Promise.withResolvers<void>()
      device.resumeRead = resume.promise
      device.unavailable = false
      try {
        await main.getByRole('button', { name: 'Try again' }).click()
      } finally {
        resume.resolve()
      }
      // Close at the first editable frame, without waiting for any storage
      // flag. A user can lock the phone as soon as the list appears.
      await expect(present(page)).toBeEnabled()
      await page.close()

      // The radio still claims to be online, but even HTML and API connections fail.
      device.disconnected = true
      const active = await context.newPage()
      await active.goto(url)
      await expect(present(active)).toBeEnabled()
      expect(await active.evaluate(() => navigator.onLine)).toBe(true)
      const before = device.snapshot.events.length
      await present(active).click()
      await expectQueued(active, 1)
      await active.close()

      const reopened = await context.newPage()
      await reopened.goto(url)
      await expect(present(reopened)).toHaveAttribute('aria-pressed', 'true')
      await expectQueued(reopened, 1)
      expect(device.dropped).toBeGreaterThan(0)
      expect(device.writes).toEqual([])
      device.disconnected = false
      await reopened.evaluate(() => window.dispatchEvent(new Event('online')))
      await expect.poll(() => device.snapshot.events.length, { timeout: 15_000 }).toBe(before + 1)
      // Reloading before the reply commits locally can legitimately retry the same event.
      await expect.poll(() => pendingAttendance(reopened, device.snapshot.teacher.id)).toEqual([])
      await expect(reopened.getByText('Offline', { exact: true })).toHaveCount(0)
      await reopened.reload()
      await expect(present(reopened)).toHaveAttribute('aria-pressed', 'true')
      expect(device.writes).toStrictEqual([
        { path: '/api/attendance/sync', method: 'POST', origin, referer: undefined },
      ])
    } finally {
      notebook = undefined
    }
  },
)

for (const language of ['ar', 'en'] as const) {
  test(
    `a prepared notebook reopens after public cache eviction in ${language}`,
    { tag: ['@offline', '@socket-loss', '@landscape'] },
    async ({ context, page }) => {
      const device = createNotebookOrigin()
      device.unavailable = false
      notebook = device
      const ar = language === 'ar'
      const url = origin + prefix + '?page=app&tab=attendance&course=' + courseId
      const present = (tab: Page) =>
        tab
          .getByLabel(ar ? 'الحضور للطالب Omar' : 'Attendance for Omar')
          .getByRole('button', { name: ar ? 'حاضر' : 'present', exact: true })
      try {
        await context.addInitScript(
          (language) => localStorage.setItem('halaqa-language-preference', language),
          language,
        )
        await page.goto(url)
        await prepareOfflineShell(page)
        await expect(present(page)).toBeEnabled()
        const before = device.snapshot.events.length
        device.disconnected = true
        await context.setOffline(true)
        await present(page).click()
        await expectQueued(page, 1)

        // A browser can discard Cache Storage without removing the worker,
        // the grant or the IndexedDB journal. Remove only this app's public files.
        const removed = await page.evaluate(async (scope) => {
          const prefix = 'ashbal-' + encodeURIComponent(scope) + '-'
          const keys = (await caches.keys()).filter((name) => name.startsWith(prefix))
          return Promise.all(keys.map((name) => caches.delete(name)))
        }, prefix)
        expect(removed).toEqual([true])
        await page.close()
        const reopened = await context.newPage()
        await reopened.goto(url)
        await expect(reopened).toHaveURL(url)
        await expect(reopened.locator('html')).toHaveAttribute('lang', language)
        await expect(present(reopened)).toHaveAttribute('aria-pressed', 'true')
        await expectQueued(reopened, 1)
        expect(device.writes).toEqual([])
        device.disconnected = false
        await context.setOffline(false)
        await expect.poll(() => device.snapshot.events.length, { timeout: 15_000 }).toBe(before + 1)
        // Reloading before the reply commits locally can legitimately retry the same event.
        await expect.poll(() => pendingAttendance(reopened, device.snapshot.teacher.id)).toEqual([])
        await reopened.reload()
        await expect(present(reopened)).toHaveAttribute('aria-pressed', 'true')
        expect(device.writes).toStrictEqual([
          { path: '/api/attendance/sync', method: 'POST', origin, referer: undefined },
        ])
      } finally {
        notebook = undefined
      }
    },
  )
}

test(
  'repository-scoped PWA installs its real manifest and opens the notebook offline',
  { tag: '@offline' },
  async ({ page, context }) => {
    await page.goto(origin + prefix)
    await page.evaluate(() => navigator.serviceWorker.ready)
    await page.reload()
    await expect
      .poll(() => page.evaluate(() => navigator.serviceWorker.controller?.scriptURL))
      .toBe(origin + prefix + 'sw.js')
    const mark = page.locator('.home-header .ashbal-mark-dark')
    await expect(mark).toBeVisible()
    await expect
      .poll(() =>
        mark.evaluate((image) => (image instanceof HTMLImageElement ? image.naturalWidth : 0)),
      )
      .toBeGreaterThan(0)
    const attendance = page.locator('[data-dawn-attendance-journey]')
    await expect(attendance.getByRole('heading', { name: 'مسار الحضور' })).toBeVisible()
    await expect(attendance.locator('[data-journey-dot]')).toHaveCount(3)
    const manifestUrl = await page
      .locator('link[rel=manifest]')
      .evaluate((element) => element.getAttribute('href'))
    const response = await page.request.get(new URL(manifestUrl ?? '', origin + prefix).href)
    const manifest = z
      .object({
        name: z.string(),
        short_name: z.string(),
        scope: z.string(),
        id: z.string(),
        start_url: z.string(),
        display: z.string(),
        theme_color: z.string(),
        background_color: z.string(),
        related_applications: z.array(
          z.object({ platform: z.string(), url: z.string(), id: z.string() }),
        ),
        icons: z.array(z.object({ src: z.string(), sizes: z.string(), purpose: z.string() })),
      })
      .parse(await response.json())
    expect(manifest.name).toBe('دورة الناشئة في جامع البوطي')
    expect(manifest.short_name).toBe('دورة الناشئة')
    expect(manifest.id).toBe('./')
    expect(new URL(manifest.start_url, origin + prefix + 'manifest.webmanifest').href).toBe(
      origin + prefix + '?page=app',
    )
    expect(new URL(manifest.scope, origin + prefix).href).toBe(origin + prefix)
    expect(manifest.display).toBe('standalone')
    expect(manifest.theme_color).toBe('#393d28')
    expect(manifest.background_color).toBe('#211e15')
    expect(manifest.related_applications).toContainEqual({
      platform: 'webapp',
      url: './manifest.webmanifest',
      id: 'https://youth.masjid-albouti.net/',
    })
    for (const icon of manifest.icons) {
      const size = Number(icon.sizes.split('x')[0])
      const dimensions = await page.evaluate(
        async (src) => {
          const image = new Image()
          image.src = src
          await image.decode()
          return { width: image.naturalWidth, height: image.naturalHeight }
        },
        new URL(icon.src, origin + prefix).href,
      )
      expect(dimensions).toEqual({ width: size, height: size })
    }
    expect(manifest.icons.some((icon) => icon.purpose === 'maskable')).toBe(true)
    const cdp = await context.newCDPSession(page)
    const browserManifest = await cdp.send('Page.getAppManifest')
    expect(browserManifest.errors).toEqual([])
    expect(browserManifest.url).toBe(origin + prefix + 'manifest.webmanifest')
    await cdp.detach()
    await page.evaluate(async () => {
      await fetch('./api/private', { headers: { Authorization: 'Bearer synthetic-private-token' } })
      await fetch('./api/private', { method: 'POST', body: 'synthetic-write' })
    })
    const cachedUrls = await page.evaluate(async () => {
      const entries = await Promise.all(
        (await caches.keys()).map(async (name) =>
          (await (await caches.open(name)).keys()).map((request) => request.url),
        ),
      )
      return entries.flat()
    })
    const backup = await publicFileKeys(page)
    expect(backup.map(([, url]) => url).sort()).toEqual([...cachedUrls].sort())
    expect(new Set(backup.map(([build]) => build)).size).toBe(1)
    expect(cachedUrls.every((url) => url.startsWith(origin + prefix))).toBe(true)
    expect(cachedUrls.some((url) => /private|token=|page=|api\//.test(url))).toBe(false)
    for (const icon of [
      'maskable-icon-512x512.png',
      'favicon.ico',
      'pwa-192x192.png',
      'pwa-512x512.png',
      'pwa-64x64.png',
    ]) {
      expect(cachedUrls).not.toContain(origin + prefix + icon)
      expect((await page.request.get(origin + prefix + icon)).ok()).toBe(true)
    }
    await page.getByRole('combobox', { name: 'المظهر' }).selectOption('dark')
    await context.setOffline(true)
    const bypasses = await page.evaluate(async () =>
      Promise.all(
        [
          fetch('./api/private'),
          fetch('./favicon.svg', { headers: { Authorization: 'Bearer synthetic-private-token' } }),
          fetch('./favicon.svg?token=synthetic-private-token'),
          fetch('./api/private', { method: 'POST', body: 'synthetic-write' }),
        ].map((request) =>
          request.then(
            () => false,
            () => true,
          ),
        ),
      ),
    )
    expect(bypasses).toEqual([true, true, true, true])
    // The already-open homepage can still use its cached posters and icons.
    await expect(page.locator('.ashbal-home h1')).toBeVisible()
    await expect(attendance.locator('[data-journey-dot]')).toHaveCount(3)
    await expect(page.locator('html')).toHaveAttribute('lang', 'ar')
    await expect(page.locator('html')).toHaveAttribute('dir', 'rtl')
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
    await expect(page.locator('meta[name="theme-color"]')).toHaveAttribute('content', '#211f1a')
    await expect(page.getByRole('combobox', { name: 'المظهر' })).toHaveValue('dark')
    for (const path of ['', '?page=home', 'index.html']) {
      const visit = await context.newPage()
      try {
        await expect(visit.goto(origin + prefix + path)).rejects.toThrow(
          /ERR_INTERNET_DISCONNECTED/,
        )
      } finally {
        await visit.close()
      }
    }
    const app = await page.goto(origin + prefix + '?page=app')
    expect(app?.fromServiceWorker()).toBe(true)
    await expect(page.locator('.workspace-loading, .workspace-auth')).toBeVisible()
    await expect(page.locator('.workspace')).toHaveCount(0)
    await page.goto(
      origin + prefix + '?page=app&tab=attendance&date=2026-11-18&attendanceRecords=with',
    )
    await expect(page.locator('.workspace-loading, .workspace-auth, .workspace')).toBeVisible()
    await page.goto(origin + prefix + '?page=app&view=settings&settingsSection=students')
    await expect(page.locator('.workspace-loading, .workspace-auth, .workspace')).toBeVisible()
    for (const search of [`course=${courseId}&rosterView=groups`, 'rosterStudentStatus=all']) {
      const link = origin + prefix + '?page=app&tab=roster&' + search
      const response = await page.goto(link)
      expect(response?.fromServiceWorker()).toBe(true)
      await expect(page).toHaveURL(link)
      await expect(page.locator('.workspace-loading, .workspace-auth')).toBeVisible()
    }
    await expect(
      page.goto(origin + prefix + '?page=app&token=synthetic-private-token'),
    ).rejects.toThrow()
    await expect(
      page.goto(origin + prefix + '?page=app&view=invitation-message&inviteMessage=synthetic'),
    ).rejects.toThrow()
    await context.setOffline(false)
  },
)

test(
  'the installed notebook uses Cache Storage when its optional file store is unavailable',
  { tag: '@offline' },
  async ({ page, context }) => {
    await page.goto(origin + prefix + 'favicon.svg')
    // An incompatible store rejects an open at version 1. Never downgrade it.
    await page.evaluate(
      (name) =>
        new Promise<void>((resolve, reject) => {
          const request = indexedDB.open(name, 2)
          request.onerror = () => reject(request.error)
          request.onsuccess = () => {
            request.result.close()
            resolve()
          }
        }),
      publicDatabase,
    )
    await page.goto(origin + prefix)
    await prepareOfflineShell(page)
    await context.setOffline(true)
    const response = await page.goto(origin + prefix + '?page=app')
    expect(response?.fromServiceWorker()).toBe(true)
    await expect(page.locator('.workspace-loading, .workspace-auth')).toBeVisible()
    expect(await page.evaluate(() => indexedDB.databases())).toContainEqual({
      name: publicDatabase,
      version: 2,
    })
  },
)

test(
  'cached notebook opens during a stalled navigation while the homepage waits for the server',
  { tag: '@offline' },
  async ({ page }, testInfo) => {
    await page.goto(origin + prefix)
    await page.evaluate(() => navigator.serviceWorker.ready)
    await page.reload()
    await expect.poll(() => page.evaluate(() => !!navigator.serviceWorker.controller)).toBe(true)
    delayNavigation = true
    try {
      const app = await page.goto(origin + prefix + '?page=app', { timeout: 2000 })
      expect(app?.fromServiceWorker()).toBe(true)
      await expect(page.locator('.workspace-loading, .workspace-auth')).toBeVisible({
        timeout: 2000,
      })
      await mkdir('.artifacts/pwa', { recursive: true })
      await page.screenshot({ path: `.artifacts/pwa/cached-shell-${testInfo.project.name}.png` })
      await expect(page.goto(origin + prefix, { timeout: 2000 })).rejects.toThrow(/Timeout/)
      await expect(
        page.goto(origin + prefix + '?token=synthetic-private-token', { timeout: 1000 }),
      ).rejects.toThrow()
    } finally {
      delayNavigation = false
    }
  },
)

test(
  'a prepared notebook falls back to the shell when navigation returns HTTP 503',
  { tag: '@offline' },
  async ({ page }) => {
    await mockSyntheticNotebook(page, { role: 'teacher' })
    await openInEnglish(page)
    const app = origin + prefix + `?page=app&tab=attendance&course=${courseId}`
    await page.goto(app)
    await page.evaluate(() => navigator.serviceWorker.ready)
    await page.reload()
    await expect.poll(() => page.evaluate(() => !!navigator.serviceWorker.controller)).toBe(true)
    const attendance = page.getByRole('region', { name: 'Attendance list' })
    await expect(attendance).toBeVisible()
    await expect
      .poll(() => page.evaluate(() => !!localStorage.getItem('halaqa-offline-access')))
      .toBe(true)
    await page.route('**/api/**', (route) =>
      route.fulfill({ status: 503, contentType: 'text/html', body: 'Unavailable' }),
    )
    try {
      navigationFailure = 503
      expect((await page.goto(origin + prefix))?.status()).toBe(503)
      const response = await page.goto(app)
      expect(response?.status()).toBe(200)
      expect(response?.fromServiceWorker()).toBe(true)
      await expect(attendance).toBeVisible()
      await expect(page.getByText('Offline', { exact: true })).toBeVisible()
      navigationFailure = 404
      expect((await page.goto(app))?.status()).toBe(404)
      navigationFailure = 503
      expect((await page.goto(app + '&token=synthetic-private-token'))?.status()).toBe(503)
    } finally {
      navigationFailure = 0
    }
  },
)

test('replacement workers preserve the open homepage and notebook draft', async ({
  page,
  context,
}) => {
  test.setTimeout(2 * workerActivationTimeout + 30_000)
  legacyWorker = true
  htmlVersion = 'one'
  try {
    await openInEnglish(page)
    await page.evaluate(() => navigator.serviceWorker.ready)
    await page.reload()
    await expect(page.locator('meta[name=test-version]')).toHaveAttribute('content', 'one')
    const secondPage = await context.newPage()
    await mockSyntheticNotebook(secondPage, { role: 'teacher' })
    await secondPage.goto(origin + prefix)
    await secondPage.getByRole('button', { name: /^(Sign in|Go to app)$/ }).click()
    await secondPage.getByRole('button', { name: 'Attendance', exact: true }).click()
    await secondPage.getByRole('button', { name: 'Omar', exact: true }).click()
    await secondPage.getByRole('button', { name: 'Add note', exact: true }).click()
    const draft = secondPage.getByRole('textbox', { name: 'Note', exact: true })
    await draft.fill('Unsaved synthetic note')
    await expect.poll(() => sync.sockets.sockets.size).toBe(1)
    await page.evaluate(async () => {
      await caches.open('other-project-sentinel')
      const legacy = await caches.open('ashbal-' + encodeURIComponent('/notebook/') + '-legacy')
      await legacy.put('./assets/old-lazy.js', new Response('old lazy asset'))
      localStorage.setItem('synthetic-pending', 'preserved')
    })
    await page.bringToFront()
    await activateWorkerUpdate(page, () => {
      htmlVersion = 'two'
      legacyWorker = false
    })
    await expect(page.locator('meta[name=test-version]')).toHaveAttribute('content', 'one')
    await expect(page.locator('.update-notice')).toHaveCount(0)
    await expect(draft).toHaveValue('Unsaved synthetic note')
    expect(await page.evaluate(() => caches.has('other-project-sentinel'))).toBe(true)
    expect(
      await page.evaluate(() => fetch('./assets/old-lazy.js').then((response) => response.text())),
    ).toBe('old lazy asset')
    expect(await secondPage.evaluate(() => localStorage.getItem('synthetic-pending'))).toBe(
      'preserved',
    )

    await page.reload()
    await expect(page.locator('meta[name=test-version]')).toHaveAttribute('content', 'two')
    // Let the reloaded homepage render through the outgoing worker before
    // starting another deployment from the tab with the unsaved draft.
    await expect(page.locator('[data-journey-dot]')).toHaveCount(3)
    await page.evaluate(async () => {
      await document.fonts.ready
    })
    await activateWorkerUpdate(secondPage, () => {
      htmlVersion = 'three'
    })
    const cachedVersions = await page.evaluate(async () => {
      const versions = []
      for (const cacheName of await caches.keys()) {
        const index = await caches.match('./index.html', { cacheName })
        if (!index) continue
        const html = new DOMParser().parseFromString(await index.text(), 'text/html')
        versions.push(html.querySelector('meta[name=test-version]')?.getAttribute('content'))
      }
      return versions
    })
    expect(cachedVersions).toEqual(['two', 'three'])
    const backup = await publicFileKeys(page)
    expect([...new Set(backup.map(([build]) => build))]).toEqual([expect.stringMatching(/-three$/)])
    await expect(page.locator('meta[name=test-version]')).toHaveAttribute('content', 'two')
    await expect(draft).toHaveValue('Unsaved synthetic note')
    await page.bringToFront()
    try {
      await context.setOffline(true)
      await page.goto(origin + prefix + '?page=app')
      await expect(page.locator('meta[name=test-version]')).toHaveAttribute('content', 'three')
    } finally {
      await context.setOffline(false)
    }
  } finally {
    legacyWorker = false
    htmlVersion = 'one'
  }
})

test('a scheduled worker update keeps the homepage open until the next navigation', async ({
  page,
}) => {
  test.setTimeout(workerActivationTimeout + 20_000)
  await page.clock.install()
  await openInEnglish(page)
  const previous = await page.evaluateHandle(async () => {
    const worker = (await navigator.serviceWorker.ready).active
    document.documentElement.dataset.firstVisit = 'true'
    return worker
  })
  await page.clock.fastForward(4000)
  await expect(page.locator('html')).toHaveAttribute('data-first-visit', 'true')

  try {
    htmlVersion = 'two'
    await page.clock.fastForward(60 * 60 * 1000)
    await expect
      .poll(() => previous.evaluate((worker) => worker?.state), {
        timeout: workerActivationTimeout,
      })
      .toBe('redundant')
    await page.clock.fastForward(4000)
    await expect(page.locator('html')).toHaveAttribute('data-first-visit', 'true')
    await page.getByRole('button', { name: 'Sign in', exact: true }).click()
    await expect(page).toHaveURL(origin + prefix + '?page=app')
    await expect(page.locator('html')).toHaveAttribute('data-first-visit', 'true')
    await expect(page.locator('.update-notice')).toHaveCount(0)

    await page.goBack()
    await page.clock.fastForward(4000)
    await expect(page.locator('meta[name=test-version]')).toHaveAttribute('content', 'one')
    await page.reload()
    await expect(page.locator('meta[name=test-version]')).toHaveAttribute('content', 'two')
  } finally {
    await previous.dispose()
    htmlVersion = 'one'
  }
})

for (const field of ['id', 'url']) {
  test(
    `installed web app with matching ${field} hides install on a fresh deep link`,
    { tag: '@offline' },
    async ({ page }) => {
      await page.addInitScript((field) => {
        Object.defineProperty(navigator, 'getInstalledRelatedApps', {
          value: () =>
            new Promise((resolve) => {
              document.documentElement.dataset.lookupStarted = 'true'
              const app =
                field === 'id'
                  ? { platform: 'webapp', id: location.origin + '/' }
                  : {
                      platform: 'webapp',
                      url: new URL('./manifest.webmanifest', location.href).href,
                    }
              window.addEventListener('resolve-related-apps', () => resolve([app]), { once: true })
            }),
        })
      }, field)
      const link = origin + prefix + '?page=app'
      await page.goto(link)
      await offlineCheckpoint(page, 'public')
      await expect(page.locator('html')).toHaveAttribute('data-lookup-started', 'true')
      await expect(page.locator('.install-strip')).toHaveCount(0)
      await page.evaluate(async () => {
        window.dispatchEvent(new Event('resolve-related-apps'))
        await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()))
      })
      await expect(page.locator('.install-strip')).toHaveCount(0)
      await expect(page).toHaveURL(link)
    },
  )
}

for (const outcome of ['empty', 'rejected', 'unrelated']) {
  test(
    `install help remains available after an ${outcome} installed-app lookup`,
    { tag: '@offline' },
    async ({ page }) => {
      await page.addInitScript((result) => {
        Object.defineProperty(navigator, 'install', { value: undefined })
        Object.defineProperty(navigator, 'getInstalledRelatedApps', {
          value: () =>
            result === 'rejected'
              ? Promise.reject(new Error('unavailable'))
              : Promise.resolve(
                  result === 'unrelated'
                    ? [{ platform: 'webapp', id: location.origin + '/other' }]
                    : [],
                ),
        })
      }, outcome)
      await openInEnglish(page)
      await offlineCheckpoint(page, 'public')
      await page
        .getByRole('button', { name: 'Install Al-Bouti Mosque Youth Course', exact: true })
        .click()
      await expect(page.getByRole('button', { name: 'Close install help' })).toBeVisible()
    },
  )
}

test(
  'install button uses the Web Install API without a deferred prompt and handles cancellation',
  { tag: '@offline' },
  async ({ page }) => {
    await page.addInitScript(() => {
      Object.defineProperty(navigator, 'install', {
        value: () => {
          const root = document.documentElement
          root.dataset.installActivation = String(navigator.userActivation.isActive)
          root.dataset.installCalls = String(Number(root.dataset.installCalls ?? 0) + 1)
          if (root.dataset.installCalls === '1')
            return Promise.reject(new DOMException('', 'AbortError'))
          return Promise.resolve({})
        },
      })
    })
    await openInEnglish(page)
    await offlineCheckpoint(page, 'public')
    const installStatus = page.locator('.install-strip').getByRole('status')
    await page
      .getByRole('button', { name: 'Install Al-Bouti Mosque Youth Course', exact: true })
      .click()
    await expect(page.locator('html')).toHaveAttribute('data-install-calls', '1')
    await expect(page.locator('html')).toHaveAttribute('data-install-activation', 'true')
    await expect(installStatus).toContainText('canceled or could not complete')
    await expect(page.getByRole('button', { name: 'Close install help' })).toHaveCount(0)
    await page
      .getByRole('button', { name: 'Install Al-Bouti Mosque Youth Course', exact: true })
      .click()
    await expect(page.locator('html')).toHaveAttribute('data-install-calls', '2')
    await expect(installStatus).toContainText('installed or opened')
  },
)

test(
  'install button calls the deferred native prompt once and localizes dismissal feedback',
  { tag: '@offline' },
  async ({ page }) => {
    await page.addInitScript(() =>
      Object.defineProperty(navigator, 'install', { value: undefined }),
    )
    await openInEnglish(page)
    await offlineCheckpoint(page, 'public')
    await page.evaluate(() => {
      const event = new Event('beforeinstallprompt', { cancelable: true })
      Object.defineProperties(event, {
        prompt: {
          value: () => {
            document.documentElement.dataset.promptCalls = String(
              Number(document.documentElement.dataset.promptCalls ?? 0) + 1,
            )
            return Promise.resolve()
          },
        },
        userChoice: { value: Promise.resolve({ outcome: 'dismissed' }) },
      })
      window.dispatchEvent(event)
    })
    await page
      .getByRole('button', { name: 'Install Al-Bouti Mosque Youth Course', exact: true })
      .click()
    await expect(page.locator('html')).toHaveAttribute('data-prompt-calls', '1')
    const installStatus = page.locator('.install-strip').getByRole('status')
    await expect(installStatus).toContainText('dismissed')
    await page.getByRole('button', { name: 'العربية', exact: true }).click()
    await expect(installStatus).toContainText('تم إغلاق طلب التثبيت.')
    await page.getByRole('button', { name: 'تثبيت دورة الناشئة', exact: true }).click()
    await expect(page.locator('html')).toHaveAttribute('data-prompt-calls', '1')
    await expect(page.getByRole('button', { name: 'إغلاق إرشادات التثبيت' })).toBeVisible()
    await page.evaluate(() => window.dispatchEvent(new Event('appinstalled')))
    await expect(page.locator('.install-strip')).toHaveCount(0)
  },
)

test(
  'phone install help preserves language and is hidden when already standalone',
  { tag: '@offline' },
  async ({ page }, testInfo) => {
    await page.addInitScript(() => {
      Object.defineProperty(navigator, 'install', { value: undefined })
      Object.defineProperty(navigator, 'platform', { value: 'MacIntel' })
      Object.defineProperty(navigator, 'maxTouchPoints', { value: 5 })
    })
    await page.setViewportSize({ width: 320, height: 568 })
    await openInEnglish(page)
    await offlineCheckpoint(page, 'public')
    await page
      .getByRole('button', { name: 'Install Al-Bouti Mosque Youth Course', exact: true })
      .click()
    await expect(page.locator('.install-guidance')).toContainText(
      'In Safari, tap Share, then Add to Home Screen.',
    )
    await page.getByRole('button', { name: 'العربية', exact: true }).click()
    await expect(page.locator('.install-guidance')).toContainText('في سفاري')
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(
      true,
    )
    await mkdir('.artifacts/pwa', { recursive: true })
    await page.screenshot({
      path: `.artifacts/pwa/install-phone-${testInfo.project.name}.png`,
      fullPage: false,
    })
    await page.getByRole('button', { name: 'إغلاق إرشادات التثبيت' }).click()
    await expect(page.locator('.install-guidance')).toHaveCount(0)
    await page.addInitScript(() => {
      Object.defineProperty(navigator, 'standalone', { value: true })
    })
    await page.goto(origin + prefix + '?page=app')
    await expect(page.locator('.workspace-loading, .workspace-auth')).toBeVisible()
    await expect(page.locator('.install-strip')).toHaveCount(0)
  },
)

test.describe('attendance station installation', () => {
  test.beforeEach(async ({ page }) => {
    await page.route('**/attendance-station/status', (route) =>
      route.fulfill({
        json: {
          pairingId: 'A'.repeat(43),
          courseName: 'Synthetic station course',
          date: '2099-01-01',
          expiresAt: '2099-01-01T12:00:00Z',
          nextSequence: 1,
          enabled: true,
        },
      }),
    )
  })

  test('selects and installs the station manifest independently of the notebook', async ({
    page,
    context,
  }) => {
    await page.addInitScript(() => {
      Object.defineProperty(navigator, 'getInstalledRelatedApps', {
        value: () => {
          document.documentElement.dataset.lookupManifest =
            document.querySelector<HTMLLinkElement>('link[rel=manifest]')?.href
          const id = sessionStorage.getItem('synthetic-installed-app') ?? '/'
          return Promise.resolve([{ platform: 'webapp', id: new URL(id, location.href).href }])
        },
      })
      Object.defineProperty(navigator, 'install', {
        value: () => {
          document.documentElement.dataset.installActivation = String(
            navigator.userActivation.isActive,
          )
          return Promise.resolve({})
        },
      })
    })
    await page.goto('/attendance-station')
    const stationUrl = page.url()
    const manifestUrl = new URL('/station.webmanifest', stationUrl).href
    await expect(page.getByText('Synthetic station course')).toBeVisible()
    await expect(page.getByText('Open the station from your home screen.')).toBeVisible()
    await expect(page.locator('html')).toHaveAttribute('data-lookup-manifest', manifestUrl)
    const cdp = await context.newCDPSession(page)
    const manifest = await cdp.send('Page.getAppManifest')
    await cdp.detach()
    expect(manifest.errors).toEqual([])
    expect(manifest.url).toBe(manifestUrl)
    const station = z
      .object({
        related_applications: z.array(z.object({ id: z.string() })),
      })
      .parse(await (await page.request.get(manifestUrl)).json())
    expect(station.related_applications).toContainEqual({
      id: 'https://youth.masjid-albouti.net/attendance-station',
    })
    expect(manifest.manifest).toMatchObject({
      id: stationUrl,
      scope: stationUrl,
      startUrl: stationUrl,
      display: expect.stringMatching(/^k?standalone$/i),
      icons: expect.arrayContaining([
        expect.objectContaining({
          url: new URL(iconFilename(siteAssets(loadSite()), 'pwa-192'), manifestUrl).href,
        }),
      ]),
    })
    await page.getByRole('button', { name: 'Install station' }).click()
    await expect(page.locator('html')).toHaveAttribute('data-install-activation', 'true')
    await expect(page.locator('.install-station').getByRole('status')).toContainText(
      'installed or opened',
    )

    await page.evaluate(() => sessionStorage.setItem('synthetic-installed-app', location.pathname))
    await page.reload()
    await expect(page.getByText('Synthetic station course')).toBeVisible()
    await expect(page.getByRole('button', { name: 'Install station' })).toHaveCount(0)
    await page.goto('/')
    await expect(page.locator('link[rel=manifest]')).toHaveAttribute(
      'href',
      './manifest.webmanifest',
    )
    await expect(
      page.getByRole('button', { name: 'Install Al-Bouti Mosque Youth Course' }),
    ).toBeVisible()
  })

  test('gives home-screen guidance on iPhone and hides install when opened standalone', async ({
    page,
  }) => {
    await page.addInitScript(() => {
      Object.defineProperty(navigator, 'install', { value: undefined })
      Object.defineProperty(navigator, 'platform', { value: 'MacIntel' })
      Object.defineProperty(navigator, 'maxTouchPoints', { value: 5 })
      Object.defineProperty(navigator, 'standalone', {
        value: sessionStorage.getItem('synthetic-standalone') === 'true',
      })
      // iOS uses the Share menu, so it never supplies a deferred prompt.
      window.addEventListener('beforeinstallprompt', (event) => event.stopImmediatePropagation())
    })
    await page.goto('/attendance-station')
    await page.getByRole('button', { name: 'Install station' }).click()
    const help = page.locator('.install-station')
    await expect(help).toContainText(
      'Open this page in Safari. Tap Share, then Add to Home Screen.',
    )
    await expect(help).toContainText('ask the person who sent you the station link for help')
    await page.getByRole('button', { name: 'العربية', exact: true }).click()
    await expect(page.getByRole('button', { name: 'تثبيت المحطة' })).toBeVisible()
    await expect(help).toContainText('في سفاري')
    await page.evaluate(() => sessionStorage.setItem('synthetic-standalone', 'true'))
    await page.reload()
    await expect(page.getByText('Synthetic station course')).toBeVisible()
    await expect(help).toHaveCount(0)
  })
})
