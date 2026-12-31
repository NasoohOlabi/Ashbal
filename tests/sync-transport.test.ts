import { afterEach, expect, test, vi } from 'vitest-runner'
import { randomBytes } from 'node:crypto'
import { createServer } from 'node:http'
import { setTimeout as sleep } from 'node:timers/promises'
import { Pool } from 'pg'
import { Server } from 'socket.io'
import { io, type Socket } from 'socket.io-client'
import { z } from 'zod'
import { createWorkspaceRefresh, startWorkspaceRepair } from '@nasooholabi/sanad-core/realtime'
import { subscribeWorkspaceChanges } from '../src/syncStream'
import { createIdentity } from './integration-identity'
import { startIntegrationServer } from './integration-server'
import { startRustBackend } from './rust-backend-server'

// Only use a disposable, migrated database.
const databaseUrl = process.env.TEST_RAILWAY_DATABASE_URL
const rustBinary = process.env.TEST_RUST_SYNC_BINARY
const implementations = rustBinary ? ['Node', 'Rust'] : ['Node']
if (rustBinary && !databaseUrl) throw new Error('Rust parity requires TEST_RAILWAY_DATABASE_URL')
const integration = (databaseUrl ? test : test.skip).each(implementations)

afterEach(() => {
  vi.useRealTimers()
})

test('workspace refresh coalesces hints, trails an in-flight read and stops safely', async () => {
  vi.useFakeTimers()
  const first = Promise.withResolvers<void>()
  const second = Promise.withResolvers<void>()
  const refresh = vi.fn(() => Promise.resolve())
  refresh.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise)
  const { schedule, stop } = createWorkspaceRefresh(refresh)

  await vi.advanceTimersByTimeAsync(40)
  expect(refresh).not.toHaveBeenCalled()
  schedule()
  await vi.advanceTimersByTimeAsync(39)
  schedule()
  expect(refresh).not.toHaveBeenCalled()
  await vi.advanceTimersByTimeAsync(1)
  expect(refresh).toHaveBeenCalledTimes(1)

  schedule()
  schedule()
  await vi.advanceTimersByTimeAsync(40)
  expect(refresh).toHaveBeenCalledTimes(1)
  first.reject(new Error('Read failed'))
  await vi.advanceTimersByTimeAsync(39)
  expect(refresh).toHaveBeenCalledTimes(1)
  await vi.advanceTimersByTimeAsync(1)
  expect(refresh).toHaveBeenCalledTimes(2)

  schedule()
  stop()
  second.resolve()
  schedule()
  await vi.advanceTimersByTimeAsync(80)
  expect(refresh).toHaveBeenCalledTimes(2)

  const pending = createWorkspaceRefresh(refresh)
  pending.schedule()
  pending.stop()
  await vi.advanceTimersByTimeAsync(40)
  expect(refresh).toHaveBeenCalledTimes(2)
})

test('workspace repair checks every 30 seconds and defers connected refreshes from the latest request', () => {
  vi.useFakeTimers()
  let connected = false
  const refresh = vi.fn(() => repair.requested())
  const repair = startWorkspaceRepair(() => connected, refresh)

  vi.advanceTimersByTime(29_999)
  expect(refresh).not.toHaveBeenCalled()
  vi.advanceTimersByTime(30_001)
  expect(refresh).toHaveBeenCalledTimes(2)
  connected = true
  vi.advanceTimersByTime(30_000)
  repair.requested()
  vi.advanceTimersByTime(119_999)
  expect(refresh).toHaveBeenCalledTimes(2)
  vi.advanceTimersByTime(1)
  expect(refresh).toHaveBeenCalledTimes(3)
  repair.stop()
  connected = false
  vi.advanceTimersByTime(120_000)
  expect(refresh).toHaveBeenCalledTimes(3)
})

