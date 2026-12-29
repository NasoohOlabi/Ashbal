import { afterEach, beforeEach, expect, test, vi } from 'vitest-runner'
import { accountFetch, newEditVersion } from '../src/accountRequest'
import { sessionFetch } from '../src/sessionFetch'

const origin = 'https://app.test:8443'
const request = vi.fn<typeof fetch>()

beforeEach(() => {
  vi.stubGlobal('window', { location: new URL(origin + '/app/') })
  vi.stubGlobal('fetch', request)
  request.mockReset().mockResolvedValue(Response.json({ saved: true }))
})

afterEach(() => vi.unstubAllGlobals())

test.each([
  'https://other.test/api/attendance/sync',
  'https://app.test/api/attendance/sync',
  'http://app.test:8443/api/attendance/sync',
  '//app.test.evil.test:8443/api/attendance/sync',
  'https://name@app.test:8443/api/attendance/sync',
  'https://:password@app.test:8443/api/attendance/sync',
  'blob:https://app.test:8443/uuid',
  'data:text/plain,unexpected',
  '/\\other.test/api/attendance/sync',
])('rejects the destination before sending any identity or edits to %s', async (url) => {
  const send = vi.fn<typeof fetch>()
  await expect(
    sessionFetch(url, { method: 'POST', headers: { 'X-User-Id': 'staff' }, body: '{}' }, send),
  ).rejects.toThrow(TypeError)
  expect(send).not.toHaveBeenCalled()
  expect(request).not.toHaveBeenCalled()
})

test('only GET and POST are allowed and redirects cannot be followed', async () => {
  const send = vi.fn<typeof fetch>().mockResolvedValue(Response.redirect('https://other.test/'))
  await expect(sessionFetch('/api/me', { method: 'PUT' }, send)).rejects.toThrow(TypeError)
  const signal = new AbortController().signal
  const response = await sessionFetch(
    '/api/me',
    { method: 'GET', redirect: 'follow', mode: 'cors', credentials: 'include', signal },
    send,
  )
  expect(response.status).toBe(302)
  expect(send).toHaveBeenCalledExactlyOnceWith(
    origin + '/api/me',
    expect.objectContaining({
      method: 'GET',
      mode: 'same-origin',
      credentials: 'same-origin',
      redirect: 'error',
      referrerPolicy: 'no-referrer',
      signal,
    }),
  )
  expect(request).not.toHaveBeenCalled()
})

test('direct account writes keep the supplied edit or the existing body-only retry identity', async () => {
  const path = '/api/attendance/sync'
  const body = { event: { id: crypto.randomUUID() } }
  const edit = newEditVersion('82')
  await accountFetch(path, 'staff', body, edit)
  await accountFetch(path, 'staff', body)
  expect(request).toHaveBeenCalledTimes(2)
  for (const [url, options] of request.mock.calls) {
    expect(url).toBe(origin + path)
    expect(options).toMatchObject({
      method: 'POST',
      credentials: 'same-origin',
      mode: 'cors',
      referrerPolicy: 'no-referrer',
      redirect: 'error',
      cache: 'no-store',
      body: JSON.stringify(body),
    })
    expect(new Headers(options?.headers).get('X-User-Id')).toBe('staff')
  }
  const [first, second] = request.mock.calls.map(([, options]) => new Headers(options?.headers))
  for (const [key, value] of Object.entries({ Id: edit.id, Time: edit.time, Base: '82' })) {
    expect(first.get('X-Edit-' + key)).toBe(value)
    expect(second.has('X-Edit-' + key)).toBe(false)
  }
})

test('invalid account paths and already cancelled writes never reach the network', async () => {
  await expect(accountFetch('//other.test/api/attendance/sync', 'staff', {})).rejects.toThrow(
    TypeError,
  )
  await expect(
    accountFetch('/api/attendance/sync', 'staff', {}, undefined, undefined, AbortSignal.abort()),
  ).rejects.toMatchObject({ name: 'AbortError' })
  expect(request).not.toHaveBeenCalled()
})
