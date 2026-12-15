import { z } from 'zod'

export function newEditVersion(base?: string) {
  return { ...(base ? { base } : {}), time: new Date().toISOString(), id: crypto.randomUUID() }
}

export function accountFetch(
  path: string,
  userId: string,
  body?: unknown,
  edit?: ReturnType<typeof newEditVersion>,
  validator?: string,
  signal?: AbortSignal,
  notebookBase?: string,
) {
  const timeout = AbortSignal.timeout(15000)
  return fetch(`${window.location.origin}${path}`, {
    method: body !== undefined ? 'POST' : 'GET',
    headers: {
      'X-User-Id': userId,
      ...(edit?.base ? { 'X-Edit-Base': edit.base } : {}),
      ...(validator ? { 'If-None-Match': validator } : {}),
      ...(notebookBase ? { 'X-Notebook-Base': notebookBase } : {}),
      ...(edit ? { 'X-Edit-Time': edit.time, 'X-Edit-Id': edit.id } : {}),
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
  })
}

// Keep the revisions in the same order as the submitted IDs, including bulk moves.
export function catalogEdit(body: unknown, rows: { id: string; revision?: string }[]) {
  const values = z
    .object({ id: z.uuid().optional(), ids: z.array(z.uuid()).optional() })
    .parse(body)
  const ids = values.ids ?? (values.id ? [values.id] : [])
  const byId = new Map(rows.map((row) => [row.id, row.revision]))
  const bases = ids.map((id) => byId.get(id))
  return {
    ...newEditVersion(bases.length && bases.every(Boolean) ? bases.join(',') : undefined),
    ids,
  }
}

// A second edit can leave before the readback from our first edit arrives.
// Only follow revisions acknowledged by this instance of the course screen.
export class CatalogRevisions {
  private readonly next = new Map<string, string>()

  advance(edit: ReturnType<typeof catalogEdit>) {
    if (!edit.base) return edit
    const base = edit.base
      .split(',')
      .map((value, index) => {
        let revision = value
        for (;;) {
          const next = this.next.get(edit.ids[index] + ':' + revision)
          if (!next) return revision
          revision = next
        }
      })
      .join(',')
    return { ...edit, base }
  }

  acknowledge(edit: ReturnType<typeof catalogEdit>, result: unknown) {
    if (!edit.base) return
    const { revision } = z.object({ revision: z.string().regex(/^\d+$/).optional() }).parse(result)
    if (!revision) return
    edit.base.split(',').forEach((value, i) => {
      if (value !== revision) this.next.set(edit.ids[i] + ':' + value, revision)
    })
  }
}
