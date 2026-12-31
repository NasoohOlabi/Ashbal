import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { z } from 'zod'

const threads = z.array(
  z.object({
    status: z.string(),
    movedTo: z.object({}).nullish(),
    pullRequests: z
      .array(
        z.object({
          url: z.string().url(),
          state: z.string().nullable(),
          watching: z.boolean(),
        }),
      )
      .nullish(),
  }),
)

export function unowned(input) {
  const candidates = new Set()
  const owned = new Set()
  for (const thread of threads.parse(input)) {
    if (thread.movedTo) continue
    for (const pr of thread.pullRequests ?? []) {
      if (pr.state !== 'open') continue
      candidates.add(pr.url)
      if (pr.watching || ['running', 'queued', 'starting', 'preparing'].includes(thread.status))
        owned.add(pr.url)
    }
  }
  return [...candidates].filter((url) => !owned.has(url))
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  for (const url of unowned(JSON.parse(readFileSync(0, 'utf8').replace(/^\uFEFF/, '')))) {
    console.error('No active owner or PR watch. Check handoff or waiver:', url)
    process.exitCode = 1
  }
}