test('ledger hints refresh data but not grants, and cannot postpone grant repair', async () => {
  const http = createServer()
  // Keep Socket.IO's own heartbeat beyond this test's virtual repair window.
  const server = new Server(http, { pingInterval: 300_000 })
  await new Promise<void>((resolve) => http.listen(0, '127.0.0.1', resolve))
  const address = http.address()
  if (!address || typeof address === 'string') throw new Error('Missing server address')
  const previous = new Map(
    ['window', 'document', 'location'].map((key) => [
      key,
      Object.getOwnPropertyDescriptor(globalThis, key),
    ]),
  )
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] })
  const browser = Object.assign(new EventTarget(), { setTimeout, clearTimeout })
  Object.defineProperty(globalThis, 'window', { configurable: true, value: browser })
  Object.defineProperty(globalThis, 'document', {
    configurable: true,
    value: Object.assign(new EventTarget(), { visibilityState: 'visible' }),
  })
  Object.defineProperty(globalThis, 'location', {
    configurable: true,
    value: new URL(`http://127.0.0.1:${address.port}`),
  })
  let grant = 0
  let ledger = 0
  const stopGrant = subscribeWorkspaceChanges(
    'test',
    () => {
      grant++
    },
    { skipLedger: true },
  )
  const stopLedger = subscribeWorkspaceChanges('test', () => {
    ledger++
  })
  const until = async (condition: () => boolean, advance = 0) => {
    for (let i = 0; i < 100 && !condition(); i++) {
      await sleep(20)
      if (advance) await vi.advanceTimersByTimeAsync(advance)
    }
    expect(condition()).toBe(true)
  }
  try {
    await until(() => server.sockets.sockets.size === 1)
    await sleep(100)
    await vi.advanceTimersByTimeAsync(40)
    expect(grant).toBeGreaterThan(0)
    expect(ledger).toBeGreaterThan(0)
    const baseGrant = grant
    const baseLedger = ledger
    for (const elapsed of [30_000, 30_000, 30_000, 29_000]) {
      server.emit('workspace:changed', 'ledger')
      await sleep(70)
      await vi.advanceTimersByTimeAsync(elapsed)
    }
    expect(grant).toBe(baseGrant)
    expect(ledger).toBeGreaterThan(baseLedger)
    await vi.advanceTimersByTimeAsync(1000)
    expect(grant).toBeGreaterThan(baseGrant)
    const beforeUnknown = grant
    server.emit('workspace:changed', 'unknown')
    await until(() => grant > beforeUnknown, 40)
    const beforeEmpty = grant
    server.emit('workspace:changed')
    await until(() => grant > beforeEmpty, 40)
  } finally {
    stopGrant()
    stopLedger()
    server.close()
    http.closeAllConnections()
    for (const [key, descriptor] of previous) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor)
      else Reflect.deleteProperty(globalThis, key)
    }
  }
}, 10000)

async function connect(socket: Socket) {
  const result = Promise.withResolvers<string>()
  socket.once('connect', () => result.resolve('connected'))
  socket.once('connect_error', (error) => result.resolve(error.message))
  socket.connect()
  return result.promise
}

