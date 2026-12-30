import { useEffect, useState } from 'react'
import { z } from 'zod'
import { accountFetch } from '../accountRequest'
import { subscribeWorkspaceChanges } from '../syncStream'

export const labelSchema = z.object({ ar: z.string().max(160), en: z.string().max(160) })
const guidanceSchema = z.object({ ar: z.string().max(1200), en: z.string().max(1200) }).optional()
const key = z.string().max(48)
const answer = z.union([z.string().max(48), z.number().int().min(0).max(604)])
const answers = z.record(key, answer)
const points = z.number().int().nonnegative().nullable()
const grade = z.number().min(0).max(100).nullable()
const day = z.iso.date()
const optionSchema = z.object({
  id: key,
  label: labelSchema,
  marks: z.number().int().nonnegative().nullable().optional(),
})
const taskSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('choice'),
    id: key,
    label: labelSchema,
    guidance: guidanceSchema,
    options: z.array(optionSchema).max(12),
  }),
  z.object({
    type: z.literal('count'),
    id: key,
    label: labelSchema,
    guidance: guidanceSchema,
    max: z.number().int().max(604),
    target: z.number().int().positive(),
    maxMarks: z.number().int().nonnegative().optional(),
    unit: labelSchema,
  }),
  z.object({
    type: z.literal('rating'),
    id: key,
    label: labelSchema,
    guidance: guidanceSchema,
    min: z.number().int().min(1),
    max: z.number().int().max(100),
    step: z.number().int().positive(),
    maxMarks: z.number().int().nonnegative().optional(),
    lowLabel: labelSchema,
    highLabel: labelSchema,
    feedback: z.enum(['star', 'cub']).nullish(),
  }),
])
export const formSchema = z.object({
  label: labelSchema,
  cap: z.number().int().nonnegative(),
  hideMarks: z.boolean().optional(),
  noteGuidance: guidanceSchema,
  sections: z
    .array(z.object({ id: key, label: labelSchema, items: z.array(taskSchema).max(64) }))
    .max(12),
})
const calendarSchema = z.object({
  days: z
    .array(
      z.object({
        date: day,
        scheduled: z.boolean(),
        saved: z.boolean(),
        grade: grade.optional(),
        points: points.optional(),
      }),
    )
    .max(366),
  reported: z.number().int().nonnegative(),
  scheduled: z.number().int().nonnegative(),
  points,
  grade,
})
export const mineSchema = z.object({
  today: day,
  from: day,
  through: day,
  student: z.string(),
  assignments: z.array(
    z.object({
      id: z.uuid(),
      courseId: z.uuid(),
      courseName: z.string(),
      pointsEnabled: z.boolean(),
      standings: z.boolean().default(false),
      label: labelSchema,
      due: z.boolean(),
      calendar: calendarSchema.optional(),
    }),
  ),
})
export const daySchema = z.object({
  date: day,
  version: z.number().int().positive(),
  revision: z.uuid().nullable(),
  draft: z
    .object({
      revision: z.uuid(),
      version: z.number().int().positive(),
      form: formSchema.nullish(),
      answers,
      familyNote: z.string().max(1000),
    })
    .nullish(),
  form: formSchema,
  answers,
  familyNote: z.string().max(1000).default(''),
  editable: z.boolean(),
  grade,
  earned: z.number().nonnegative(),
  available: z.number().int().nonnegative(),
  points,
})
export type Form = z.infer<typeof formSchema>
export type HomeworkTask = z.infer<typeof taskSchema>
export type Answers = z.infer<typeof answers>
export type HomeworkDay = z.infer<typeof daySchema>
export type Mine = z.infer<typeof mineSchema>
const notificationRowSchema = z.object({
  id: z.uuid(),
  date: day,
  reportRevision: z.uuid(),
  revision: z.uuid(),
  sequence: z.string().regex(/^\d+$/),
  unread: z.boolean(),
  reportedAt: z.iso.datetime(),
  corrected: z.boolean(),
  grade,
  points,
  officialGrade: grade,
  officialPoints: points,
  outstanding: z.boolean(),
  courseId: z.uuid(),
  courseName: z.string(),
  assignment: z.uuid(),
  label: labelSchema,
  student: z.string(),
})
const reviewRowSchema = notificationRowSchema.extend({
  studentId: z.uuid(),
  pending: z.array(key),
  answers,
  officialAnswers: answers,
  rubric: formSchema,
  familyNote: z.string().max(1000).default(''),
})
const reviewPageSchema = z.object({
  next: z.string().regex(/^\d+$/).nullable(),
  unread: z.number().int().nonnegative(),
  outstanding: z.number().int().nonnegative(),
})
export const notificationsSchema = reviewPageSchema.extend({
  rows: z.array(notificationRowSchema).max(50),
})
export const reviewsSchema = reviewPageSchema.extend({ rows: z.array(reviewRowSchema).max(50) })
export const courseSummarySchema = z.object({
  assignment: z.uuid().nullable(),
  assignments: z.array(z.object({ id: z.uuid(), label: labelSchema })).max(100),
  truncated: z.boolean(),
  rows: z
    .array(
      z.object({
        name: z.string(),
        studentId: z.uuid(),
        reported: z.number(),
        scheduled: z.number(),
        review: z.number(),
        grade,
        officialGrade: grade,
        points,
        officialPoints: points,
        days: z
          .array(
            z.object({
              date: day,
              occurrence: z.uuid().nullable(),
              state: z.enum([
                'missing',
                'unscheduled',
                'future',
                'excused',
                'outstanding',
                'approved',
                'revised',
              ]),
            }),
          )
          .max(90),
      }),
    )
    .max(100),
})
export type Notification = z.infer<typeof notificationRowSchema>
export type Review = z.infer<typeof reviewRowSchema>
export const decisionsSchema = z.object({
  results: z
    .array(
      z.object({
        requestId: z.uuid(),
        occurrence: z.uuid(),
        outcome: z.discriminatedUnion('status', [
          z.object({ status: z.literal('ok'), revision: z.uuid() }),
          z.object({ status: z.enum(['unavailable', 'conflict', 'invalid', 'retry']) }),
        ]),
      }),
    )
    .max(50),
})
export const standingsSchema = z.object({
  rows: z.array(
    z
      .object({
        name: z.string(),
        isSelf: z.boolean(),
        score: z.number().int(),
        rank: z.number().int().positive().nullable(),
      })
      .strict(),
  ),
})
export const programsSchema = z.object({
  today: day,
  templates: z.array(z.object({ id: key, rubric: formSchema })),
  programs: z.array(
    z.object({ id: z.uuid(), revision: z.number().int(), retired: z.boolean(), draft: formSchema }),
  ),
  assignments: z.array(
    z.object({
      id: z.uuid(),
      course: z.uuid(),
      program: z.uuid(),
      audience: z.enum(['course', 'group', 'selected']),
      group: z.uuid().nullable(),
      cadence: z.enum(['daily', 'weekdays', 'once']),
      weekdays: z.array(z.number().int().min(1).max(7)),
      startsOn: day,
      endsOn: day.nullable(),
      revision: z.number().int(),
      paused: z.boolean(),
      retired: z.boolean(),
      versions: z
        .array(z.object({ date: day, version: z.number().int().positive(), rubric: formSchema }))
        .nullable(),
    }),
  ),
  courses: z.array(z.object({ id: z.uuid(), name: z.string() })),
  groups: z.array(z.object({ id: z.uuid(), course: z.uuid(), name: z.string() })).default([]),
})

