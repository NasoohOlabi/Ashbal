import { z } from 'zod'
import { attendanceScopeKey, statuses, type Attendance, type projectEvents } from '../shared/ledger'

const index = z.int().nonnegative()

// A register contains two packed integer arrays per enrollment. Validate every
// element, including holes, without constructing a Zod result per minute or mark.
function packedIntegers(min: number, max: number) {
  return z
    .custom<number[]>((values) => {
      if (!Array.isArray(values)) return false
      for (const value of values) {
        if (!Number.isSafeInteger(value) || value < min || value > max) return false
      }
      return true
    })
    .transform((values) => values.slice())
}

const compactSummarySchema = z.object({
  dates: z.array(z.iso.date()),
  students: z.array(z.uuid()),
  enrollments: z.array(z.uuid()),
  marks: z.array(z.tuple([index, index.nullable(), packedIntegers(0, Number.MAX_SAFE_INTEGER)])),
  receivedMinutes: z.array(packedIntegers(-144_000_000_000, 144_000_000_000)).optional(),
  notes: z.array(z.tuple([index, index])),
})

// Preserve the validated dictionary while its decoded summary is in use.
// Persisting every expanded mark would copy the same student and enrollment
// IDs thousands of times and require validating those copies on every open.
const compact = new WeakMap<object, z.infer<typeof compactSummarySchema>>()

export const notebookSummarySchema = compactSummarySchema.transform((input, context) => {
  const { dates, students, enrollments, marks, receivedMinutes, notes } = input
  const attendance: { value: Attendance; receivedAtMinute?: number | undefined }[] = []
  const noteCounts = new Map<string, number>()
  const invalid = () => {
    context.addIssue({ code: 'custom', message: 'Invalid notebook summary index' })
    return z.NEVER
  }
  if (receivedMinutes && receivedMinutes.length !== marks.length) return invalid()
  for (const [row, [studentIndex, enrollmentIndex, entries]] of marks.entries()) {
    const studentId = students[studentIndex]
    const enrollmentId = enrollmentIndex === null ? undefined : enrollments[enrollmentIndex]
    const minutes = receivedMinutes?.[row]
    if (!studentId || (enrollmentIndex !== null && !enrollmentId)) return invalid()
    if (minutes && minutes.length !== entries.length) return invalid()
    for (let mark = 0; mark < entries.length; mark++) {
      const entry = entries[mark]
      const date = dates[Math.floor(entry / statuses.length)]
      if (!date) return invalid()
      attendance.push({
        receivedAtMinute: minutes?.[mark],
        value: {
          kind: 'attendance',
          studentId,
          enrollmentId,
          date,
          status: statuses[entry % statuses.length],
        },
      })
    }
  }
  for (const [studentIndex, count] of notes) {
    const studentId = students[studentIndex]
    if (!studentId) return invalid()
    noteCounts.set(studentId, count)
  }
  const summary = { attendance, noteCounts }
  compact.set(summary, input)
  return summary
})

export type NotebookSummary = z.infer<typeof notebookSummarySchema>

export function compactSummary(summary: NotebookSummary) {
  return compact.get(summary) ?? summary
}

// Focused summaries contain totals from the server. Apply subsequent local
// marks and clears once, in the same order used for a complete notebook.
export function summaryAttendance(
  summary: NotebookSummary | undefined,
  versions: ReturnType<typeof projectEvents>['attendanceVersions'],
) {
  if (!versions.size) return summary?.attendance ?? []
  const attendance = new Map(
    summary?.attendance.map((record) => [attendanceScopeKey(record.value), record]),
  )
  for (const [key, { value, event }] of versions) {
    if (value) {
      const receivedTime = Date.parse(event.receivedAt)
      attendance.set(key, {
        value,
        receivedAtMinute: Number.isFinite(receivedTime)
          ? Math.floor(receivedTime / 60_000)
          : undefined,
      })
    } else attendance.delete(key)
  }
  return [...attendance.values()]
}
