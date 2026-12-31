import { createQueryClient, RequestError } from '@nasooholabi/sanad-core/query'
import { createAuthClient } from 'better-auth/react'
import { z } from 'zod'
import { accountFetch, newEditVersion } from './accountRequest'
import { sessionFetch } from './sessionFetch'
import { metric } from './peers/metrics'
import { observePeerSupport } from './peers/support'
import {
  grantChangeEvent,
  grantStorageKey,
  localGrant,
  unchangedGrantNotice,
} from './offlineAccess'
import {
  neonAccountSchema,
  neonBatchSchema,
  neonSnapshotSchema,
  studentNameIssueSchema,
  type StudentNameIssue,
} from '../shared/neon'
import type { Attendance, LedgerEvent } from '../shared/ledger'
import {
  applyNotebookDelta,
  NotebookDeltaError,
  notebookViewSchema,
  type NotebookFocus,
  type NotebookView,
} from './notebookDelta'

export type { NotebookFocus, NotebookView }

export const apiUrl = window.location.origin
export const authClient = createAuthClient({ sessionOptions: { refetchInterval: 60 * 60 } })

export const sessionChangeEvent = 'halaqa-session-change'
export const sessionChangeSource = crypto.randomUUID()

export function announceSessionChange() {
  try {
    localStorage.setItem(sessionChangeEvent, crypto.randomUUID())
  } catch {
    /* Storage can be disabled. */
  }
  try {
    const channel = new BroadcastChannel(sessionChangeEvent)
    channel.postMessage(sessionChangeSource)
    channel.close()
  } catch {
    /* BroadcastChannel can be unavailable. */
  }
}

export function resetWorkspace() {
  // Storage events and the broadcast only reach other documents.
  window.dispatchEvent(new Event(sessionChangeEvent))
  announceSessionChange()
  window.location.replace(window.location.pathname + '?page=app')
}

export class NeonRequestError extends Error {
  constructor(
    public status: number,
    public readonly studentNameIssue?: StudentNameIssue,
  ) {
    super(
      status === 403
        ? 'Your account is awaiting approval or no longer has access. Contact your manager.'
        : status === 401
          ? 'Your session has expired. Please sign in again.'
          : 'The request failed. Please try again.',
    )
  }
}

export class AccessDeniedEvent extends Event {
  static readonly eventName = 'neon-access-denied'

  constructor(
    readonly userId: string,
    readonly status: 401 | 403,
  ) {
    super(AccessDeniedEvent.eventName)
  }
}

export function savesNetworkData() {
  return Boolean(
    (navigator as Navigator & { connection?: { saveData?: boolean } }).connection?.saveData,
  )
}

// Sanad also uses 409 for a locally invalidated read. Only an HTTP conflict
// passes through parseError and carries an application error as its details.
export function isStaleAccountRead(error: unknown): error is RequestError {
  return (
    error instanceof RequestError &&
    error.status === 409 &&
    !(error.details instanceof NeonRequestError)
  )
}

function httpError(path: string, status: number, raw?: unknown) {
  if (
    (status === 400 || status === 409) &&
    [
      '/api/admin/students',
      '/api/admin/students/enroll',
      '/api/admin/students/attendance',
      '/api/admin/accounts/invite',
      '/api/student/sync',
      '/api/student/update',
    ].includes(path.split('?', 1)[0])
  ) {
    const parsed = studentNameIssueSchema.safeParse(raw)
    if (parsed.success) return new NeonRequestError(status, parsed.data)
  }
  return new NeonRequestError(status)
}

