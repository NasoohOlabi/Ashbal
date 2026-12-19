import { createHash } from 'node:crypto'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { defineConfig, type Plugin } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { appViewQueryKeys } from './src/appViewQueryKeys.ts'

const legacyIcons = new Set([
  'favicon.ico',
  'maskable-icon-512x512.png',
  'pwa-192x192.png',
  'pwa-512x512.png',
  'pwa-64x64.png',
])

function publicAssets(directory: string, prefix = ''): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const name = prefix + entry.name
    return entry.isDirectory()
      ? publicAssets(join(directory, entry.name), `${name}/`)
      : !legacyIcons.has(name) &&
          !name.endsWith('-motion.webp') &&
          /\.(?:js|png|jpg|ico|svg|webp|woff2|webmanifest)$/.test(name)
        ? [name]
        : []
  })
}

function pwa(): Plugin {
  return {
    name: 'pwa-service-worker',
    enforce: 'post',
    apply: 'build',
    generateBundle(_options, bundle) {
      const files = publicAssets('public').sort()
      const hash = createHash('sha256')
      for (const file of files) hash.update(file).update(readFileSync(join('public', file)))
      for (const [name, output] of Object.entries(bundle).sort(([a], [b]) => a.localeCompare(b))) {
        if (!/\.(?:html|js|css|woff2|svg|png)$/.test(name)) continue
        files.push(name)
        hash.update(name).update(output.type === 'chunk' ? output.code : output.source)
      }
      const version = hash.digest('hex').slice(0, 16)
      const html = bundle['index.html']
      if (html?.type === 'asset' && typeof html.source === 'string') {
        html.source = html.source.replace(
          '</head>',
          `  <meta name="ashbal-pwa-build" content="${version}" />\n  </head>`,
        )
      }
      const source = `
const scope = new URL(self.registration.scope)
const prefix = 'ashbal-' + encodeURIComponent(scope.pathname) + '-'
const cacheName = prefix + ${JSON.stringify(version)}
const urls = ${JSON.stringify(files)}.map((file) => new URL(file, scope).href)
const index = new URL('index.html', scope).href
const appNavigationKeys = new Set(${JSON.stringify(appViewQueryKeys)})
self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(cacheName)
    const populate = () => cache.addAll(urls.map((url) => new Request(url, { priority: 'low' })))
    try {
      await populate()
    } catch (error) {
      // One interrupted asset rejects the entire atomic batch. Allow one
      // retry during rollout, keeping the previous worker on repeated failure.
      if (!self.navigator.onLine) throw error
      await new Promise(resolve => setTimeout(resolve, 1000))
      await populate()
    }
    await self.skipWaiting()
  })())
})
self.addEventListener('activate', (event) => {
  event.waitUntil(caches.keys().then((keys) => Promise.all(
    keys.filter((key) => key.startsWith(prefix) && key !== cacheName).slice(0, -1).map((key) => caches.delete(key))
  )))
})
self.addEventListener('message', (event) => {
  const build = event.data
  if (build?.type !== 'ashbal-pwa-build-check' || typeof build.version !== 'string') return
  if (prefix + build.version !== cacheName) {
    event.source?.postMessage({ type: 'ashbal-pwa-update-ready' })
  }
})
self.addEventListener('fetch', (event) => {
  const request = event.request
  const url = new URL(request.url)
  if (request.method !== 'GET' || url.origin !== scope.origin || request.headers.has('Authorization')) return
  if (request.mode === 'navigate') {
    const appPath = url.pathname === scope.pathname || url.pathname === new URL(index).pathname
    const stationPath = url.pathname === '/attendance-station' && !url.search
    const notebookPath = appPath && url.searchParams.getAll('page').length === 1 &&
      url.searchParams.get('page') === 'app' &&
      [...url.searchParams.keys()].every((key) => appNavigationKeys.has(key))
    if (!stationPath && !notebookPath) return
    event.respondWith((async () => {
      const cache = await caches.open(cacheName)
      const controller = new AbortController()
      const timeout = setTimeout(() => controller.abort(), 1000)
      try {
        const response = await fetch(request, { signal: controller.signal, cache: 'no-cache' })
        return response.status >= 500 ? (await cache.match(index)) ?? response : response
      } catch (error) {
        return (await cache.match(index)) || Promise.reject(error)
      } finally {
        clearTimeout(timeout)
      }
    })())
    return
  }
  if (!url.search && (urls.includes(url.href) || url.pathname.startsWith(new URL('assets/', scope).pathname))) {
    event.respondWith((async () => {
      // Precached static files are identical across Origin and Accept-Encoding variants.
      const current = await (await caches.open(cacheName)).match(request, { ignoreVary: true })
      if (current) return current
      const previous = (await caches.keys()).filter((key) => key.startsWith(prefix) && key !== cacheName)
      for (const key of previous) {
        const cached = await (await caches.open(key)).match(request, { ignoreVary: true })
        if (cached) return cached
      }
      return fetch(request)
    })())
  }
})
`
      this.emitFile({ type: 'asset', fileName: 'sw.js', source })
    },
  }
}

