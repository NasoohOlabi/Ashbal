import { z } from 'zod'
import { eventSchema, type LedgerEvent } from '../shared/ledger'
import { neonSnapshotSchema, neonTeacherSchema } from '../shared/neon'
import {
  notebookScopeSchema,
  savedNotebookFocusSchema,
  type NotebookFocus,
  type NotebookView,
} from './notebookDelta'

// Large notebooks share one authorized catalog. Only the events and projection
// for a matching course, date, student or history cursor can fill that page.
const catalogSchema = neonSnapshotSchema.omit({ events: true }).extend({
  teacher: neonTeacherSchema.omit({ invitationProfile: true }),
})
const pageSchema = z.object({
  scope: notebookScopeSchema,
  focus: savedNotebookFocusSchema,
  events: z.array(eventSchema),
})
// Keep the index small. A register can contain over 100,000 marks. Opening
// a session or acknowledging a write should not copy that register.
const sliceSchema = z.object({
  scope: notebookScopeSchema,
  changes: z.array(eventSchema),
})
const recentPerKind = 4
export const savedViewsSchema = z.object({
  catalog: catalogSchema,
  slices: z.array(sliceSchema),
  largeNotebook: z.boolean().optional(),
  baseRevision: z.uuid().optional(),
})
export type SavedViews = z.infer<typeof savedViewsSchema>

// Request and decoded fields may arrive in different orders.
export function scopeKey(scope: NotebookFocus) {
  return JSON.stringify(scope, Object.keys(scope).sort())
}

export function rememberView(
  previous: SavedViews | null,
  scope: NotebookFocus,
  view: NotebookView,
): SavedViews {
  const catalog = catalogSchema.parse(view)
  if (scope.kind === 'catalog') return { ...previous, catalog, slices: previous?.slices ?? [] }
  const slice = { scope, changes: [] }
  let count = 1
  const slices = (previous?.slices ?? []).filter((entry) => {
    if (entry.scope.kind !== scope.kind) return true
    if (scopeKey(entry.scope) === scopeKey(slice.scope)) return false
    return ++count <= recentPerKind
  })
  return { ...previous, catalog, slices: [slice, ...slices] }
}

export function selectView(
  saved: SavedViews,
  scope: NotebookFocus,
  preference?: string,
): SavedViews['slices'][number] | undefined {
  if (scope.kind === 'catalog') return { scope, changes: [] }
  // An implicit entry may refer to a saved course. Explicit "none" and "all"
  // must never borrow a course-specific session or summary.
  if (preference !== undefined) {
    const { courses } = saved.catalog
    const course =
      courses.find(({ id }) => id === preference)?.id ??
      courses.find((entry) => entry.open && entry.globalDefault)?.id
    if (course) {
      if (scope.kind === 'session') scope = { ...scope, course }
      if (scope.kind === 'summary' || scope.kind === 'register') scope = { kind: 'summary', course }
    }
  }
  const key = scopeKey(scope)
  return saved.slices.find((item) => scopeKey(item.scope) === key)
}

export function savedView(
  saved: SavedViews,
  { scope, changes }: SavedViews['slices'][number],
  data?: unknown,
): NotebookView | undefined {
  if (scope.kind === 'catalog') return { ...saved.catalog, events: [], focus: scope }
  const page = pageSchema.safeParse(data).data
  if (!page || page.focus.kind !== scope.kind || scopeKey(page.scope) !== scopeKey(scope)) return
  if (changes.length) {
    const ids = new Set(page.events.map(({ id }) => id))
    for (const event of changes) if (!ids.has(event.id)) page.events.push(event)
  }
  return { ...saved.catalog, focus: page.focus, events: page.events }
}

// Keep a committed local change visible even if the subsequent read is lost.
// The normal full read supersedes all of these slices atomically.
export function recordViewEvent(saved: SavedViews, event: LedgerEvent) {
  const { payload } = event
  if (payload.kind !== 'attendance' && payload.kind !== 'note') return
  const enrollment =
    payload.kind === 'attendance'
      ? saved.catalog.enrollments.find(({ id }) => id === payload.enrollmentId)
      : undefined
  for (const { scope, changes } of saved.slices) {
    if (changes.some(({ id }) => id === event.id)) continue
    if (scope.kind === 'student' && scope.student !== payload.studentId) continue
    if (
      scope.kind === 'session' &&
      (payload.kind !== 'attendance' ||
        scope.date !== payload.date ||
        scope.course !== enrollment?.courseId)
    )
      continue
    if (
      scope.kind === 'summary' &&
      payload.kind === 'attendance' &&
      scope.course !== enrollment?.courseId
    )
      continue
    if (scope.kind === 'history' || scope.kind === 'catalog') continue
    changes.push(event)
  }
}