let scopeEpoch = 0
const queries = createQueryClient({
  origin: apiUrl,
  fetch: sessionFetch,
  generation: (userId) => localGrant(userId)?.generation,
  privatePaths: ['/api/notebook', '/api/admin', '/api/student/attendance'],
  subscribe: (invalidate) => {
    const clear = () => {
      scopeEpoch++
      invalidate()
    }
    const storage = (event: StorageEvent) => {
      if (
        (event.key === grantStorageKey && !unchangedGrantNotice(event)) ||
        event.key === sessionChangeEvent ||
        event.key === null
      )
        clear()
    }
    window.addEventListener(grantChangeEvent, clear)
    window.addEventListener(sessionChangeEvent, clear)
    window.addEventListener('storage', storage)
    return () => {
      window.removeEventListener(grantChangeEvent, clear)
      window.removeEventListener(sessionChangeEvent, clear)
      window.removeEventListener('storage', storage)
    }
  },
  onAccessDenied: (userId, status) => {
    scopeEpoch++
    window.dispatchEvent(new AccessDeniedEvent(userId, status))
  },
  onResponse: (path, headers) => {
    if (path.split('?', 1)[0] === '/api/me') observePeerSupport(new Response(null, { headers }))
  },
  parseError: httpError,
})

function translateRequestError(cause: unknown): never {
  if (isStaleAccountRead(cause)) throw cause
  if (cause instanceof RequestError) {
    if (cause.details instanceof NeonRequestError) throw cause.details
    throw new NeonRequestError(cause.status)
  }
  throw cause
}

export async function request(
  path: string,
  userId: string,
  body?: unknown,
  reportDenial = true,
  edit: Parameters<typeof accountFetch>[3] = body !== undefined ? newEditVersion() : undefined,
  signal?: AbortSignal,
): Promise<unknown> {
  if (body === undefined) {
    try {
      return await queries.request(path, userId, {
        cache: true,
        reportDenial,
        ...(signal !== undefined ? { signal } : {}),
      })
    } catch (cause) {
      translateRequestError(cause)
    }
  }
  // Do not turn a committed write into a stale read or replay it after a 304.
  const generation = localGrant(userId)?.generation
  const epoch = scopeEpoch
  const response = await accountFetch(path, userId, body, edit, undefined, signal)
  if (!response.ok) {
    if (
      (response.status === 401 || response.status === 403) &&
      epoch === scopeEpoch &&
      localGrant(userId)?.generation === generation
    ) {
      queries.invalidate()
      if (reportDenial) window.dispatchEvent(new AccessDeniedEvent(userId, response.status))
    }
    const raw: unknown =
      response.status === 400 || response.status === 409
        ? await response.json().catch(() => undefined)
        : undefined
    throw httpError(path, response.status, raw)
  }
  return response.json()
}
export type InvitationProfile = z.infer<
  typeof import('../shared/invitations').invitationProfileSchema
>

export async function getAccount(userId: string, stillSignedIn?: () => boolean) {
  const read = () => request('/api/me', userId, undefined, false)
  const raw = await read().catch((cause: unknown) => {
    // Two tabs may open together. The first grant saved by one invalidates
    // the other's unscoped GET. Recheck the server once for the same login.
    if (isStaleAccountRead(cause) && stillSignedIn?.() && localGrant(userId)) return read()
    throw cause
  })
  return z.object({ account: neonAccountSchema }).parse(raw).account
}

export class InvalidNotebookSnapshotError extends Error {
  constructor() {
    super('The request failed. Please try again.')
  }
}

export async function getNotebook(userId: string) {
  const snapshot = await getNotebookView(userId)
  if (snapshot.focus) throw new InvalidNotebookSnapshotError()
  return snapshot
}

