import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

// Runs before dependency installation. Store only opaque IDs, outside tracked files.
function id(value) {
  if (typeof value !== 'string' || !value.trim()) throw new Error('Missing T3 ID')
  return value
}

function eligible(thread) {
  return (
    thread.status === 'running' &&
    !thread.parentThreadId &&
    !thread.readOnly &&
    !thread.movedTo &&
    !thread.waitingForInput &&
    !thread.blockedOnThreadWait
  )
}

function coordinate(input, release) {
  const project = id(input.projectId)
  const self = id(input.currentThreadId)
  const threads = new Map(input.threads.map((t) => [id(t.threadId), t]))
  const current = threads.get(self)
  if (!current) throw new Error('Current thread missing from T3 inventory')
  if (!release && current.parentThreadId) {
    return { role: 'child', coordinatorId: id(current.parentThreadId) }
  }
  if (!release && !eligible(current)) throw new Error('Expected an active writable T3 thread')
  const common = execFileSync('git', ['rev-parse', '--path-format=absolute', '--git-common-dir'], {
    encoding: 'utf8',
  }).trim()
  const db = new DatabaseSync(join(common, 'ashbal-coordinator.sqlite'))
  try {
    // Serialize only the local claim. No network calls or persistent process locks.
    db.exec('PRAGMA busy_timeout = 5000; BEGIN IMMEDIATE')
    db.exec('CREATE TABLE IF NOT EXISTS owners (project TEXT PRIMARY KEY, owner TEXT NOT NULL)')
    if (release) {
      const { changes } = db
        .prepare('DELETE FROM owners WHERE project = ? AND owner = ?')
        .run(project, self)
      db.exec('COMMIT')
      return { released: changes === 1 }
    }
    const owner = db.prepare('SELECT owner FROM owners WHERE project = ?').get(project)?.owner
    const peer = threads.get(owner)
    if (peer && !peer.status) throw new Error('Coordinator status missing from T3 inventory')
    // A competing starter may have registered after our snapshot was taken.
    if (owner && owner !== self && (peer ? eligible(peer) : input.confirmedGone !== owner)) {
      db.exec('COMMIT')
      return { role: 'worker', coordinatorId: owner, ...(!peer && { needsConfirmation: true }) }
    }
    db.prepare('INSERT OR REPLACE INTO owners VALUES (?, ?)').run(project, self)
    db.exec('COMMIT')
    return { role: 'coordinator', coordinatorId: self }
  } finally {
    db.close()
  }
}

const input = JSON.parse(readFileSync(0, 'utf8').replace(/^\uFEFF/, ''))
console.log(JSON.stringify(coordinate(input, process.argv.includes('--release'))))
