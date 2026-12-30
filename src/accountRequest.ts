import {
  accountFetch as sanadAccountFetch,
  newEditVersion,
  observedRevisions,
  revisionEdit,
  RevisionTracker,
  type EditVersion,
} from '@nasooholabi/sanad-core/query'
import { z } from 'zod'
import { sessionFetch } from './sessionFetch'

export { newEditVersion, observedRevisions }

export function accountFetch(
  path: string,
  userId: string,
  body?: unknown,
  edit?: EditVersion,
  validator?: string,
  signal?: AbortSignal,
  notebookBase?: string,
) {
  let received: Response | undefined
  const write = async (url: string, init: RequestInit) => {
    // These endpoints have their own operation IDs in the request body.
    // Do not add a different transport identity on each delivery attempt.
    if (!edit) {
      const headers = new Headers(init.headers)
      headers.delete('X-Edit-Time')
      headers.delete('X-Edit-Id')
      init.headers = headers
    }
    received = await sessionFetch(url, init)
    return received
  }
  const pending = sanadAccountFetch(
    { origin: window.location.origin, fetch: body === undefined ? sessionFetch : write },
    path,
    userId,
    {
      ...(body !== undefined ? { body } : {}),
      ...(edit !== undefined ? { edit } : {}),
      ...(validator !== undefined ? { validator } : {}),
      ...(signal !== undefined ? { signal } : {}),
      ...(notebookBase ? { snapshotBase: { header: 'X-Notebook-Base', token: notebookBase } } : {}),
    },
  )
  // The transport checks cancellation again after fetch resolves. An observed
  // POST response must still reach the caller if cancellation races with it.
  return pending.catch((error: unknown) => {
    if (received) return received
    throw error
  })
}

// A bulk move can mix existing and newly added memberships. Keep every
// observed revision in ID order while waiting for the creates to receive theirs.
export function catalogEdit(body: unknown, rows: { id: string; revision?: string | undefined }[]) {
  const values = z
    .object({ id: z.uuid().optional(), ids: z.array(z.uuid()).optional() })
    .parse(body)
  const ids = values.ids ?? (values.id ? [values.id] : [])
  return revisionEdit(
    ids,
    rows.map(({ id, revision }) => (revision !== undefined ? { id, revision } : { id })),
  )
}

// A second edit can leave before the readback from our first edit arrives.
// Only follow revisions acknowledged by this instance of the course screen.
export class CatalogRevisions {
  private readonly tracker = new RevisionTracker()

  advance(edit: ReturnType<typeof catalogEdit>) {
    return this.tracker.advance(edit)
  }

  acknowledge(edit: ReturnType<typeof catalogEdit>, result: unknown) {
    if (!edit.base) return
    const { revision } = z.object({ revision: z.string().regex(/^\d+$/).optional() }).parse(result)
    if (revision) this.tracker.acknowledge(edit, revision)
  }
}
