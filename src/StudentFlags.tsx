import { useEffect, useId, useState } from 'react'
import { z } from 'zod'
import { accountFetch } from './accountRequest'
import { subscribeWorkspaceReconnect } from './syncStream'

const studentFlagsSchema = z.object({ flags: z.array(z.string()) })

export function StudentFlags({
  studentId,
  userId,
  ar,
}: {
  studentId: string
  userId: string
  ar: boolean
}) {
  const titleId = useId()
  const [result, setResult] = useState<z.infer<typeof studentFlagsSchema> | null>(null)

  useEffect(() => {
    let request: AbortController | undefined
    const clear = () => {
      request?.abort()
      setResult(null)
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
        const data = studentFlagsSchema.parse(await response.json())
        if (!controller.signal.aborted && navigator.onLine) setResult(data)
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

  if (result === null) return null
  return (
    <section
      className="panel student-details-flags flex flex-wrap items-center gap-x-3 gap-y-1"
      aria-labelledby={titleId}
    >
      <h2 id={titleId} className="text-lg font-semibold">
        {ar ? 'علامات الطالب' : 'Student flags'}
      </h2>
      {result.flags.length ? (
        <ul className="flex min-w-0 max-w-full flex-wrap gap-1" role="list">
          {result.flags.map((flag) => (
            <li key={flag} className="min-w-0 max-w-full">
              <bdi className="table-pill whitespace-pre-wrap">
                {flag === 'card-printed' ? (ar ? 'طُبعت البطاقة' : 'Card printed') : flag}
              </bdi>
            </li>
          ))}
        </ul>
      ) : (
        <p className="muted">{ar ? 'لا توجد علامات' : 'No flags'}</p>
      )}
    </section>
  )
}
