import { useEffect, useState } from 'react'
import { z } from 'zod'
import { accountFetch } from './accountRequest'
import { subscribeWorkspaceReconnect } from './syncStream'

const studentFlagsSchema = z.object({ flags: z.array(z.string()) })
const emptyFlags: string[] = []

export function StudentFlags({
  studentId,
  userId,
  ar,
}: {
  studentId: string
  userId: string
  ar: boolean
}) {
  const [flags, setFlags] = useState(emptyFlags)

  useEffect(() => {
    let request: AbortController | undefined
    const clear = () => {
      request?.abort()
      setFlags(emptyFlags)
    }
    async function load() {
      clear()
      if (!navigator.onLine) return

      const controller = new AbortController()
      request = controller
      try {
        const query = new URLSearchParams({ studentId })
        const response = await accountFetch(
          `/api/admin/student-flags?${query}`,
          userId,
          undefined,
          undefined,
          undefined,
          controller.signal,
        )
        if (!response.ok) return
        const result = studentFlagsSchema.parse(await response.json())
        if (!controller.signal.aborted && navigator.onLine) setFlags(result.flags)
      } catch {
        // Keep the flags hidden until the profile can read them again.
      }
    }

    const reload = () => void load()
    const unsubscribe = subscribeWorkspaceReconnect(userId, reload)
    window.addEventListener('offline', clear)
    window.addEventListener('online', reload)
    reload()
    return () => {
      request?.abort()
      unsubscribe()
      window.removeEventListener('offline', clear)
      window.removeEventListener('online', reload)
    }
  }, [studentId, userId])

  if (!flags.length) return null
  return (
    <ul
      className="mb-1 flex min-w-0 flex-wrap gap-1"
      role="list"
      aria-label={ar ? 'علامات الطالب' : 'Student flags'}
    >
      {flags.map((flag) => (
        <li key={flag} className="min-w-0 max-w-full">
          <bdi className="table-pill whitespace-pre-wrap">
            {flag === 'card-printed' ? (ar ? 'طُبعت البطاقة' : 'Card printed') : flag}
          </bdi>
        </li>
      ))}
    </ul>
  )
}
