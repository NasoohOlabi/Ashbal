import { eventBatchSize, readSnapshot } from './offlineDatabase'

// Accessing IDBRequest.result clones the entire record synchronously, including
// the legacy projections. Keep that work off the UI thread. Only the main
// thread validates and publishes the notebook, after receiving all batches.
self.onmessage = async ({ data }: MessageEvent<unknown>) => {
  try {
    if (typeof data !== 'string') throw new Error('Invalid snapshot key')
    const raw = await readSnapshot(data)
    if (!raw || typeof raw !== 'object' || !('notebook' in raw)) throw new Error('No notebook')
    const { notebook } = raw
    if (!notebook || typeof notebook !== 'object' || !('events' in notebook))
      throw new Error('Missing events')
    const { events, ...header } = notebook
    if (!Array.isArray(events)) throw new Error('Invalid events')
    for (let i = 0; i < events.length; i += eventBatchSize)
      self.postMessage({ kind: 'batch', events: events.slice(i, i + eventBatchSize) })
    const baseRevision = 'baseRevision' in raw ? raw.baseRevision : undefined
    self.postMessage({ kind: 'complete', total: events.length, header, baseRevision })
  } catch {
    self.postMessage({ kind: 'unavailable' })
  }
}
