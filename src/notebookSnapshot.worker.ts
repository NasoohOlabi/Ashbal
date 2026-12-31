import { sendSnapshotBatches } from '@nasooholabi/sanad-core/indexeddb'
import { notebookDocument, readWorkerSnapshot } from './offlineDatabase'

// Accessing IDBRequest.result clones the entire record synchronously, including
// the legacy projections. Keep that work off the UI thread. Only the main
// thread validates and publishes the notebook, after receiving all batches.
self.onmessage = async ({ data }: MessageEvent<unknown>) => {
  try {
    if (typeof data !== 'string') throw new Error('Invalid snapshot key')
    sendSnapshotBatches(notebookDocument(await readWorkerSnapshot(data)), (part) =>
      self.postMessage(part),
    )
  } catch {
    self.postMessage({ kind: 'unavailable' })
  }
}
