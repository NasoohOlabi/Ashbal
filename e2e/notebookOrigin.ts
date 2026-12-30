import type { IncomingMessage, ServerResponse } from 'node:http'
import { json } from 'node:stream/consumers'
import { isDeepStrictEqual } from 'node:util'
import { createSyntheticNotebook } from './syntheticNotebook'
import { acceptSyntheticSync } from './syntheticSync'

// Serve the session and notebook at the same origin as the installed app.
// Browser route interception and "offline" emulation can bypass the worker.
export function createNotebookOrigin() {
  const { snapshot, teacher, session } = createSyntheticNotebook({ role: 'teacher' })
  const writes: { path: string; method?: string; origin?: string; referer?: string }[] = []
  const device = {
    snapshot,
    signedIn: true,
    unavailable: true,
    resumeRead: Promise.resolve(),
    disconnected: false,
    dropped: 0,
    writes,
    async serve(request: IncomingMessage, response: ServerResponse, path: string) {
      function send(data: unknown, status = 200) {
        response.writeHead(status, {
          'content-type': 'application/json',
          'cache-control': 'no-store',
        })
        response.end(JSON.stringify(data))
      }
      if (path === '/api/device-accounts/switch' || path === '/api/attendance/sync') {
        const { origin, referer } = request.headers
        writes.push({
          path,
          ...(request.method !== undefined ? { method: request.method } : {}),
          ...(origin !== undefined ? { origin } : {}),
          ...(referer !== undefined ? { referer } : {}),
        })
        if (request.method !== 'POST' || origin !== 'http://' + request.headers.host) {
          return send({}, 403)
        }
      }
      switch (path) {
        case '/api/auth/get-session':
          return send(device.signedIn ? session : null)
        case '/api/me':
          return send({ account: teacher })
        case '/api/notebook':
          if (device.unavailable) return send({}, 503)
          await device.resumeRead
          return send(snapshot)
        case '/api/device-accounts':
          return send({
            accounts: device.signedIn
              ? []
              : [{ userId: teacher.id, name: teacher.name, identifier: 'synthetic@example.test' }],
          })
        case '/api/device-accounts/switch':
          if (!isDeepStrictEqual(await json(request), { userId: teacher.id })) return send({}, 400)
          device.signedIn = true
          return send({ ok: true })
        case '/api/roster-photos':
          return send({ ids: [] })
        case '/api/student-search':
          return send({ hints: [] })
        case '/api/attendance/sync':
          return send(acceptSyntheticSync(path, await json(request), snapshot.events))
        default:
          return send({}, 404)
      }
    },
  }
  return device
}
