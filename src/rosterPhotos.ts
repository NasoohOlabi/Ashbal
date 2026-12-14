import { useEffect, useRef, useState } from 'react'
import { z } from 'zod'
import { request } from './neon'

const rosterKind = z.enum(['student', 'teacher'])
const rosterId = z.uuid()
const rosterImage = z
  .string()
  .max(120_000)
  .regex(/^data:image\/(?:jpeg|png|webp);base64,[A-Za-z0-9+/]+={0,2}$/)
  .nullable()
const photoIndexSchema = z.object({ ids: z.array(rosterId) }).transform(({ ids }) => new Set(ids))
const photoResponseSchema = z.object({ image: rosterImage })
const photoWriteSchema = z.object({ kind: rosterKind, id: rosterId, image: rosterImage })
const photoSavedSchema = z.object({ ok: z.literal(true) })

export type RosterPhotoKind = z.infer<typeof rosterKind>

type PhotoRead<T> = { scope: string; data?: T; failed?: true }

function usePhotoRead<T>(
  userId: string | undefined,
  path: string,
  schema: z.ZodType<T>,
  refresh: number,
) {
  const [attempt, setAttempt] = useState(0)
  const scope = userId ? JSON.stringify([userId, path, refresh, attempt]) : ''
  const [result, setResult] = useState<PhotoRead<T>>({ scope })
  const active = useRef<{ scope: string; controller: AbortController } | null>(null)
  if (result.scope !== scope) setResult({ scope })
  useEffect(() => {
    if (!userId) return
    const controller = new AbortController()
    active.current = { scope, controller }
    void request(path, userId, undefined, false, undefined, controller.signal)
      .then((value) => {
        if (controller.signal.aborted) return
        const data = schema.parse(value)
        setResult((current) => (current.scope === scope ? { scope, data } : current))
      })
      .catch(() => {
        if (!controller.signal.aborted)
          setResult((current) => (current.scope === scope ? { scope, failed: true } : current))
      })
    return () => controller.abort()
  }, [path, schema, scope, userId])
  const current = scope && result.scope === scope ? result : undefined
  return {
    data: current?.data,
    failed: current?.failed === true,
    loading: !!scope && current?.data === undefined && !current?.failed,
    retry: () => setAttempt((previous) => previous + 1),
    replace: (data: T) => {
      if (active.current?.scope === scope) active.current.controller.abort()
      setResult((current) => (current.scope === scope ? { scope, data } : current))
    },
  }
}

export function useRosterPhotoIndex(kind: RosterPhotoKind, userId?: string, refresh = 0) {
  return usePhotoRead(userId, `/api/roster-photos?kind=${kind}`, photoIndexSchema, refresh).data
}

export function useRosterPhoto(
  kind: RosterPhotoKind,
  id: string | undefined,
  userId?: string,
  refresh = 0,
) {
  const validId = rosterId.safeParse(id).data
  const read = usePhotoRead(
    validId ? userId : undefined,
    `/api/roster-photos?${new URLSearchParams({ kind, id: validId ?? '' })}`,
    photoResponseSchema,
    refresh,
  )
  return {
    image: read.data?.image,
    failed: read.failed,
    loading: read.loading,
    retry: read.retry,
    replace: (image: string | null) => read.replace({ image }),
  }
}

export function isRosterPhotoId(id: string) {
  return rosterId.safeParse(id).success
}

export async function saveRosterPhoto(
  userId: string,
  kind: RosterPhotoKind,
  id: string,
  image: string | null,
  signal: AbortSignal,
) {
  photoSavedSchema.parse(
    await request(
      '/api/admin/roster-photos',
      userId,
      photoWriteSchema.parse({ kind, id, image }),
      false,
      undefined,
      signal,
    ),
  )
}