const backend = process.env.ASHBAL_DEV_BACKEND

export default defineConfig(({ mode }) => ({
  base: './',
  plugins: [
    pwa(),
    react(),
    tailwindcss(),
    ...(mode === 'verification'
      ? [
          {
            name: 'verification-api-boundary',
            configurePreviewServer(server) {
              server.middlewares.use('/api', (request, response) => {
                const path = request.url?.split('?')[0]
                if (request.method === 'GET' && path === '/assistant/widget') {
                  const host = request.headers.host ?? '127.0.0.1:4173'
                  const origin = JSON.stringify(`http://${host}`)
                  const nonce = 'verification-widget-nonce'
                  const source = readFileSync('rust-sync/src/assistant/widget.rs', 'utf8')
                  const match = /r##"([\s\S]*?)"##/.exec(source)
                  const html = (match?.[1] ?? '')
                    .replaceAll('__NONCE__', nonce)
                    .replaceAll('__ORIGIN__', origin)
                  response.statusCode = 200
                  response.setHeader('Content-Type', 'text/html; charset=utf-8')
                  response.setHeader('Cache-Control', 'no-store')
                  response.setHeader(
                    'Content-Security-Policy',
                    `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'unsafe-inline'; img-src data:; font-src data:; connect-src 'none'; base-uri 'none'; form-action 'none'; object-src 'none'`,
                  )
                  response.end(html)
                  return
                }
                const chooser = request.method === 'GET' && path === '/device-accounts'
                const publicAttendance =
                  request.method === 'GET' &&
                  (path === '/public/dawn-attendance' || path === '/public/dawn-attendance-trend')
                const publicJourney =
                  request.method === 'GET' && path === '/public/dawn-attendance-journey'
                const publicMilestones =
                  request.method === 'GET' && path === '/public/dawn-milestones'
                response.statusCode =
                  chooser ||
                  publicAttendance ||
                  publicJourney ||
                  publicMilestones ||
                  path === '/auth/get-session'
                    ? 200
                    : 401
                response.setHeader('Content-Type', 'application/json')
                response.end(
                  JSON.stringify(
                    chooser
                      ? { accounts: [] }
                      : publicJourney
                        ? { dates: [], patterns: {} }
                        : publicMilestones
                          ? { dates: [], students: [] }
                          : publicAttendance
                            ? { attendance: [] }
                            : null,
                  ),
                )
              })
            },
          } satisfies Plugin,
        ]
      : []),
    {
      name: 'development-security-policy',
      transformIndexHtml(html, context) {
        return context.server
          ? html.replace(/\s*<meta\s+http-equiv="Content-Security-Policy"[^>]*>/, '')
          : html
      },
    },
  ],
  server: {
    port: 5173,
    strictPort: true,
    proxy: {
      '/api': backend ?? 'http://127.0.0.1:3000',
      '^/attendance-station/(pair|status|scan|progress|peers/(authorize|rendezvous))(?:\\?|$)':
        backend ?? 'http://127.0.0.1:3000',
      ...(backend
        ? {
            '/health': backend,
            '/.well-known': backend,
            '/mcp': backend,
            '/socket.io': { target: backend, ws: true },
          }
        : {}),
    },
  },
}))
