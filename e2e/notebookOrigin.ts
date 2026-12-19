import type { IncomingMessage, ServerResponse } from 'node:http'
import { json } from 'node:stream/consumers'
import { createSyntheticNotebook } from './syntheticNotebook'
import { acceptSyntheticSync } from './syntheticSync'

// Serve the session and notebook at the same origin as the installed app.
// Browser route interception and "offline" emulation can bypass the worker.
export function createNotebookOrigin() {
  const { snapshot, teacher, session } = createSyntheticNotebook({ role: 'teacher' })
  const device = {
    snapshot,
    unavailable: true,
    resumeRead: Promise.resolve(),
    disconnected: false,
    dropped: 0,
    uploads: 0,
    async serve(request: IncomingMessage, response: ServerResponse, path: string) {
      function send(data: unknown, status = 200) {
        response.writeHead(status, {
          'content-type': 'application/json',
          'cache-control': 'no-store',
        })
        response.end(JSON.stringify(data))
      }
      switch (path) {
        case '/api/auth/get-session':
          return send(session)
        case '/api/me':
          return send({ account: teacher })
        case '/api/notebook':
          if (device.unavailable) return send({}, 503)
          await device.resumeRead
          return send(snapshot)
        case '/api/device-accounts':
          return send({ accounts: [] })
        case '/api/roster-photos':
          return send({ ids: [] })
        case '/api/student-search':
          return send({ hints: [] })
        case '/api/attendance/sync':
          device.uploads++
          return send(acceptSyntheticSync(path, await json(request), snapshot.events))
        default:
          return send({}, 404)
      }
    },
  }
  return device
}
