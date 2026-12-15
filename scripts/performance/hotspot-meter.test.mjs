import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { test } from 'node:test'
import { startMeter } from './meter.mjs'

test('one shaped link meters concurrent phones, isolates discovery and survives a WAN cut', async () => {
  const body = Buffer.alloc(64 * 1024, 97)
  const server = createServer((request, reply) => {
    reply.setHeader('x-ashbal-peers', '1')
    reply.setHeader('x-source', request.headers['x-forwarded-for'])
    reply.end(body)
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const meter = await startMeter(0, server.address().port, undefined, undefined, {
    disablePeers: true,
    forwardedFor: '192.0.2.1',
    latencyMs: 20,
    downloadBps: 1_000_000,
    uploadBps: 250_000,
  })
  const url = 'http://127.0.0.1:' + meter.port + '/api/notebook?focusView=private'
  try {
    const before = meter.snapshot()
    const start = performance.now()
    await Promise.all(
      Array.from({ length: 4 }, async () => {
        const response = await fetch(url)
        assert.equal(response.headers.get('x-ashbal-peers'), null)
        assert.equal(response.headers.get('x-source'), '192.0.2.1')
        assert.deepEqual(Buffer.from(await response.arrayBuffer()), body)
      }),
    )
    assert.ok(performance.now() - start >= 250)
    const delta = meter.delta(before)
    assert.equal(delta.requests, 4)
    assert.ok(delta.download > body.length * 4)
    assert.deepEqual(Object.keys(delta.routes), ['/api/notebook'])
    const active = meter.snapshot()
    meter.offline(true)
    await assert.rejects(fetch(url, { signal: AbortSignal.timeout(2000) }))
    assert.equal(meter.delta(active).requests, 0)
    meter.offline(false)
    assert.equal((await (await fetch(url)).arrayBuffer()).byteLength, body.length)
    assert.equal(meter.delta(active).requests, 1)
  } finally {
    await meter.close()
    server.closeAllConnections()
    server.close()
  }
})