const readNotebook = queries.createSnapshotReader<string, NotebookView>({
  endpoint: '/api/notebook',
  parse: (raw) => notebookViewSchema.parse(raw),
  mode: (snapshot) => (snapshot.focus ? 'focus' : 'full'),
  applyDelta: (base, raw) => applyNotebookDelta(base, raw),
  matches: (snapshot, context) =>
    !snapshot.focus ||
    snapshot.focus.kind === new URLSearchParams(context?.split('?')[1]).get('focusView'),
  baseHeader: 'X-Notebook-Base',
  deltaHeader: 'X-Notebook-Delta',
  cost: (snapshot) => ({
    events: snapshot.events.length,
    marks:
      snapshot.focus?.kind === 'summary' || snapshot.focus?.kind === 'register'
        ? snapshot.focus.summary.attendance.length
        : 0,
  }),
  onMeasure: ({ kind, elapsedMs, encodedBytes, baselineBytes }) => {
    metric(
      kind === 'unchanged'
        ? 'notebookUnchanged'
        : kind === 'delta'
          ? 'notebookDelta'
          : 'notebookFull',
    )
    metric('notebookMs', elapsedMs)
    if (encodedBytes !== undefined) metric('notebookBytes', encodedBytes)
    if (encodedBytes !== undefined && baselineBytes !== undefined) {
      metric('baselineBytes', baselineBytes)
      metric('deltaBytes', encodedBytes)
    }
  },
})

export async function getNotebookView(userId: string, focus?: NotebookFocus, signal?: AbortSignal) {
  const query = new URLSearchParams()
  if (focus) {
    query.set('focusView', focus.kind)
    if (focus.kind === 'student') query.set('focusStudent', focus.student)
    else if (focus.kind === 'history') {
      if (focus.course) query.set('focusCourse', focus.course)
      if (focus.student) query.set('focusStudent', focus.student)
      if (focus.before) query.set('focusBefore', focus.before)
    } else if (focus.kind === 'session' || focus.kind === 'summary') {
      if (focus.kind === 'session') query.set('focusDate', focus.date)
      if (focus.course) query.set('focusCourse', focus.course)
    }
  }
  const path = focus ? `/api/notebook?${query}` : '/api/notebook'
  try {
    return await readNotebook(path, userId, focus ? path : undefined, signal)
  } catch (cause) {
    if (cause instanceof RequestError) translateRequestError(cause)
    if (cause instanceof NeonRequestError || cause instanceof InvalidNotebookSnapshotError)
      throw cause
    if (
      cause instanceof z.ZodError ||
      cause instanceof SyntaxError ||
      cause instanceof NotebookDeltaError ||
      // Fetch rejects with TypeError on disconnects. Only these snapshot
      // protocol errors indicate an invalid view that must block edits.
      (cause instanceof TypeError &&
        (cause.message === 'Delta without a validated base' ||
          cause.message === 'Snapshot does not match the request context'))
    )
      throw new InvalidNotebookSnapshotError()
    throw new Error('The request failed. Please try again.')
  }
}
export async function postEvents(userId: string, events: LedgerEvent[]) {
  try {
    const result = await request(
      '/api/events',
      userId,
      neonBatchSchema.parse({ events, returnMinimal: true }),
    )
    const ack = z.strictObject({ saved: z.int() }).safeParse(result)
    if (ack.success) {
      if (ack.data.saved !== events.length) throw new Error('Unexpected event count')
      return null
    }
    // Older servers still return a full notebook during rolling upgrades.
    return neonSnapshotSchema.parse(result)
  } catch (cause) {
    if (cause instanceof NeonRequestError) throw cause
    throw new Error('The request failed. Please try again.')
  }
}

export async function postCorrections(userId: string, events: LedgerEvent[]) {
  const { saved } = z
    .object({ saved: z.int() })
    .parse(await request('/api/events/correct', userId, neonBatchSchema.parse({ events })))
  if (saved !== events.length)
    throw new Error('The correction response did not match the submitted batch.')
}

export type EnrollPresentRequest = Pick<Attendance, 'studentId'> & {
  courseId: string
  attendance: Pick<LedgerEvent, 'clientTime'> &
    Pick<Attendance, 'date'> & { id: ReturnType<typeof newEditVersion>['id'] }
}

const enrollPresentResultSchema = z.object({ saved: z.literal(true) })

export async function enrollAndMarkPresent(userId: string, body: EnrollPresentRequest) {
  const { id, clientTime } = body.attendance
  return enrollPresentResultSchema.parse(
    await request('/api/admin/attendance/enroll-present', userId, body, true, {
      id,
      time: clientTime,
    }),
  )
}
