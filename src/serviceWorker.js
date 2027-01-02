import { createMessagePushHandlers } from '@nasooholabi/sanad-core/messaging'
import { createShellNavigation } from '@nasooholabi/sanad-core/worker'

// Vite supplies the scope, versioned cache name and public file list for this build.
// WebKit can evict Cache Storage with the worker, IndexedDB and pending saves
// still intact. Keep one independent copy of the exact public build per scope.
function withPublicFiles(mode, action) {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open(prefix + 'public-files', 1)
    let finished = false
    const finish = (result) => {
      finished = true
      clearTimeout(timer)
      resolve(result)
    }
    // A blocked or unavailable backup must not prevent a normal installation.
    const timer = setTimeout(() => finish(), 1000)
    open.onupgradeneeded = () => open.result.createObjectStore('files')
    open.onblocked = open.onerror = () => finish()
    open.onsuccess = () => {
      const db = open.result
      let tx
      try {
        if (finished) return
        tx = db.transaction('files', mode)
        tx.onabort = () => finish()
        const read = action(tx.objectStore('files'))
        tx.oncomplete = () => finish(read?.result)
      } catch (error) {
        tx?.abort()
        clearTimeout(timer)
        reject(error)
      } finally {
        db.close()
      }
    }
  })
}

async function savePublicFiles(cache) {
  // Read only the installation manifest. Runtime requests, credentials and
  // account data never enter this store. Do not fetch a second copy.
  const files = await Promise.all(
    urls.map(async (url) => {
      const response = await cache.match(url, { ignoreVary: true })
      if (response?.status !== 200 || response.url !== url || response.redirected)
        throw new Error('Missing public file')
      const headers = new Headers(response.headers)
      // Cache Storage has already decoded the server's Brotli or gzip body.
      headers.delete('content-encoding')
      headers.delete('content-length')
      headers.delete('transfer-encoding')
      return { url, headers: Array.from(headers), body: await response.arrayBuffer() }
    }),
  )
  await withPublicFiles('readwrite', (store) => {
    store.clear()
    for (const { url, headers, body } of files) store.put({ headers, body }, [cacheName, url])
  })
}

async function publicFile(url) {
  // Like the regular static cache, the canonical HTML is identical across
  // Origin and Accept-Encoding variants. Never use a previous build's HTML.
  try {
    const current = await (await caches.open(cacheName)).match(url, { ignoreVary: true })
    if (current) return current
  } catch {
    // Cache Storage may be temporarily inaccessible.
  }
  if (urls.includes(url)) {
    try {
      const saved = await withPublicFiles('readonly', (store) => store.get([cacheName, url]))
      if (saved?.body instanceof ArrayBuffer)
        return new Response(saved.body, { headers: saved.headers })
    } catch {
      // Continue to the normal fetch if neither storage API is available.
    }
  }
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(cacheName)
      const populate = () =>
        cache.addAll(
          urls.map(
            (url) => new Request(url, { priority: 'low', credentials: 'omit', redirect: 'error' }),
          ),
        )
      try {
        await populate()
      } catch (error) {
        // One interrupted asset rejects the entire atomic batch. Allow one
        // retry during rollout, keeping the previous worker on repeated failure.
        if (!self.navigator.onLine) throw error
        await new Promise((resolve) => setTimeout(resolve, 1000))
        await populate()
      }
      await savePublicFiles(cache).catch(() => {})
      await self.skipWaiting()
    })(),
  )
})
self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(
        keys
          .filter((key) => key.startsWith(prefix) && key !== cacheName)
          .slice(0, -1)
          .map((key) => caches.delete(key)),
      ),
    ),
  )
})
self.addEventListener('message', (event) => {
  const build = event.data
  if (build?.type !== 'ashbal-pwa-build-check' || typeof build.version !== 'string') return
  if (prefix + build.version !== cacheName) {
    event.source?.postMessage({ type: 'ashbal-pwa-update-ready' })
  }
})
const messages = createMessagePushHandlers({
  scope,
  tag: 'ashbal-direct-message',
  registration: self.registration,
  clients: self.clients,
})
const homeworkTag = 'ashbal-homework'
const reviewTag = 'ashbal-contact-review'
const replyTag = 'ashbal-contact-reply'
self.addEventListener('push', (event) => {
  let payload
  try {
    payload = event.data?.json()
  } catch {
    return messages.push(event)
  }
  const ar = payload?.language === 'ar'
  if (payload?.kind === reviewTag || payload?.kind === replyTag) {
    const title =
      payload.kind === reviewTag
        ? ar
          ? 'رسالة جديدة للمراجعة'
          : 'New message for review'
        : ar
          ? 'رسالة جديدة'
          : 'New message'
    event.waitUntil(
      self.registration.showNotification(title, {
        tag: payload.kind,
        lang: ar ? 'ar' : 'en',
        dir: ar ? 'rtl' : 'ltr',
      }),
    )
    return
  }
  if (payload?.kind !== homeworkTag) return messages.push(event)
  event.waitUntil(
    self.registration.showNotification(ar ? 'تذكير بالواجب' : 'Homework reminder', {
      body: ar
        ? 'أكمل مسودة اليوم واحفظها قبل نهاية اليوم.'
        : 'Finish and save today’s homework before the day ends.',
      tag: homeworkTag,
      dir: ar ? 'rtl' : 'ltr',
    }),
  )
})
self.addEventListener('notificationclick', (event) => {
  const tag = event.notification.tag
  let destination
  if (tag === homeworkTag) destination = '?page=app&view=homework'
  else if (tag === reviewTag) destination = '?page=app&view=messages&messageView=review'
  else if (tag === replyTag) destination = '?page=app&view=messages&messageView=contact'
  else return messages.notificationclick(event)
  event.notification.close()
  event.waitUntil(self.clients.openWindow(new URL(destination, scope).href))
})

const appNavigation = createShellNavigation({ scope, keys: appNavigationKeys })
self.addEventListener('fetch', (event) => {
  const request = event.request
  const url = new URL(request.url)
  if (
    request.method !== 'GET' ||
    url.origin !== scope.origin ||
    request.headers.has('Authorization')
  )
    return
  if (request.mode === 'navigate') {
    const stationPath = url.pathname === '/attendance-station' && !url.search
    if (!stationPath && !appNavigation(url)) return
    event.respondWith(
      (async () => {
        if (!self.navigator.onLine) {
          const local = await publicFile(index)
          if (local) return local
        }
        const controller = new AbortController()
        const timeout = setTimeout(() => controller.abort(), 1000)
        try {
          const response = await fetch(request, { signal: controller.signal, cache: 'no-cache' })
          return response.status >= 500 ? ((await publicFile(index)) ?? response) : response
        } catch (error) {
          return (await publicFile(index)) || Promise.reject(error)
        } finally {
          clearTimeout(timeout)
        }
      })(),
    )
    return
  }
  if (
    !url.search &&
    (urls.includes(url.href) || url.pathname.startsWith(new URL('assets/', scope).pathname))
  ) {
    event.respondWith(
      (async () => {
        const current = await publicFile(url.href)
        if (current) return current
        try {
          const previous = (await caches.keys()).filter(
            (key) => key.startsWith(prefix) && key !== cacheName,
          )
          for (const key of previous) {
            const cached = await (await caches.open(key)).match(request, { ignoreVary: true })
            if (cached) return cached
          }
        } catch {
          // The network may still have the requested static file.
        }
        return fetch(request)
      })(),
    )
  }
})
