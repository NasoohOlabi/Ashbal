import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer, request } from 'node:http'
import { test } from 'vitest-runner'
import { startMeter, startOfflineMeter } from '../scripts/performance/meter.mjs'

// A deliberately interrupted socket may report ECONNRESET just before close
// on Windows. events.once rejects on that error and misses the close event.
function expectDisconnect(socket) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Socket did not close')), 1500)
    socket.once('error', (error) => {
      if (error.code !== 'ECONNRESET') reject(error)
    })
    socket.once('close', () => {
      clearTimeout(timer)
      resolve()
    })
  })
}

test('disconnect interrupts an in-flight response and a socket upgrade, then allows recovery', async () => {
  const origin = createServer((req, res) => {
    if (req.url === '/pending') res.write(Buffer.alloc(256 * 1024))
    else res.end('online')
  })
  origin.on('upgrade', (_req, socket) => {
    socket.write(
      'HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n',
    )
  })
  origin.listen(0, '127.0.0.1')
  await once(origin, 'listening')
  const meter = await startMeter(0, origin.address().port)
  const url = 'http://127.0.0.1:' + meter.port
  try {
    const connection = once(origin, 'connection')
    const pending = await fetch(url + '/pending')
    const [download] = await connection
    const client = request(url, { headers: { Connection: 'Upgrade', Upgrade: 'websocket' } })
    client.end()
    const [, socket] = await once(client, 'upgrade')
    const closed = expectDisconnect(socket)
    const interrupted = assert.rejects(pending.text())
    const released = expectDisconnect(download)
    meter.disconnect()
    await Promise.all([interrupted, closed, released])
    assert.equal(download.destroyed, true)
    assert.equal(socket.destroyed, true)
    assert.equal(meter.samples[0].finished, false)
    assert.equal(await (await fetch(url + '/again')).text(), 'online')
  } finally {
    await meter.close()
    origin.close()
  }
})

test('shutdown closes the origin connection even after the browser finished its response', async () => {
  const origin = createServer((_req, reply) => reply.end('confirmed'))
  origin.listen(0, '127.0.0.1')
  await once(origin, 'listening')
  const meter = await startMeter(0, origin.address().port)
  try {
    const connection = once(origin, 'connection')
    let closed
    try {
      const response = await fetch('http://127.0.0.1:' + meter.port + '/notebook')
      assert.equal(await response.text(), 'confirmed')
      const [socket] = await connection
      closed = once(socket, 'close', { signal: AbortSignal.timeout(1500) })
    } finally {
      await meter.close()
    }
    await closed
    assert.equal(meter.samples[0].finished, true)
  } finally {
    origin.close()
    origin.closeAllConnections()
  }
})

test('lose one committed reply and compare each retry without recording the body', async () => {
  const commits = []
  const origin = createServer(async (req, res) => {
    let value = ''
    for await (const chunk of req) value += chunk
    if (req.method === 'POST' && req.url === '/sync') commits.push(value)
    res.end('confirmed')
  })
  origin.listen(0, '127.0.0.1')
  await once(origin, 'listening')
  const meter = await startOfflineMeter(0, origin.address().port)
  const url = 'http://127.0.0.1:' + meter.port
  const headers = { Connection: 'close' }
  const post = (body) => fetch(url + '/sync', { method: 'POST', body, headers })
  try {
    const replay = meter.dropFirstReply('/sync')
    await assert.rejects(post('offline'))
    meter.connect()
    assert.equal(await (await fetch(url + '/sync', { headers })).text(), 'confirmed')
    assert.equal((await fetch(url + '/other', { method: 'POST', headers })).status, 200)
    assert.equal(replay.attempts, 0)
    await assert.rejects(post('original mark'))
    assert.deepEqual(commits, ['original mark'])
    assert.deepEqual(replay, { firstStatus: 200, attempts: 1, samePayload: true })
    assert.equal(await (await post('original mark')).text(), 'confirmed')
    assert.deepEqual(replay, { firstStatus: 200, attempts: 2, samePayload: true })
    assert.equal((await post('different mark')).status, 200)
    assert.equal((await post('original mark')).status, 200)
    assert.deepEqual(replay, { firstStatus: 200, attempts: 4, samePayload: false })
    assert.equal(meter.samples.filter((request) => request.responseDropped).length, 1)
    assert.doesNotMatch(JSON.stringify({ replay, samples: meter.samples }), /original mark/)
    meter.disconnect()
    meter.connect()
    assert.equal((await post('next case')).status, 200)
    assert.equal(replay.attempts, 4)
  } finally {
    await meter.close()
    origin.close()
    origin.closeAllConnections()
  }
})

test('closing a stalled context cannot release a retry into the next fixture', async () => {
  let commits = 0
  const origin = createServer((req, res) => {
    if (req.method === 'POST') commits++
    res.end('online')
  })
  origin.listen(0, '127.0.0.1')
  await once(origin, 'listening')
  const meter = await startOfflineMeter(0, origin.address().port)
  const url = 'http://127.0.0.1:' + meter.port
  const save = () => fetch(url + '/api/save', { method: 'POST', signal: AbortSignal.timeout(3000) })
  try {
    meter.connect()
    meter.stall()
    assert.equal(await (await fetch(url + '/app')).text(), 'online')
    const held = assert.rejects(save())
    const deadline = AbortSignal.timeout(1500)
    while (!meter.samples.some((s) => s.fault === 'stalled')) {
      deadline.throwIfAborted()
      await new Promise((resolve) => setImmediate(resolve))
    }
    // Firefox can retry on a new socket once the held request is destroyed.
    meter.disconnect()
    await held
    await assert.rejects(save())
    assert.equal(commits, 0)
    assert.equal(meter.samples.at(-1).fault, 'offline')
    meter.connect()
    assert.equal(await (await save()).text(), 'online')
    assert.equal(commits, 1)
  } finally {
    await meter.close()
    origin.close()
    origin.closeAllConnections()
  }
})
