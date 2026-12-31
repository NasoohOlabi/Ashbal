import { createHash, randomBytes } from 'node:crypto'
import type { PoolClient } from 'pg'

const prefix = 'wartaq:invitation-link:'

export const signInEligibility = `a.active AND (a.expires_at IS NULL OR a.expires_at > now())
  AND ((a.role = 'student' AND EXISTS (SELECT 1 FROM students s WHERE s.id = a.student_id AND s.active))
    OR (a.role IN ('teacher', 'administrator') AND EXISTS (SELECT 1 FROM teachers t
      WHERE t.id = a.teacher_id AND t.active AND (t.expires_at IS NULL OR t.expires_at > now()))))`

export function invitationIdentifier(code: string) {
  return prefix + createHash('sha256').update(code).digest('hex')
}

export async function revokeInvitation(db: PoolClient, userId: string) {
  await db.query(
    'DELETE FROM neon_auth.verification WHERE starts_with(identifier, $1) AND value = $2',
    [prefix, userId],
  )
}

export async function issueInvitation(db: PoolClient, userId: string) {
  const code = randomBytes(16).toString('hex')
  await revokeInvitation(db, userId)
  await db.query(
    `INSERT INTO neon_auth.verification (identifier, value, "expiresAt")
     VALUES ($1, $2, now() + interval '7 days')`,
    [invitationIdentifier(code), userId],
  )
  return code
}
