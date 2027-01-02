import { runInNewContext } from 'node:vm'
import { expect, test, vi } from 'vitest-runner'
import { bundleServiceWorker, serviceWorkerSource } from '../scripts/service-worker'

async function worker() {
  const handlers = new Map<string, (event: unknown) => void>()
  const showNotification = vi.fn().mockResolvedValue(undefined)
  const openWindow = vi.fn().mockResolvedValue(undefined)
  const close = vi.fn()
  const source = serviceWorkerSource(await bundleServiceWorker(), 'current', ['index.html'])
  runInNewContext(source, {
    URL,
    self: {
      addEventListener: (type: string, handler: (event: unknown) => void) =>
        handlers.set(type, handler),
      registration: { scope: 'https://ashbal.example.test/', showNotification },
      clients: { openWindow },
    },
  })

  const waitUntil = vi.fn<(task: Promise<unknown>) => void>()
  return { handlers, showNotification, openWindow, close, waitUntil }
}

test('a background push shows a private alert and opens the Messages inbox', async () => {
  const { handlers, showNotification, openWindow, close, waitUntil } = await worker()
  expect(handlers.has('push')).toBe(true)
  handlers.get('push')?.({
    data: { json: () => ({ language: 'ar', message: 'private fixture' }) },
    waitUntil,
  })
  await waitUntil.mock.calls.at(-1)?.[0]
  expect(showNotification).toHaveBeenCalledWith(
    'رسالة جديدة',
    expect.objectContaining({ tag: 'ashbal-direct-message', lang: 'ar' }),
  )
  expect(JSON.stringify(showNotification.mock.calls)).not.toContain('private fixture')

  handlers.get('notificationclick')?.({
    notification: { tag: 'ashbal-direct-message', close },
    waitUntil,
  })
  await waitUntil.mock.calls.at(-1)?.[0]
  expect(close).toHaveBeenCalledOnce()
  expect(openWindow).toHaveBeenCalledWith('https://ashbal.example.test/?page=app&view=messages')
})

test.each([
  ['ashbal-contact-review', 'ar', 'رسالة جديدة للمراجعة', 'review'],
  ['ashbal-contact-review', 'en', 'New message for review', 'review'],
  ['ashbal-contact-reply', 'ar', 'رسالة جديدة', 'contact'],
  ['ashbal-contact-reply', 'en', 'New message', 'contact'],
])(
  '%s in %s only displays generic text and opens the signed-in view',
  async (kind, language, title, view) => {
    const { handlers, showNotification, openWindow, close, waitUntil } = await worker()
    const data = { kind, language, message: 'private fixture', url: 'https://evil.example/' }
    handlers.get('push')?.({ data: { json: () => data }, waitUntil })
    await waitUntil.mock.calls.at(-1)?.[0]
    expect(showNotification).toHaveBeenCalledExactlyOnceWith(title, {
      tag: kind,
      lang: language,
      dir: language === 'ar' ? 'rtl' : 'ltr',
    })
    handlers.get('notificationclick')?.({ notification: { tag: kind, close, data }, waitUntil })
    await waitUntil.mock.calls.at(-1)?.[0]
    expect(close).toHaveBeenCalledOnce()
    expect(openWindow).toHaveBeenCalledExactlyOnceWith(
      'https://ashbal.example.test/?page=app&view=messages&messageView=' + view,
    )
  },
)
