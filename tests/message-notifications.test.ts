import { runInNewContext } from 'node:vm'
import { expect, test, vi } from 'vitest-runner'
import { bundleServiceWorker, serviceWorkerSource } from '../scripts/service-worker'

test('a background push shows a private alert and opens the Messages inbox', async () => {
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
