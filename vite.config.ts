import { createHash } from 'node:crypto'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { defineConfig, type Plugin } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { loadSite, siteAssets } from './scripts/site.ts'
import { siteDescription } from './shared/site.ts'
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

function branding(): Plugin {
  const selected = loadSite()
  const { profile, palette } = selected
  const files = siteAssets(selected)
  return {
    name: 'site-profile',
    config: () => ({ resolve: { alias: { '#site-profile': selected.path } } }),
    generateBundle() {
      for (const [fileName, source] of files) this.emitFile({ type: 'asset', fileName, source })
    },
    configureServer(server) {
      server.middlewares.use((request, response, next) => {
        const name = request.url?.split('?')[0].slice(1) ?? ''
        const bytes = files.get(name)
        if (!bytes) return next()
        response.setHeader(
          'Content-Type',
          name.endsWith('.webmanifest')
            ? 'application/manifest+json'
            : name.endsWith('.svg')
              ? 'image/svg+xml'
              : name.endsWith('.ico')
                ? 'image/x-icon'
                : 'image/png',
        )
        response.end(bytes)
      })
    },
    transformIndexHtml(html) {
      const fields: Record<string, string> = {
        PALETTE: profile.palette,
        MARK: profile.markShape,
        BAR: palette.bar,
        DARK: palette.dark,
        TITLE: profile.nameAr,
        SHORT: profile.shortNameAr,
        DESCRIPTION: siteDescription(profile.nameAr, true),
      }
      return html
        .replace(/%SITE_([A-Z]+)%/g, (_, key) => fields[key])
        .replace(
          '<!-- site icons -->',
          `
        <link rel="manifest" href="./manifest.webmanifest" />
        <link rel="icon" href="./favicon.svg" type="image/svg+xml" />
        <link rel="icon" href="./favicon-32x32.png" sizes="32x32" type="image/png" />
        <link rel="icon" href="./favicon-16x16.png" sizes="16x16" type="image/png" />
        <link rel="apple-touch-icon" href="./apple-touch-icon-180x180.png" />`,
        )
    },
  }
}

function pwa(): Plugin {
  return {
    name: 'pwa-service-worker',
    enforce: 'post',
    apply: 'build',
    generateBundle(_options, bundle) {
      const files = publicAssets('public').sort()
      const worker = readFileSync('src/serviceWorker.js', 'utf8')
      const hash = createHash('sha256').update(worker)
      for (const file of files) hash.update(file).update(readFileSync(join('public', file)))
      for (const [name, output] of Object.entries(bundle).sort(([a], [b]) => a.localeCompare(b))) {
        if (legacyIcons.has(name) || !/\.(?:html|js|css|woff2|svg|png|webmanifest)$/.test(name))
          continue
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
${worker}
`
      this.emitFile({ type: 'asset', fileName: 'sw.js', source })
    },
  }
}

const backend = process.env.ASHBAL_DEV_BACKEND

export default defineConfig(({ mode }) => ({
  base: './',
  build: { reportCompressedSize: mode !== 'verification' },
  plugins: [
    branding(),
    pwa(),
    react(),
    tailwindcss(),
    ...(mode === 'verification'
      ? [
          {
            name: 'verification-preview',
            configurePreviewServer(server) {
              // Avoid a gzip stream per asset on loopback. CI checks compression on the Rust image.
              server.middlewares.use('/assets', (request, _response, next) => {
                request.headers['accept-encoding'] = 'identity'
                next()
              })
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
