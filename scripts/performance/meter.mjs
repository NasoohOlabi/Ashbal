import { createServer, request as httpRequest } from 'node:http'
import { connect, createServer as tcpServer } from 'node:net'
import { once } from 'node:events'

function headerBlock(start, rawHeaders) {
  let lines = start + '\r\n'
  for (let index = 0; index < rawHeaders.length; index += 2)
    lines += rawHeaders[index] + ': ' + rawHeaders[index + 1] + '\r\n'
  return lines + '\r\n'
}

// A single full-duplex uplink for all phones, including WebSocket traffic.
// Queue serialization across sockets, then add propagation once per direction.
// WebRTC stays on the LAN and never enters this loopback proxy.
async function sharedUplink(port, target, { latencyMs, downloadBps, uploadBps }) {
  const sockets = new Set()
  let offline = false
  function direction(rate) {
    let available = 0
    return (source, destination) => {
      // One FIFO per socket preserves byte order even when timers round to the same ms.
      const queue = []
      let timer
      function drain() {
        while (queue.length && queue[0].at <= performance.now()) {
          const { chunk } = queue.shift()
          if (chunk) destination.write(chunk)
          else destination.end()
        }
        timer = queue.length ? setTimeout(drain, queue[0].at - performance.now()) : undefined
      }
      function enqueue(chunk) {
        if (destination.destroyed) return
        available = Math.max(performance.now(), available) + (1000 * (chunk?.length ?? 0)) / rate
        queue.push({ chunk, at: available + latencyMs / 2 })
        if (!timer) drain()
      }
      source.on('data', enqueue)
      source.on('end', () => enqueue())
      destination.on('close', () => {
        clearTimeout(timer)
        if (!destination.readableEnded) source.destroy()
      })
    }
  }
  const up = direction(uploadBps)
  const down = direction(downloadBps)
  const server = tcpServer({ allowHalfOpen: true }, (client) => {
    if (offline) return client.destroy()
    const relay = connect({ host: '127.0.0.1', port: target, allowHalfOpen: true })
    for (const socket of [client, relay]) {
      sockets.add(socket)
      socket.on('error', () => socket.destroy())
      socket.on('close', () => sockets.delete(socket))
    }
    up(client, relay)
    down(relay, client)
  })
  server.listen(port, '127.0.0.1')
  await once(server, 'listening')
  function disconnect(value) {
    offline = value
    if (offline) for (const socket of sockets) socket.destroy()
  }
  return {
    port: server.address().port,
    offline: disconnect,
    close: async () => {
      disconnect(true)
      await new Promise((resolve) => server.close(resolve))
    },
  }
}

function counters(samples, before) {
  const totals = { upload: 0, download: 0, requests: 0, routes: {} }
  for (const sample of samples) {
    const key = sample.path.startsWith('/assets/') ? '/assets/*' : sample.path
    const row = (totals.routes[key] ??= { upload: 0, download: 0, requests: 0 })
    row.upload += sample.sent
    row.download += sample.received
    row.requests++
  }
  for (const [path, row] of Object.entries(totals.routes)) {
    for (const field of ['upload', 'download', 'requests']) {
      row[field] -= before?.routes[path]?.[field] ?? 0
      totals[field] += row[field]
    }
    if (!row.requests && !row.download && !row.upload) delete totals.routes[path]
  }
  return totals
}

export async function startMeter(listenPort, upstreamPort, networkFault, dropResponse, options) {
  const samples = []
  const sockets = new Set()
  let phase = 'setup'

  function sample(request) {
    const url = new URL(request.url, 'http://127.0.0.1')
    const record = {
      phase,
      method: request.method,
      path: url.pathname,
      ...(url.pathname === '/api/notebook' && {
        view: url.searchParams.get('focusView') ?? 'full',
      }),
      sent: Buffer.byteLength(
        headerBlock(request.method + ' ' + request.url + ' HTTP/1.1', request.rawHeaders),
      ),
      received: 0,
      status: 0,
      finished: false,
    }
    samples.push(record)
    return record
  }

  const server = createServer((request, reply) => {
    const record = sample(request)
    if (networkFault?.(record, reply, request.headers)) {
      request.resume()
      return
    }
    const upstream = httpRequest(
      {
        hostname: '127.0.0.1',
        port: upstreamPort,
        method: request.method,
        path: request.url,
        headers: options?.forwardedFor
          ? { ...request.headers, 'x-forwarded-for': options.forwardedFor }
          : request.headers,
      },
      (response) => {
        record.status = response.statusCode
        const headers = []
        for (let i = 0; i < response.rawHeaders.length; i += 2) {
          if (options?.disablePeers && response.rawHeaders[i].toLowerCase() === 'x-ashbal-peers')
            continue
          headers.push(response.rawHeaders[i], response.rawHeaders[i + 1])
        }
        record.received = Buffer.byteLength(
          headerBlock('HTTP/1.1 ' + response.statusCode + ' ' + response.statusMessage, headers),
        )
        if (dropResponse?.(record)) {
          record.responseDropped = true
          response.on('end', () => reply.destroy())
          response.resume()
          return
        }
        reply.writeHead(response.statusCode, headers)
        response.on('data', (chunk) => (record.received += chunk.length))
        response.on('error', () => reply.destroy())
        response.pipe(reply)
      },
    )
    request.on('data', (chunk) => (record.sent += chunk.length))
    request.on('error', () => upstream.destroy())
    reply.on('finish', () => (record.finished = true))
    reply.on('close', () => {
      if (!reply.writableFinished) upstream.destroy()
    })
    upstream.on('error', () => {
      if (reply.headersSent) reply.destroy()
      else reply.writeHead(502).end()
    })
    request.pipe(upstream)
  })

  server.on('connection', (socket) => {
    sockets.add(socket)
    socket.on('close', () => sockets.delete(socket))
  })
  server.on('upgrade', (request, browser, head) => {
    const record = sample(request)
    if (networkFault?.(record, browser)) return
    if (process.env.ASHBAL_PERF_BLACKHOLE_WS === '1') return
    const upstream = connect(upstreamPort, '127.0.0.1')
    upstream.on('error', () => browser.destroy())
    browser.on('error', () => upstream.destroy())
    browser.on('close', () => upstream.destroy())
    upstream.on('close', () => browser.destroy())
    upstream.write(headerBlock('GET ' + request.url + ' HTTP/1.1', request.rawHeaders))
    if (head.length) {
      record.sent += head.length
      upstream.write(head)
    }
    upstream.once('data', (chunk) => {
      record.status = Number(chunk.toString('ascii', 0, 16).split(' ')[1])
      record.finished = record.status === 101
    })
    // Include the upgrade response and frame bytes on this one connection.
    upstream.on('data', (chunk) => (record.received += chunk.length))
    browser.on('data', (chunk) => (record.sent += chunk.length))
    browser.pipe(upstream).pipe(browser)
  })

  server.listen(options ? 0 : listenPort, '127.0.0.1')
  await once(server, 'listening')
  let link
  if (options) {
    try {
      link = await sharedUplink(listenPort, server.address().port, options)
    } catch (error) {
      server.close()
      throw error
    }
  }
  return {
    samples,
    port: link?.port ?? server.address().port,
    snapshot: () => counters(samples),
    delta: (before) => counters(samples, before),
    offline: (value) => link?.offline(value),
    phase(name) {
      phase = name
    },
    async close() {
      await link?.close()
      for (const socket of sockets) socket.destroy()
      await new Promise((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve())),
      )
    },
  }
}
