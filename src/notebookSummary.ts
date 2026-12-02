import { z } from 'zod'
import { statuses, type Attendance } from '../shared/ledger'

const index = z.int().nonnegative()

export const notebookSummarySchema = z
  .object({
    dates: z.array(z.iso.date()),
    students: z.array(z.uuid()),
    enrollments: z.array(z.uuid()),
    marks: z.array(z.tuple([index, index.nullable(), z.array(index)])),
    receivedMinutes: z
      .array(z.array(z.int().min(-144_000_000_000).max(144_000_000_000)))
      .optional(),
    notes: z.array(z.tuple([index, index])),
  })
  .transform(({ dates, students, enrollments, marks, receivedMinutes, notes }, context) => {
    const attendance: { value: Attendance; receivedAtMinute?: number }[] = []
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
      for (const [mark, entry] of entries.entries()) {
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
    return { attendance, noteCounts }
  })

export type NotebookSummary = z.infer<typeof notebookSummarySchema>
