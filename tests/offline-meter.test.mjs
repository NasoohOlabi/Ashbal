import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer, request } from 'node:http'
import { test } from 'vitest-runner'
import { startMeter } from '../scripts/performance/meter.mjs'

test('disconnect interrupts an in-flight response and a socket upgrade, then allows recovery', async () => {
  const origin = createServer((req, res) => {
    if (req.url === '/pending') res.write('partial response')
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
    const pending = await fetch(url + '/pending')
    const client = request(url, { headers: { Connection: 'Upgrade', Upgrade: 'websocket' } })
    client.end()
    const [, socket] = await once(client, 'upgrade')
    const closed = once(socket, 'close')
    const interrupted = assert.rejects(pending.text())
    meter.disconnect()
    await Promise.all([interrupted, closed])
    assert.equal(meter.samples[0].finished, false)
    assert.equal(await (await fetch(url + '/again')).text(), 'online')
  } finally {
    await meter.close()
    origin.close()
  }
})
