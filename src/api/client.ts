import { z } from 'zod'
import { accountFetch } from '../accountRequest'
import type { ApiEndpoint, GetEndpoint, PostEndpoint } from './endpoints'

export class ApiError extends Error {
  override readonly name = 'ApiError'
  constructor(
    readonly status: number,
    readonly code: string,
    readonly retryable: boolean,
    readonly payload?: unknown,
  ) {
    super(`API request failed (${status})`)
  }
}

export type ApiResult<T> = { ok: true; data: T; headers: Headers } | { ok: false; error: ApiError }

type Session = { userId: string; signal?: AbortSignal }
type PathOptions<E extends ApiEndpoint> = E['path'] extends `${string}{id}${string}`
  ? { id: string }
  : { id?: never }
type Query<E extends GetEndpoint> = z.input<E['query']>
type GetOptions<E extends GetEndpoint> = PathOptions<E> & {
  validator?: string
  notebookBase?: string
} & (undefined extends Query<E> ? { query?: Query<E> } : { query: Query<E> })
type PostOptions<E extends PostEndpoint> = PathOptions<E> & {
  edit?: Parameters<typeof accountFetch>[3]
}
type Options = Session & {
  id?: string
  query?: unknown
  validator?: string
  notebookBase?: string
  edit?: Parameters<typeof accountFetch>[3]
}
const errorBody = z.object({ code: z.string().optional(), error: z.string().optional() })
const uuid = z.uuid()
function transportError(cause: unknown, signal?: AbortSignal) {
  if (signal?.aborted || (cause instanceof Error && cause.name === 'AbortError')) {
    return new ApiError(0, 'aborted', false)
  }
  const timeout = cause instanceof Error && cause.name === 'TimeoutError'
  return new ApiError(0, timeout ? 'timeout' : 'network_error', true)
}

// Only the registered method selects the transport. Never let a missing POST
// body accidentally select accountFetch's GET branch.
function send<E extends ApiEndpoint>(
  endpoint: E,
  body: unknown,
  options: Options,
): Promise<ApiResult<z.output<E['response']>>>
async function send(
  endpoint: ApiEndpoint,
  body: unknown,
  options: Options,
): Promise<ApiResult<z.output<ApiEndpoint['response']>>> {
  const { userId, signal } = options
  let path: string = endpoint.path
  if (path.includes('{id}')) {
    const id = uuid.safeParse(options.id)
    if (!id.success)
      return { ok: false, error: new ApiError(0, 'invalid_request', false, id.error.issues) }
    path = path.replace('{id}', id.data)
  }

  let pending: Promise<Response>
  if (endpoint.method === 'GET') {
    const parsed = endpoint.query.safeParse(options.query)
    if (!parsed.success)
      return { ok: false, error: new ApiError(0, 'invalid_request', false, parsed.error.issues) }
    const params = new URLSearchParams()
    for (const [key, value] of Object.entries(parsed.data ?? {})) {
      if (value !== undefined) params.set(key, String(value))
    }
    if (params.size) path += '?' + params
    pending = accountFetch(
      path,
      userId,
      undefined,
      undefined,
      options.validator,
      signal,
      options.notebookBase,
    )
  } else {
    const parsed = endpoint.body.safeParse(body)
    if (!parsed.success)
      return { ok: false, error: new ApiError(0, 'invalid_request', false, parsed.error.issues) }
    pending = accountFetch(path, userId, parsed.data, options.edit, undefined, signal)
  }

  let response: Response
  try {
    response = await pending
  } catch (cause) {
    return { ok: false, error: transportError(cause, signal) }
  }

  // accountFetch preserves an observed write even if its signal just aborted.
  // Don't recheck the signal or automatically retry a potentially committed edit.
  const { status, headers } = response
  let payload: unknown
  try {
    payload = await response.json()
  } catch (cause) {
    // Keep an observed HTTP failure even if its body is empty or unreadable.
    if (response.ok && !(cause instanceof SyntaxError)) {
      return { ok: false, error: transportError(cause, signal) }
    }
  }
  if (!response.ok) {
    const details = errorBody.safeParse(payload).data
    const code = details?.code ?? details?.error ?? `http_${status}`
    return {
      ok: false,
      error: new ApiError(status, code, status === 408 || status === 429 || status >= 500, payload),
    }
  }
  const parsed = endpoint.response.safeParse(payload)
  if (!parsed.success)
    return {
      ok: false,
      error: new ApiError(status, 'invalid_response', false, parsed.error.issues),
    }
  return { ok: true, data: parsed.data, headers }
}

export function apiGet<E extends GetEndpoint>(
  endpoint: E,
  options: Session & GetOptions<NoInfer<E>>,
) {
  return send(endpoint, undefined, options)
}
export function apiPost<E extends PostEndpoint>(
  endpoint: E,
  body: z.input<NoInfer<E>['body']>,
  options: Session & PostOptions<NoInfer<E>>,
) {
  return send(endpoint, body, options)
}

export function createApiClient(userId: string) {
  return {
    get<E extends GetEndpoint>(
      endpoint: E,
      options: GetOptions<NoInfer<E>> & { signal?: AbortSignal },
    ) {
      return apiGet(endpoint, { ...options, userId })
    },
    post<E extends PostEndpoint>(
      endpoint: E,
      body: z.input<NoInfer<E>['body']>,
      options: PostOptions<NoInfer<E>> & { signal?: AbortSignal },
    ) {
      return apiPost(endpoint, body, { ...options, userId })
    },
  }
}
