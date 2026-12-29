import { runInNewContext } from 'node:vm'
import { expect, test, vi } from 'vitest-runner'
import { bundleServiceWorker, serviceWorkerSource } from '../scripts/service-worker'

async function worker() {
  const handlers = new Map<string, (event: unknown) => void>()
  const showNotification = vi.fn().mockResolvedValue(undefined)
  const openWindow = vi.fn().mockResolvedValue(undefined)
  const fetch = vi.fn().mockRejectedValue(new Error('offline'))
  const cached = new Response('public shell')
  const cache = {
    match: vi.fn().mockResolvedValue(cached),
    addAll: vi.fn().mockResolvedValue(undefined),
  }
  const caches = { open: vi.fn().mockResolvedValue(cache), keys: vi.fn().mockResolvedValue([]) }
  const source = serviceWorkerSource(await bundleServiceWorker(), 'current', ['index.html'])
  runInNewContext(source, {
    URL,
    Request,
    Headers,
    Response,
    AbortController,
    setTimeout,
    clearTimeout,
    caches,
    fetch,
    self: {
      navigator: { onLine: true },
      skipWaiting: vi.fn().mockResolvedValue(undefined),
      addEventListener: (type: string, handler: (event: unknown) => void) =>
        handlers.set(type, handler),
      registration: { scope: 'https://ashbal.example.test/', showNotification },
      clients: { openWindow },
    },
  })
  return { handlers, showNotification, openWindow, fetch, caches, cached, cache }
}

function request(url: string, mode = 'navigate', headers = new Headers()) {
  return { url, mode, headers, method: 'GET' }
}

test('homework reminders show fixed private copy and only open homework', async () => {
  const { handlers, showNotification, openWindow } = await worker()
  const waitUntil = vi.fn<(task: Promise<unknown>) => void>()
  const data = {
    kind: 'ashbal-homework',
    language: 'ar',
    url: 'https://evil.example/',
    answers: 'private',
  }
  handlers.get('push')?.({ data: { json: () => data }, waitUntil })
  await waitUntil.mock.calls.at(-1)?.[0]
  expect(showNotification).toHaveBeenCalledWith(
    'تذكير بالواجب',
    expect.objectContaining({ tag: data.kind, dir: 'rtl' }),
  )
  expect(JSON.stringify(showNotification.mock.calls)).not.toContain('private')
  handlers.get('notificationclick')?.({
    notification: { tag: data.kind, close: vi.fn(), data },
    waitUntil,
  })
  await waitUntil.mock.calls.at(-1)?.[0]
  expect(openWindow).toHaveBeenCalledWith('https://ashbal.example.test/?page=app&view=homework')
})

test('malformed pushes remain private and notification clicks ignore untrusted destinations', async () => {
  const { handlers, showNotification, openWindow } = await worker()
  const waitUntil = vi.fn<(task: Promise<unknown>) => void>()
  handlers.get('push')?.({
    data: {
      json: () => {
        throw new Error('invalid')
      },
    },
    waitUntil,
  })
  await waitUntil.mock.calls.at(-1)?.[0]
  expect(showNotification).toHaveBeenCalledExactlyOnceWith(
    'New message',
    expect.objectContaining({ tag: 'ashbal-direct-message' }),
  )
  const close = vi.fn()
  handlers.get('notificationclick')?.({
    notification: { tag: 'other', close, data: { url: 'https://evil.example/' } },
    waitUntil,
  })
  expect(close).not.toHaveBeenCalled()
  handlers.get('notificationclick')?.({
    notification: { tag: 'ashbal-direct-message', close, data: { url: 'https://evil.example/' } },
    waitUntil,
  })
  await waitUntil.mock.calls.at(-1)?.[0]
  expect(openWindow).toHaveBeenCalledExactlyOnceWith(
    'https://ashbal.example.test/?page=app&view=messages',
  )
})

test('worker only serves public shell for allowed navigation, including network failure', async () => {
  const { handlers, fetch, cached } = await worker()
  const respondWith = vi.fn<(task: Promise<Response>) => void>()
  const handle = (input: ReturnType<typeof request>) =>
    handlers.get('fetch')?.({ request: input, respondWith })
  for (const input of [
    request('https://evil.example/?page=app'),
    request('https://ashbal.example.test/?page=app&page=app'),
    request('https://ashbal.example.test/?page=app&token=secret'),
    request('https://ashbal.example.test/api/messages/direct/rooms', 'cors'),
    request(
      'https://ashbal.example.test/?page=app',
      'navigate',
      new Headers({ Authorization: 'secret' }),
    ),
  ])
    handle(input)
  expect(respondWith).not.toHaveBeenCalled()
  handle(request('https://ashbal.example.test/?page=app&view=messages'))
  expect(respondWith).toHaveBeenCalledOnce()
  await expect(respondWith.mock.calls[0][0]).resolves.toBe(cached)
  expect(fetch).toHaveBeenCalledOnce()
})

test('worker preserves the old build-check protocol during overlapping checks', async () => {
  const { handlers } = await worker()
  const postMessage = vi.fn()
  handlers.get('message')?.({
    data: { type: 'ashbal-pwa-build-check', version: 'current' },
    source: { postMessage },
  })
  handlers.get('message')?.({
    data: { type: 'ashbal-pwa-build-check', version: 'old' },
    source: { postMessage },
  })
  handlers.get('message')?.({ data: { type: 'other', version: 'old' }, source: { postMessage } })
  expect(postMessage).toHaveBeenCalledExactlyOnceWith({ type: 'ashbal-pwa-update-ready' })
})

test('installation fetches only public manifest files without credentials or redirects', async () => {
  const { handlers, cache } = await worker()
  const waitUntil = vi.fn<(task: Promise<unknown>) => void>()
  handlers.get('install')?.({ waitUntil })
  await waitUntil.mock.calls[0][0]
  expect(cache.addAll).toHaveBeenCalledOnce()
  const [file] = cache.addAll.mock.calls[0][0] as Request[]
  expect(file.url).toBe('https://ashbal.example.test/index.html')
  expect(file.credentials).toBe('omit')
  expect(file.redirect).toBe('error')
})
