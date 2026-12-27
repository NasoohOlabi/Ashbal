import { createAuthClient } from 'better-auth/react'
import { z } from 'zod'
import { accountFetch, newEditVersion } from './accountRequest'
import { metric } from './peers/metrics'
import { observePeerSupport } from './peers/support'
import { grantChangeEvent, grantStorageKey, localGrant } from './offlineAccess'
import {
  neonAccountSchema,
  neonBatchSchema,
  neonSnapshotSchema,
  studentNameErrorSchema,
  type StudentNameError,
} from '../shared/neon'
import type { Attendance, LedgerEvent } from '../shared/ledger'
import {
  applyNotebookDelta,
  notebookBaseHeader,
  notebookDeltaHeader,
  NotebookDeltaError,
  notebookViewSchema,
  parseNotebookBaseToken,
  type NotebookDelta,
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
    public readonly studentNameError?: StudentNameError,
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

const privateReadPaths = new Set(['/api/notebook', '/api/admin', '/api/student/attendance'])
const parsedNotebookViews = new WeakMap<object, NotebookView>()
export function savesNetworkData() {
  return Boolean(
    (navigator as Navigator & { connection?: { saveData?: boolean } }).connection?.saveData,
  )
}
type NotebookBaseEntry = {
  path: string
  mode: 'full' | 'focus'
  token: string
  snapshot: NotebookView
  seq: number
  fullBodyBytes?: number
}
let privateReadScope = ''
let privateReadSequence = 0
let notebookRequestSeq = 0
let notebookFullBase: NotebookBaseEntry | undefined
type FocusedRead = {
  validator?: string
  value: NotebookView
  base?: NotebookBaseEntry
}
// Map order is least to most recently validated. Summary marks are expanded
// objects even when the event slice is empty, so budget them separately.
const focusedReads = new Map<string, FocusedRead>()
const latestFocusRequest = new Map<string, number>()
const maxFocusedViews = 4
const maxFocusedEvents = 24_000
const maxFocusedMarks = 225_000
function rememberFocus(path: string, entry: FocusedRead) {
  focusedReads.delete(path)
  if (!entry.validator && !entry.base) return
  let events = 0
  let marks = 0
  const count = ({ value }: FocusedRead) => {
    events += value.events.length
    const focus = value.focus
    if (focus?.kind === 'summary' || focus?.kind === 'register')
      marks += focus.summary.attendance.length
  }
  count(entry)
  if (events > maxFocusedEvents || marks > maxFocusedMarks) return
  // Keep the newest prefix that fits. An oversized response is still usable
  // by its caller without evicting other views or retaining its validators.
  for (const [key, previous] of [...focusedReads].reverse()) {
    count(previous)
    if (events > maxFocusedEvents || marks > maxFocusedMarks) focusedReads.delete(key)
  }
  if (focusedReads.size === maxFocusedViews) focusedReads.delete(focusedReads.keys().next().value!)
  focusedReads.set(path, entry)
}
const privateReads = new Map<string, { path: string; validator: string; value: unknown }>()
const privateReadVersions = new Map<string, number>()
function clearPrivateReads() {
  privateReads.clear()
  privateReadVersions.clear()
  notebookFullBase = undefined
  focusedReads.clear()
  latestFocusRequest.clear()
  privateReadScope = ''
  privateReadSequence++
}
function syncPrivateReadScope(userId: string) {
  const generation = localGrant(userId)?.generation
  const scope = generation ? JSON.stringify([userId, generation]) : ''
  if (scope !== privateReadScope) {
    clearPrivateReads()
    privateReadScope = scope
  }
  return { generation, scope }
}
function privateReadCacheKey(path: string, endpoint: string) {
  return endpoint === '/api/notebook' && path.includes('?') ? '/api/notebook?focus' : endpoint
}
function encodedBodyBytes(response: Response) {
  const length = response.headers.get('Content-Length')
  if (!length || !/^\d+$/.test(length)) return
  const bytes = Number(length)
  if (Number.isSafeInteger(bytes) && bytes > 0) return bytes
}
window.addEventListener(grantChangeEvent, clearPrivateReads)
window.addEventListener(sessionChangeEvent, clearPrivateReads)
window.addEventListener('storage', (event) => {
  if (event.key === grantStorageKey || event.key === sessionChangeEvent || event.key === null)
    clearPrivateReads()
})

export async function request(
  path: string,
  userId: string,
  body?: unknown,
  reportDenial = true,
  edit: Parameters<typeof accountFetch>[3] = body !== undefined ? newEditVersion() : undefined,
  signal?: AbortSignal,
): Promise<unknown> {
  const { generation, scope } = syncPrivateReadScope(userId)
  const endpoint = path.split('?', 1)[0]
  const cacheKey = privateReadCacheKey(path, endpoint)
  const cacheable = body === undefined && !!scope && privateReadPaths.has(endpoint)
  const entry = cacheable ? privateReads.get(cacheKey) : undefined
  const cached = entry?.path === path ? entry : undefined
  const epoch = privateReadSequence
  const version = cacheable ? (privateReadVersions.get(cacheKey) ?? 0) + 1 : 0
  if (cacheable) privateReadVersions.set(cacheKey, version)
  const deny = (status: 401 | 403) => {
    if (privateReadScope === scope) {
      clearPrivateReads()
    }
    if (reportDenial && localGrant(userId)?.generation === generation)
      window.dispatchEvent(new AccessDeniedEvent(userId, status))
  }
  let response = await accountFetch(path, userId, body, edit, cached?.validator, signal)
  if (endpoint === '/api/me' && (response.ok || response.status === 304))
    observePeerSupport(response)
  if (response.status === 304) {
    if (
      cached &&
      privateReadScope === scope &&
      localGrant(userId)?.generation === generation &&
      privateReads.get(cacheKey) === cached
    )
      return cached.value
    if (privateReadScope !== scope || localGrant(userId)?.generation !== generation)
      throw new NeonRequestError(409)
    response = await accountFetch(path, userId, body, edit, undefined, signal)
  }
  if (!response.ok) {
    if (response.status === 401 || response.status === 403) deny(response.status)
    if (
      (endpoint === '/api/admin/students' ||
        endpoint === '/api/admin/students/enroll' ||
        endpoint === '/api/admin/students/attendance' ||
        endpoint === '/api/admin/accounts/invite') &&
      (response.status === 400 || response.status === 409)
    ) {
      const body = await response.json().catch(() => undefined)
      const reason = z.object({ error: studentNameErrorSchema }).safeParse(body)
      if (reason.success) throw new NeonRequestError(response.status, reason.data.error)
    }
    throw new NeonRequestError(response.status)
  }
  const value: unknown = await response.json()
  const validator = response.headers.get('ETag')
  if (
    cacheable &&
    validator &&
    privateReadScope === scope &&
    localGrant(userId)?.generation === generation &&
    epoch === privateReadSequence &&
    version === privateReadVersions.get(cacheKey)
  )
    privateReads.set(cacheKey, { path, validator, value })
  return value
}
export type InvitationProfile = z.infer<
  typeof import('../shared/invitations').invitationProfileSchema
>

export async function getAccount(userId: string) {
  return z
    .object({ account: neonAccountSchema })
    .parse(await request('/api/me', userId, undefined, false)).account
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

async function fetchNotebookView(
  path: string,
  userId: string,
  focus: NotebookFocus | undefined,
  seq: number,
  signal?: AbortSignal,
): Promise<NotebookView> {
  const { generation, scope } = syncPrivateReadScope(userId)
  const cacheKey = '/api/notebook'
  const cacheable = !!scope
  const focused = cacheable && focus ? focusedReads.get(path) : undefined
  const full = cacheable ? privateReads.get(cacheKey) : undefined
  const cached = focused ?? (full?.path === path ? full : undefined)
  const epoch = privateReadSequence
  const version = (privateReadVersions.get(cacheKey) ?? 0) + 1
  if (cacheable) {
    if (focus) latestFocusRequest.set(path, seq)
    else privateReadVersions.set(cacheKey, version)
  }
  const deny = (status: 401 | 403) => {
    if (privateReadScope === scope) clearPrivateReads()
    if (localGrant(userId)?.generation === generation)
      window.dispatchEvent(new AccessDeniedEvent(userId, status))
  }
  let activeBase = focused
    ? focused.base
    : cacheable && (!focus || notebookFullBase?.path === path)
      ? notebookFullBase
      : undefined
  const started = performance.now()
  let response = await accountFetch(
    path,
    userId,
    undefined,
    undefined,
    cached?.validator,
    signal,
    activeBase?.token,
  )
  if (response.status === 304) {
    if (
      cached?.validator &&
      privateReadScope === scope &&
      localGrant(userId)?.generation === generation &&
      epoch === privateReadSequence &&
      (focused ? focusedReads.get(path) : privateReads.get(cacheKey)) === cached
    ) {
      const key =
        cached.value !== null && typeof cached.value === 'object' ? cached.value : undefined
      const snapshot =
        (key && parsedNotebookViews.get(key)) ?? notebookViewSchema.parse(cached.value)
      if (snapshot.focus && snapshot.focus.kind !== focus?.kind)
        throw new InvalidNotebookSnapshotError()
      if (key) parsedNotebookViews.set(key, snapshot)
      if (!signal?.aborted) {
        if (focused) {
          focusedReads.delete(path)
          focusedReads.set(path, focused)
        }
        const elapsed = performance.now() - started
        metric('notebookUnchanged')
        metric('notebookMs', elapsed)
      }
      return snapshot
    }
    if (privateReadScope !== scope || localGrant(userId)?.generation !== generation)
      throw new NeonRequestError(409)
    activeBase = undefined
    response = await accountFetch(path, userId, undefined, undefined, undefined, signal, undefined)
  }
  if (response.ok && response.headers.get(notebookDeltaHeader) === '1') {
    if (privateReadScope !== scope || localGrant(userId)?.generation !== generation)
      throw new NeonRequestError(409)
    if (!activeBase) throw new InvalidNotebookSnapshotError()
    if (epoch !== privateReadSequence) {
      activeBase = undefined
      response = await accountFetch(
        path,
        userId,
        undefined,
        undefined,
        undefined,
        signal,
        undefined,
      )
    }
  }
  if (!response.ok) {
    if (response.status === 401 || response.status === 403) deny(response.status)
    throw new NeonRequestError(response.status)
  }
  const isDelta = response.headers.get(notebookDeltaHeader) === '1'
  const raw: unknown = await response.json()
  let snapshot: NotebookView
  let baselineBytes: number | undefined
  if (isDelta) {
    if (!activeBase) throw new InvalidNotebookSnapshotError()
    if (
      privateReadScope !== scope ||
      localGrant(userId)?.generation !== generation ||
      epoch !== privateReadSequence
    )
      throw new NeonRequestError(409)
    snapshot = applyNotebookDelta(activeBase.snapshot, raw)
    // A replacement may cover a different slice, so it ends this size comparison.
    if ((raw as NotebookDelta).delta !== 'focus_replace') baselineBytes = activeBase.fullBodyBytes
  } else {
    snapshot = notebookViewSchema.parse(raw)
  }
  if (snapshot.focus && snapshot.focus.kind !== focus?.kind)
    throw new InvalidNotebookSnapshotError()
  parsedNotebookViews.set(snapshot, snapshot)
  const responseBytes = signal?.aborted ? undefined : encodedBodyBytes(response)
  const validator = response.headers.get('ETag')
  const baseToken = parseNotebookBaseToken(response.headers.get(notebookBaseHeader))
  const currentScope =
    privateReadScope === scope &&
    localGrant(userId)?.generation === generation &&
    epoch === privateReadSequence
  const latest = focus
    ? latestFocusRequest.get(path) === seq
    : version === privateReadVersions.get(cacheKey)
  if (cacheable && currentScope && latest && !signal?.aborted) {
    const actualMode = snapshot.focus ? 'focus' : 'full'
    const base: NotebookBaseEntry | undefined =
      baseToken?.mode === actualMode
        ? {
            path,
            mode: actualMode,
            token: baseToken.token,
            snapshot,
            seq,
            fullBodyBytes: isDelta ? baselineBytes : responseBytes,
          }
        : undefined
    if (snapshot.focus) {
      rememberFocus(path, { validator: validator ?? undefined, value: snapshot, base })
    } else if (!notebookFullBase || seq >= notebookFullBase.seq) {
      // Small notebooks can arrive through a focused URL. Keep just one full
      // snapshot and only send its ETag back to the exact URL that issued it.
      focusedReads.delete(path)
      notebookFullBase = base
      if (validator) privateReads.set(cacheKey, { path, validator, value: snapshot })
      else privateReads.delete(cacheKey)
    }
  }
  if (currentScope && !signal?.aborted) {
    const elapsed = performance.now() - started
    metric(isDelta ? 'notebookDelta' : 'notebookFull')
    metric('notebookMs', elapsed)
    if (responseBytes !== undefined) {
      metric('notebookBytes', responseBytes)
      if (baselineBytes !== undefined) {
        metric('baselineBytes', baselineBytes)
        metric('deltaBytes', responseBytes)
      }
    }
  }
  return snapshot
}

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
  const seq = ++notebookRequestSeq
  try {
    return await fetchNotebookView(path, userId, focus, seq, signal)
  } catch (cause) {
    if (cause instanceof NeonRequestError || cause instanceof InvalidNotebookSnapshotError)
      throw cause
    if (
      cause instanceof z.ZodError ||
      cause instanceof SyntaxError ||
      cause instanceof NotebookDeltaError
    )
      throw new InvalidNotebookSnapshotError()
    throw new Error('The request failed. Please try again.')
  } finally {
    if (latestFocusRequest.get(path) === seq) latestFocusRequest.delete(path)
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
