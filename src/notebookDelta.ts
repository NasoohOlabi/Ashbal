import { z } from 'zod'
import { eventSchema, projectedAttendanceSchema } from '../shared/ledger'
import { neonSnapshotSchema } from '../shared/neon'
import { notebookSummarySchema } from './notebookSummary'

export const notebookBaseHeader = 'X-Notebook-Base'
export const notebookDeltaHeader = 'X-Notebook-Delta'

const optionalId = z.union([z.uuid(), z.literal('')])
export const notebookScopeSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('session'), date: z.iso.date(), course: optionalId }),
  z.object({ kind: z.literal('summary'), course: optionalId }),
  z.object({ kind: z.literal('student'), student: z.uuid() }),
  z.object({ kind: z.literal('register') }),
  z.object({ kind: z.literal('catalog') }),
  z.object({
    kind: z.literal('history'),
    course: optionalId,
    student: optionalId,
    before: z.string().regex(/^(?:[1-9]\d{0,18})?$/),
  }),
])
export type NotebookFocus = z.infer<typeof notebookScopeSchema>

const commonFocus = [
  z.object({
    kind: z.literal('session'),
    recordedEnrollmentIds: z.array(z.uuid()),
    presentCountsByStudentId: z.record(z.uuid(), z.number().int().positive()).optional(),
  }),
  z.object({
    kind: z.literal('student'),
    sessionDates: z.record(z.uuid(), z.array(z.iso.date())).optional(),
  }),
  z.object({ kind: z.literal('catalog') }),
  z.object({
    kind: z.literal('history'),
    nextBefore: z
      .string()
      .regex(/^[1-9]\d{0,18}$/)
      .nullable(),
    reversedIds: z.array(z.uuid()),
  }),
] as const

export const notebookFocusSchema = z.discriminatedUnion('kind', [
  ...commonFocus,
  z.object({ kind: z.literal('summary'), summary: notebookSummarySchema }),
  z.object({ kind: z.literal('register'), summary: notebookSummarySchema }),
])

// IndexedDB stores the decoded summary (including the Map), not the wire indices.
const savedSummary = z.object({
  attendance: z.array(
    z.object({
      value: projectedAttendanceSchema,
      receivedAtMinute: z.int().optional(),
    }),
  ),
  noteCounts: z.map(z.uuid(), z.int().nonnegative()),
})
export const savedNotebookFocusSchema = z.discriminatedUnion('kind', [
  ...commonFocus,
  z.object({ kind: z.literal('summary'), summary: savedSummary }),
  z.object({ kind: z.literal('register'), summary: savedSummary }),
])

export const notebookViewSchema = neonSnapshotSchema.extend({
  focus: notebookFocusSchema.optional(),
})
export type NotebookView = z.infer<typeof notebookViewSchema>

export const notebookDeltaSchema = z.discriminatedUnion('delta', [
  z.strictObject({
    delta: z.literal('append'),
    baseCount: z.number().int().nonnegative(),
    events: z.array(eventSchema),
  }),
  z.strictObject({
    delta: z.literal('focus_append'),
    baseCount: z.number().int().nonnegative(),
    events: z.array(eventSchema),
    focus: notebookFocusSchema,
  }),
  z.strictObject({
    delta: z.literal('focus_replace'),
    events: z.array(eventSchema),
    focus: notebookFocusSchema,
  }),
])
export type NotebookDelta = z.infer<typeof notebookDeltaSchema>

export class NotebookDeltaError extends Error {
  constructor(message: string) {
    super(message)
  }
}

const notebookBaseTokenPattern =
  /^v1:(full|focus):[A-Za-z0-9_-]{43}:(?:0|[1-9]\d*):[A-Za-z0-9_-]{43}$/

export function parseNotebookBaseToken(
  value: string | null,
): { mode: 'full' | 'focus'; token: string } | null {
  if (!value) return null
  const match = notebookBaseTokenPattern.exec(value)
  if (!match) return null
  return { mode: match[1] === 'focus' ? 'focus' : 'full', token: value }
}

export function applyNotebookDelta(base: NotebookView, rawDelta: unknown): NotebookView {
  const delta = notebookDeltaSchema.parse(rawDelta)
  let recombined: unknown
  switch (delta.delta) {
    case 'append':
      if (base.focus !== undefined || delta.baseCount !== base.events.length)
        throw new NotebookDeltaError('Mismatched full notebook delta base')
      recombined = {
        teacher: base.teacher,
        students: base.students,
        courses: base.courses,
        enrollments: base.enrollments,
        events: [...base.events, ...delta.events],
      }
      break
    case 'focus_append':
      if (base.focus === undefined || delta.baseCount !== base.events.length)
        throw new NotebookDeltaError('Mismatched focused notebook delta base')
      recombined = {
        teacher: base.teacher,
        students: base.students,
        courses: base.courses,
        enrollments: base.enrollments,
        events: [...base.events, ...delta.events],
        focus: delta.focus,
      }
      break
    case 'focus_replace':
      if (base.focus === undefined)
        throw new NotebookDeltaError('Mismatched focused notebook delta base')
      recombined = {
        teacher: base.teacher,
        students: base.students,
        courses: base.courses,
        enrollments: base.enrollments,
        events: delta.events,
        focus: delta.focus,
      }
      break
  }
  return notebookViewSchema.parse(recombined)
}
