import { readdir, readFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { extname, join, relative } from 'node:path'
import { Server } from 'socket.io'
import { expect, type Page } from '@playwright/test'

const userId = '10000000-0000-4000-8000-000000000001'
const name = 'Synthetic Teacher'
const contentTypes: Record<string, string> = {
  '.css': 'text/css',
  '.html': 'text/html',
  '.ico': 'image/x-icon',
  '.js': 'text/javascript',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.webmanifest': 'application/manifest+json',
  '.webp': 'image/webp',
  '.woff2': 'font/woff2',
}

// waitForFunction treats a promise as truthy even when it resolves to false.
// Poll the resolved state before reloading or switching the fixture's build.
export async function waitForActivation(page: Page, timeout: number) {
  await expect
    .poll(
      () =>
        page.evaluate(async () => (await navigator.serviceWorker.getRegistration())?.active?.state),
      { timeout },
    )
    .toBe('activated')
}

export async function startDeploymentFixture(directory: string, { signedIn = true } = {}) {
  const files = new Map<string, Buffer>()
  const entries = await readdir(directory, { recursive: true, withFileTypes: true })
  for (const entry of entries) {
    if (!entry.isFile()) continue
    const file = join(entry.parentPath, entry.name)
    files.set(relative(directory, file).replaceAll('\\', '/'), await readFile(file))
  }
  const index = files.get('index.html')?.toString()
  const worker = files.get('sw.js')?.toString()
  if (!index?.includes('</head>') || !worker?.includes('const urls = [')) {
    throw new Error('Expected the Ashbal HTML and precaching worker from a Vite build')
  }
  const revisions = (['one', 'two'] as const).map((version) => {
    const asset = `assets/deployment-${version}.js`
    const versionedWorker = worker.replace(/(const cacheName = prefix \+ ".+?)"/, `$1-${version}"`)
    if (versionedWorker === worker) throw new Error('Expected an Ashbal worker cache version')
    return {
      index: index
        .replace(/(name="ashbal-pwa-build" content="[^"]+)"/, `$1-${version}"`)
        .replace(
          '</head>',
          `<meta name="test-version" content="${version}"><script src="/${asset}" defer></script></head>`,
        ),
      worker: versionedWorker.replace('const urls = [', `const urls = ["${asset}",`),
      asset,
      script: `document.documentElement.dataset.deploymentAssetVersion = '${version}'`,
    }
  })
  let revision = revisions[0]
  let releaseAsset: (() => void) | undefined
  let assetGate: Promise<void> | undefined
  let downloadFailures = 0
  let connections = 0
  const requests: { method: string; path: string }[] = []
  const now = new Date().toISOString()
  const session = {
    user: {
      id: userId,
      name,
      email: 'deploy@example.test',
      emailVerified: true,
      createdAt: now,
      updatedAt: now,
    },
    session: {
      id: 'synthetic-session',
      userId,
      token: 'synthetic',
      expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
      createdAt: now,
      updatedAt: now,
    },
  }
  const account = {
    id: userId,
    name,
    role: 'teacher',
    canRead: true,
    canWrite: true,
    expiresAt: null,
  }
  const server = createServer(async (request, response) => {
    const { pathname } = new URL(request.url ?? '/', 'http://localhost')
    if (pathname.startsWith('/api/')) {
      const path = pathname.slice('/api/'.length)
      const data =
        path === 'auth/get-session'
          ? signedIn
            ? session
            : null
          : path === 'me' && signedIn && request.headers['x-user-id'] === userId
            ? { account }
            : path === 'public/dawn-attendance-journey'
              ? { dates: [], patterns: {} }
              : undefined
      response
        .writeHead(data === undefined ? 401 : 200, {
          'content-type': 'application/json',
          'cache-control': 'no-store',
        })
        .end(JSON.stringify(data ?? null))
      return
    }
    const file = pathname.slice(1) || 'index.html'
    if (assetGate && file === revisions[1].asset) {
      await assetGate
      if (downloadFailures > 0) {
        downloadFailures--
        response.writeHead(503, { 'cache-control': 'no-store' }).end()
        return
      }
    }
    const body =
      file === 'index.html'
        ? revision.index
        : file === 'sw.js'
          ? revision.worker
          : file === revision.asset
            ? revision.script
            : files.get(file)
    if (body === undefined) {
      response.writeHead(404).end()
      return
    }
    response
      .writeHead(200, {
        'content-type': contentTypes[extname(file)] ?? 'application/octet-stream',
        'cache-control': file.startsWith('assets/')
          ? 'public, max-age=31536000, immutable'
          : 'no-cache',
      })
      .end(body)
  })
  const io = new Server(server)
  io.use((socket, next) =>
    next(
      signedIn && socket.handshake.auth.userId === userId ? undefined : new Error('Unauthorized'),
    ),
  )
  io.on('connection', () => connections++)
  server.on('request', (request) => {
    requests.push({
      method: request.method ?? '',
      path: new URL(request.url ?? '/', 'http://localhost').pathname,
    })
  })
  server.on('upgrade', (request) => {
    requests.push({
      method: 'UPGRADE',
      path: new URL(request.url ?? '/', 'http://localhost').pathname,
    })
  })
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('Missing fixture listen address')
  const reconnect = () => {
    for (const socket of io.sockets.sockets.values()) socket.conn.close()
  }
  return {
    origin: `http://127.0.0.1:${address.port}`,
    requests,
    get connections() {
      return connections
    },
    reconnect,
    holdDownload({ failures = 0 } = {}) {
      downloadFailures = failures
      assetGate = new Promise<void>((resolve) => {
        releaseAsset = resolve
      })
      return () => releaseAsset?.()
    },
    deploy({ disconnect = true } = {}) {
      revision = revisions[1]
      if (disconnect) reconnect()
    },
    async close() {
      releaseAsset?.()
      server.closeAllConnections()
      await io.close()
    },
  }
}
