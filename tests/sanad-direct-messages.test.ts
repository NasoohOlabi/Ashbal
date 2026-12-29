import { afterEach, beforeEach, expect, test, vi } from 'vitest-runner'

const userId = 'synthetic-login'
const peerId = crypto.randomUUID()
const message = {
  id: crypto.randomUUID(),
  sequence: 17,
  body: 'Synthetic message',
  senderName: 'Writer',
  mine: true,
  createdAt: new Date().toISOString(),
}
const room = { peerId, peerName: 'Other user', canPost: true }
const transport = vi.fn<typeof fetch>()
let controller: AbortController
let api: typeof import('../src/messaging/directMessagesApi')
let denied: Array<{ userId: string; status: number }>
const session = () => ({ userId, signal: controller.signal })

beforeEach(async () => {
  controller = new AbortController()
  denied = []
  vi.stubGlobal(
    'window',
    Object.assign(new EventTarget(), { location: new URL('http://localhost/') }),
  )
  vi.stubGlobal('fetch', transport.mockReset())
  const { AccessDeniedEvent } = await import('../src/neon')
  window.addEventListener(AccessDeniedEvent.eventName, (event) => {
    if (event instanceof AccessDeniedEvent)
      denied.push({ userId: event.userId, status: event.status })
  })
  api = await import('../src/messaging/directMessagesApi')
})

afterEach(() => vi.unstubAllGlobals())

test('direct history keeps cursors and identity separate and rejects an out-of-range response', async () => {
  const page = { messages: [message], hasMore: false }
  transport.mockImplementation(async () => Response.json(page))
  await expect(api.readDirectHistory(session(), peerId, { after: 16 })).resolves.toEqual(page)
  await expect(api.readDirectHistory(session(), peerId, { before: 18 })).resolves.toEqual(page)
  await expect(api.readDirectHistory(session(), peerId, { before: 17 })).rejects.toThrow()
  const [next, previous] = transport.mock.calls
  expect(next[0]).toBe(`/api/messages/direct/history?peerId=${peerId}&after=16&wait=1`)
  expect(previous[0]).toBe(`/api/messages/direct/history?peerId=${peerId}&before=18`)
  for (const [, init] of transport.mock.calls) {
    expect(new Headers(init?.headers).get('X-User-Id')).toBe(userId)
    expect(init).toMatchObject({
      method: 'GET',
      cache: 'no-store',
      credentials: 'same-origin',
      redirect: 'error',
    })
  }
})

test('an inbox accepts only Ashbal contact roles and the requested room', async () => {
  transport.mockResolvedValueOnce(Response.json({ rooms: [{ ...room, peerRole: 'teacher' }] }))
  await expect(api.readDirectContacts(session())).resolves.toEqual([
    { ...room, peerRole: 'teacher' },
  ])
  transport.mockResolvedValueOnce(
    Response.json({ rooms: [{ ...room, peerRole: 'administrator' }] }),
  )
  await expect(api.readDirectContacts(session())).rejects.toThrow()
  transport.mockResolvedValueOnce(Response.json({ room: { ...room, peerId: crypto.randomUUID() } }))
  await expect(api.readDirectRoom(session(), peerId)).rejects.toThrow()
})

test('a lost send has no automatic retry and an explicit retry keeps the original draft identity', async () => {
  const draft = { id: message.id, body: message.body }
  transport.mockRejectedValueOnce(new TypeError('Connection lost'))
  await expect(api.sendDirectMessage(session(), peerId, draft)).rejects.toThrow('Connection lost')
  expect(transport).toHaveBeenCalledTimes(1)
  transport.mockResolvedValueOnce(Response.json({ message }))
  await expect(api.sendDirectMessage(session(), peerId, draft)).resolves.toEqual(message)
  expect(transport).toHaveBeenCalledTimes(2)
  for (const [url, init] of transport.mock.calls) {
    expect(url).toBe('/api/messages/direct/send')
    expect(init?.method).toBe('POST')
    expect(JSON.parse(String(init?.body))).toEqual({ peerId, ...draft })
  }
  for (const changed of [{ mine: false }, { id: crypto.randomUUID() }, { body: 'Different' }]) {
    transport.mockResolvedValueOnce(Response.json({ message: { ...message, ...changed } }))
    await expect(api.sendDirectMessage(session(), peerId, draft)).rejects.toThrow()
  }
})

for (const path of ['rooms', 'push'] as const) {
  const read = () =>
    path === 'rooms' ? api.readDirectRooms(session()) : api.readPushKey(session())
  test(`${path} treats a 403 as local and announces a 401 only for the active account`, async () => {
    transport.mockResolvedValueOnce(new Response(null, { status: 403 }))
    await expect(read()).rejects.toMatchObject({ status: 403 })
    expect(denied).toEqual([])
    transport.mockResolvedValueOnce(new Response(null, { status: 401 }))
    await expect(read()).rejects.toMatchObject({ status: 401 })
    expect(denied).toEqual([{ userId, status: 401 }])
  })

  test(`${path} discards a late 401 after the viewer leaves`, async () => {
    const pending = Promise.withResolvers<Response>()
    transport.mockReturnValueOnce(pending.promise)
    const result = read()
    controller.abort()
    pending.resolve(new Response(null, { status: 401 }))
    await expect(result).rejects.toMatchObject({ name: 'AbortError' })
    expect(denied).toEqual([])
  })
}

test('push opt-in keeps the subscription expiration and chosen language in the POST body', async () => {
  const subscription = {
    endpoint: 'https://push.invalid/synthetic',
    expirationTime: 12345,
    keys: { auth: 'test', p256dh: 'test' },
  }
  transport.mockResolvedValueOnce(Response.json({ enabled: true }))
  await expect(
    api.setPushSubscription(session(), { action: 'enable', subscription, language: 'ar' }),
  ).resolves.toBe(true)
  const [[url, init]] = transport.mock.calls
  expect(url).toBe('/api/messages/direct/push')
  expect(init).toMatchObject({
    method: 'POST',
    credentials: 'same-origin',
    redirect: 'error',
    cache: 'no-store',
  })
  expect(JSON.parse(String(init?.body))).toEqual({ action: 'enable', subscription, language: 'ar' })
})
