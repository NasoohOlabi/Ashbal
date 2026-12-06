import { createHash } from 'node:crypto'
import type { PoolClient } from 'pg'
import { z } from 'zod'
import {
  applyGradeChanges,
  gradeChangesConflict,
  gradeValuesSchema,
  type GradeOperation,
  type GradeOutcome,
} from '../shared/gradeSync'

export async function saveGradeEdit(
  db: PoolClient,
  subject: string,
  grant: GradeOperation['grant'],
  operation: GradeOperation,
  submittedGrant = operation.grant,
): Promise<GradeOutcome> {
  if (
    grant.id !== operation.grant.id ||
    grant.id !== submittedGrant.id ||
    grant.expiresAt !== submittedGrant.expiresAt
  )
    return { status: 'blocked' }
  const fingerprint = createHash('sha256')
    .update(JSON.stringify([subject, operation]))
    .digest('hex')
  // The surrounding authorized transaction commits the grade and its receipt together.
  await db.query("SELECT pg_advisory_xact_lock(hashtextextended('grade-sync:' || $1, 0))", [
    operation.requestId,
  ])
  const receipt = await db.query(
    'SELECT fingerprint FROM grade_sync_receipts WHERE request_id = $1',
    [operation.requestId],
  )
  const existing = z.string().optional().parse(receipt.rows[0]?.fingerprint)
  if (existing !== undefined) return { status: existing === fingerprint ? 'accepted' : 'blocked' }
  const row = await db.query(
    `SELECT practical::float8 AS practical, theory::float8 AS theory, notes,
      COALESCE((edit_time, edit_id) >= ($2::timestamptz, $3::uuid), false) AS stale
      FROM course_enrollments WHERE id = $1 FOR UPDATE`,
    [operation.id, operation.editTime ?? null, operation.requestId],
  )
  if (!row.rowCount) return { status: 'blocked' }
  const current = gradeValuesSchema.parse({
    practical: row.rows[0].practical,
    theory: row.rows[0].theory,
    notes: row.rows[0].notes,
  })
  if (operation.editTime && row.rows[0].stale) return { status: 'conflict', current }
  if (!operation.editTime && gradeChangesConflict(current, operation.fields))
    return { status: 'conflict', current }
  const next = applyGradeChanges(current, operation.fields)
  const practicalChanged = next.practical !== current.practical
  const theoryChanged = next.theory !== current.theory
  const notesChanged = next.notes !== current.notes
  if (operation.editTime || practicalChanged || theoryChanged || notesChanged) {
    // Keep untouched numeric values in PostgreSQL at their original precision.
    await db.query(
      `UPDATE course_enrollments
       SET practical = CASE WHEN $2 THEN $3 ELSE practical END,
           theory = CASE WHEN $4 THEN $5 ELSE theory END,
           notes = COALESCE($6, notes)
       WHERE id = $1`,
      [
        operation.id,
        practicalChanged,
        next.practical,
        theoryChanged,
        next.theory,
        notesChanged ? next.notes : null,
      ],
    )
  }
  await db.query('INSERT INTO grade_sync_receipts (request_id, fingerprint) VALUES ($1, $2)', [
    operation.requestId,
    fingerprint,
  ])
  return { status: 'accepted' }
}