export class HomeworkError extends Error {
  constructor(readonly status: number) {
    super('Homework request failed')
  }
}

export function homeworkPath(surface: string, values: Record<string, string> = {}) {
  const query = new URLSearchParams(Object.entries(values).filter(([, value]) => !!value))
  return `/api/homework/${surface}${query.size ? '?' + query.toString() : ''}`
}

export async function homeworkRequest<T>(
  path: string,
  userId: string,
  schema: z.ZodType<T>,
  body?: unknown,
  signal?: AbortSignal,
) {
  const response = await accountFetch(path, userId, body, undefined, undefined, signal)
  if (!response.ok) throw new HomeworkError(response.status)
  return schema.parse(await response.json())
}

export const homeworkDecisions = new EventTarget()
const decisionViews = new Set<z.ZodType>([reviewsSchema, notificationsSchema, courseSummarySchema])

export function useHomework<T>(path: string, userId: string, schema: z.ZodType<T>, active = true) {
  const [results, setResults] = useState<{
    path: string
    userId: string
    data?: T
    error?: unknown
  }>()
  const [version, setVersion] = useState(0)
  useEffect(() => {
    if (!active) return
    let request: AbortController | undefined
    function load() {
      request?.abort()
      const current = new AbortController()
      request = current
      void homeworkRequest(path, userId, schema, undefined, current.signal).then(
        (data) => {
          if (!current.signal.aborted) setResults({ path, userId, data })
        },
        (error: unknown) => {
          if (!current.signal.aborted) setResults({ path, userId, error })
        },
      )
    }
    load()
    const unsubscribe = subscribeWorkspaceChanges(userId, load, { skipInitial: true })
    const reports = decisionViews.has(schema)
    if (reports) homeworkDecisions.addEventListener(userId, load)
    return () => {
      if (reports) homeworkDecisions.removeEventListener(userId, load)
      unsubscribe()
      request?.abort()
    }
  }, [path, userId, schema, version, active])
  const result = active && results?.path === path && results.userId === userId ? results : undefined
  return { data: result?.data, error: result?.error, retry: () => setVersion((value) => value + 1) }
}

export function shiftDay(day: string, offset: number) {
  const date = new Date(`${day}T12:00:00Z`)
  date.setUTCDate(date.getUTCDate() + offset)
  return date.toISOString().slice(0, 10)
}

export function formatDay(date: string, language: string, weekday: 'short' | 'long' = 'short') {
  return new Intl.DateTimeFormat(language, {
    weekday,
    day: 'numeric',
    month: 'short',
    timeZone: 'UTC',
  }).format(new Date(`${date}T12:00:00Z`))
}

export function formatGrade(grade: number | null | undefined, language: string) {
  return grade == null
    ? '—'
    : new Intl.NumberFormat(language, {
        maximumFractionDigits: 1,
        style: 'percent',
        numberingSystem: language === 'ar' ? 'arab' : 'latn',
      }).format(grade / 100)
}
