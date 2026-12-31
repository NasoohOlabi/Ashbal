import { expect, test } from 'vitest-runner'
import { Pool } from 'pg'
import { catalogEdit, CatalogRevisions } from '../src/accountRequest'

test('catalog writes keep server revisions in submitted ID order', () => {
  const first = { id: crypto.randomUUID(), revision: '0' }
  const second = { id: crypto.randomUUID(), revision: '9007199254740993' }
  const rows = [first, second]
  expect(catalogEdit({ ids: [second.id, first.id] }, rows).base).toBe('9007199254740993,0')
  expect(catalogEdit({ id: first.id }, rows).base).toBe('0')
  expect(catalogEdit({ id: crypto.randomUUID() }, rows).base).toBeUndefined()
})

test('pending course edits follow this screen?s acknowledged revisions only', () => {
  const versions = new CatalogRevisions()
  const rows = [
    { id: crypto.randomUUID(), revision: '41' },
    { id: crypto.randomUUID(), revision: '41' },
  ]
  const edit = catalogEdit({ id: rows[0].id }, rows)
  versions.acknowledge(edit, { revision: '42' })
  versions.acknowledge(versions.advance(edit), { revision: '45' })
  expect(versions.advance(catalogEdit({ ids: rows.map((row) => row.id) }, rows)).base).toBe('45,41')
  expect(versions.advance({ ...edit, base: '43' }).base).toBe('43')
  expect(edit.base).toBe('41')
})

const databaseUrl = process.env.TEST_RAILWAY_DATABASE_URL
const integration = databaseUrl ? test : test.skip

integration('record versions reject stale edits regardless of arrival order', async () => {
  if (!databaseUrl) throw new Error('Disposable database required')
  const pool = new Pool({ connectionString: databaseUrl })
  const db = await pool.connect()
  try {
    await db.query('BEGIN')
    const studentId = crypto.randomUUID()
    const courseId = crypto.randomUUID()
    const ids = [crypto.randomUUID(), crypto.randomUUID()]
    await db.query("INSERT INTO students (id, name, group_name) VALUES ($1, 'Synthetic', '')", [
      studentId,
    ])
    await db.query("INSERT INTO courses (id, name) VALUES ($1, 'Synthetic')", [courseId])
    await db.query(
      'INSERT INTO course_enrollments (id, course_id, student_id, level) VALUES ($1, $2, $3, $4)',
      [ids[0], courseId, studentId, 'base'],
    )
    // A course/student pair is unique, so create the second record for another course.
    const otherCourse = crypto.randomUUID()
    await db.query("INSERT INTO courses (id, name) VALUES ($1, 'Synthetic 2')", [otherCourse])
    await db.query(
      'INSERT INTO course_enrollments (id, course_id, student_id, level) VALUES ($1, $2, $3, $4)',
      [ids[1], otherCourse, studentId, 'base'],
    )
    const older = new Date(Date.now() + 10_000).toISOString()
    const newer = new Date(Date.now() + 20_000).toISOString()
    async function save(id: string, time: string, level: string, editId = crypto.randomUUID()) {
      await db.query(
        "SELECT set_config('wartaq.edit_time', $1, true), set_config('wartaq.edit_id', $2, true)",
        [time, editId],
      )
      await db.query('UPDATE course_enrollments SET level = $2 WHERE id = $1', [id, level])
    }
    await save(ids[0], older, 'old')
    const winningId = 'ffffffff-ffff-4fff-bfff-ffffffffffff'
    await save(ids[0], newer, 'new', winningId)
    await save(ids[1], newer, 'new', winningId)
    async function rejects(edit: () => Promise<void>) {
      await db.query('SAVEPOINT rejected_edit')
      let errorCode: unknown
      try {
        await edit()
      } catch (error) {
        errorCode = error instanceof Error && 'code' in error ? error.code : undefined
      } finally {
        await db.query('ROLLBACK TO SAVEPOINT rejected_edit')
      }
      expect(errorCode).toBe('W0001')
    }
    await rejects(() => save(ids[1], older, 'old'))
    await rejects(() => save(ids[1], newer, 'lower UUID', '00000000-0000-4000-8000-000000000000'))
    await rejects(() => save(ids[1], new Date(Date.now() + 600_000).toISOString(), 'fast clock'))
    const result = await db.query(
      'SELECT level FROM course_enrollments WHERE id = ANY($1::uuid[])',
      [ids],
    )
    expect(result.rows.map((row) => row.level)).toEqual(['new', 'new'])
    // A fast legacy device cannot freeze a row for a checked server write.
    await db.query("SELECT set_config('wartaq.edit_time', '', true)")
    const checked = await db.query(
      "UPDATE course_enrollments SET level='checked' WHERE id=$1 RETURNING level,edit_xid=txid_current() AS revised",
      [ids[1]],
    )
    expect(checked.rows).toEqual([{ level: 'checked', revised: true }])
  } finally {
    await db.query('ROLLBACK')
    db.release()
    await pool.end()
  }
})