integration(
  '%s sockets deliver committed changes and recover a terminated listener',
  async (implementation) => {
    if (!databaseUrl) throw new Error('Disposable database required')
    const target = new URL(databaseUrl)
    target.searchParams.set('application_name', `sync-test-${crypto.randomUUID()}`)
    const pool = new Pool({ connectionString: databaseUrl })
    const teacherId = crypto.randomUUID()
    const password = 'synthetic-test-password'
    const phone = '+12025550419'
    const sockets: Socket[] = []
    let server: Awaited<ReturnType<typeof startIntegrationServer>> | undefined
    let relay: Awaited<ReturnType<typeof startRustBackend>> | undefined
    let userId: string | undefined
    try {
      userId = await createIdentity(pool, 'Synthetic Sync Teacher', password)
      await pool.query(
        "INSERT INTO teachers (id, auth_user_id, name, access_mode) VALUES ($1, $2, 'Sync Teacher', 'read_write')",
        [teacherId, userId],
      )
      await pool.query(
        "INSERT INTO app_accounts (auth_user_id, role, teacher_id, verified_phone) VALUES ($1, 'teacher', $2, $3)",
        [userId, teacherId, phone],
      )
      const triggerTables = await pool.query(
        `SELECT event_object_table FROM information_schema.triggers
         WHERE trigger_schema = 'public' AND trigger_name = 'notify_workspace_changed'
         GROUP BY event_object_table ORDER BY event_object_table`,
      )
      expect(triggerTables.rows.map((row) => row.event_object_table)).toEqual([
        'app_accounts',
        'course_enrollments',
        'courses',
        'events',
        'groups',
        'students',
        'teachers',
      ])
      const secret = randomBytes(32).toString('hex')
      server = await startIntegrationServer(
        implementation === 'Node' ? target.href : databaseUrl,
        secret,
      )
      const { origin } = server
      if (implementation === 'Rust' && rustBinary) {
        relay = await startRustBackend(rustBinary, target.href, origin, secret)
      }
      const socketOrigin = relay?.origin ?? origin
      async function listenerId() {
        const result = await pool.query(
          `SELECT pid FROM pg_stat_activity WHERE application_name = $1
           AND state = 'idle'
           AND query IN ('LISTEN wartaq_workspace_changed', 'LISTEN "wartaq_workspace_changed"')`,
          [target.searchParams.get('application_name')],
        )
        return z.number().optional().parse(result.rows[0]?.pid)
      }
      let firstPid = await listenerId()
      for (let attempt = 0; firstPid === undefined && attempt < 20; attempt++) {
        await sleep(25)
        firstPid = await listenerId()
      }
      expect(firstPid).toBeDefined()
      async function login() {
        const response = await fetch(`${origin}/api/auth/sign-in/phone`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', origin },
          body: JSON.stringify({ phone, password }),
        })
        expect(response.status).toBe(200)
        return response.headers
          .getSetCookie()
          .map((value) => value.split(';')[0])
          .join('; ')
      }
      function socket(
        transport: 'polling' | 'websocket',
        cookie: string,
        id: string,
        options: { upgrade?: boolean; extraAuth?: object; omitOrigin?: boolean } = {},
      ) {
        const client = io(socketOrigin, {
          transports: options.upgrade ? ['polling', 'websocket'] : [transport],
          extraHeaders: {
            ...(cookie ? { cookie } : {}),
            ...(options.omitOrigin ? {} : { origin }),
          },
          auth: { userId: id, ...options.extraAuth },
          autoConnect: false,
          reconnection: false,
          forceNew: true,
          timeout: 3000,
        })
        sockets.push(client)
        return client
      }
      const [firstCookie, secondCookie] = await Promise.all([login(), login()])
      expect(await connect(socket('websocket', firstCookie, crypto.randomUUID()))).toBe(
        'Unauthorized',
      )
      expect(
        await connect(
          socket('websocket', firstCookie, userId, { extraAuth: { unexpected: true } }),
        ),
      ).toBe('Unauthorized')
      expect(await connect(socket('websocket', firstCookie, ''))).toBe('Unauthorized')
      expect(await connect(socket('websocket', firstCookie, 'x'.repeat(129)))).toBe('Unauthorized')
      const pollingUrl = `${socketOrigin}/socket.io/?EIO=4&transport=polling`
      const forbiddenHeaders: Record<string, string>[] = [
        { cookie: firstCookie, origin: 'https://example.invalid' },
        { cookie: firstCookie, origin, 'sec-fetch-site': 'same-site' },
      ]
      for (const headers of forbiddenHeaders) {
        const denied = await fetch(pollingUrl, { headers })
        expect(denied.status).toBe(403)
        expect(await denied.text()).toBe('Forbidden')
      }
      const missingCookie = await fetch(pollingUrl)
      expect(missingCookie.status).toBe(403)
      expect(await missingCookie.json()).toEqual({ code: 4, message: {} })

      await pool.query(
        'UPDATE app_accounts SET invitation_request_id = $2, invitation_requires_setup = true WHERE auth_user_id = $1',
        [userId, crypto.randomUUID()],
      )
      expect(await connect(socket('websocket', firstCookie, userId))).toBe('Unauthorized')
      await pool.query(
        'UPDATE app_accounts SET invitation_request_id = NULL, invitation_requires_setup = false WHERE auth_user_id = $1',
        [userId],
      )

      const first = socket('websocket', firstCookie, userId)
      const second = socket('polling', secondCookie, userId, { omitOrigin: true })
      const upgrading = socket('polling', firstCookie, userId, { upgrade: true })
      const upgraded = Promise.withResolvers<string>()
      upgrading.io.once('open', () => {
        const engine = upgrading.io.engine
        if (engine.transport.name === 'websocket') upgraded.resolve(engine.transport.name)
        else engine.once('upgrade', (transport) => upgraded.resolve(transport.name))
      })
      expect(await Promise.all([connect(first), connect(second)])).toEqual([
        'connected',
        'connected',
      ])
      expect(await connect(upgrading)).toBe('connected')
      expect(await upgraded.promise).toBe('websocket')
      const clients = [first, second, upgrading]
      const hints: unknown[][] = []
      for (const client of clients)
        client.on('workspace:changed', (...args: unknown[]) => hints.push(args))
      const nextHint = (client: Socket) =>
        new Promise<void>((resolve) => client.once('workspace:changed', resolve))
      const signals = Promise.all(clients.map(nextHint))
      const writer = await pool.connect()
      try {
        await writer.query('BEGIN')
        await writer.query("UPDATE teachers SET name = 'Rolled back sync name' WHERE id = $1", [
          teacherId,
        ])
        await sleep(100)
        expect(hints).toEqual([])
        await writer.query('ROLLBACK')
      } finally {
        writer.release()
      }
      await pool.query("UPDATE teachers SET name = 'Committed sync name' WHERE id = $1", [
        teacherId,
      ])
      await signals
      expect(hints).toEqual([[], [], []])

      const ledgerSignals = Promise.all(clients.map(nextHint))
      await pool.query('UPDATE events SET payload = payload WHERE false')
      await ledgerSignals
      expect(hints.slice(3)).toEqual([['ledger'], ['ledger'], ['ledger']])

      const recovered = Promise.all(clients.map(nextHint))
      await pool.query('SELECT pg_terminate_backend($1, 2000)', [firstPid])
      expect(await listenerId()).toBeUndefined()
      await pool.query("UPDATE teachers SET name = 'Recovered sync name' WHERE id = $1", [
        teacherId,
      ])
      await recovered
      expect(hints.length).toBeGreaterThanOrEqual(6)
      expect(hints.slice(6).every((args) => args.length === 0)).toBe(true)
      const recoveredPid = await listenerId()
      expect(recoveredPid).toBeDefined()
      expect(recoveredPid).not.toBe(firstPid)
      const profile = await fetch(`${origin}/api/me`, {
        headers: { cookie: firstCookie, 'x-user-id': userId },
      })
      expect((await profile.json()).account.name).toBe('Recovered sync name')
      first.disconnect()
      const accessChanged = nextHint(second)
      await pool.query('UPDATE app_accounts SET active = false WHERE auth_user_id = $1', [userId])
      await accessChanged
      const deniedProfile = await fetch(`${origin}/api/me`, {
        headers: { cookie: secondCookie, 'x-user-id': userId },
      })
      expect(deniedProfile.status).toBe(403)
      expect(await connect(first)).toBe('Unauthorized')
      if (relay && process.platform !== 'win32') {
        expect(second.connected).toBe(true)
        await relay.close()
        expect(relay.child.exitCode).toBe(0)
      }
    } finally {
      for (const socket of sockets) socket.disconnect()
      await Promise.all([relay?.close(), server?.close()])
      if (userId) {
        await pool.query('DELETE FROM app_accounts WHERE auth_user_id = $1', [userId])
        await pool.query('DELETE FROM teachers WHERE id = $1', [teacherId])
        await pool.query('DELETE FROM neon_auth.session WHERE "userId" = $1', [userId])
        await pool.query('DELETE FROM neon_auth.account WHERE "userId" = $1', [userId])
        await pool.query('DELETE FROM neon_auth."user" WHERE id = $1', [userId])
      }
      await pool.end()
    }
  },
  20000,
)
