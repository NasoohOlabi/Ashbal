import { Client } from 'pg'
import { expect, test } from 'vitest-runner'
import { saveSeed, validateSeed } from '../scripts/seed-workbooks'

const id = (suffix: number) => `20000000-0000-4000-8000-${String(suffix).padStart(12, '0')}`
const studentId = id(1)
const groupId = id(2)
const teacherId = id(3)
const staffId = id(4)
const courseId = id(5)
const enrollmentId = id(6)
const seed = {
  version: 1,
  teachers: [{ id: teacherId, name: 'Synthetic Teacher' }],
  groups: [{ id: groupId, name: 'Synthetic Group', teacherId }],
  students: [
    {
      id: studentId,
      firstName: 'Synthetic',
      lastName: 'Student',
      group: '',
      groupId,
      active: true,
      whatsapp: null,
      location: null,
      birthYear: null,
    },
  ],
  courses: [{ id: courseId, name: 'Synthetic Course', open: false }],
  enrollments: [
    {
      id: enrollmentId,
      studentId,
      courseId,
      teacherId,
      level: '4',
      active: true,
      handbookReceived: true,
      practical: 0,
      theory: null,
      notes: '',
    },
  ],
  events: [
    { id: id(7), kind: 'attendance', studentId, enrollmentId, date: '2026-01-01', status: 'late' },
    { id: id(8), kind: 'note', studentId, date: '2026-01-02', text: 'Synthetic', tags: ['import'] },
    {
      id: id(9),
      kind: 'memorization',
      teacherId,
      studentId,
      enrollmentId,
      memorizedOn: '2026-01-03',
      page: 604,
    },
  ],
}

test('seed validation rejects duplicates, dangling credit, and an empty roster', () => {
  expect(validateSeed(seed).events).toHaveLength(3)
  expect(() => validateSeed({ ...seed, students: [] })).toThrow()
  const [attendance, note, memorization] = seed.events
  expect(() =>
    validateSeed({ ...seed, events: [...seed.events, { ...attendance, id: id(10) }] }),
  ).toThrow('Duplicate')
  expect(() =>
    validateSeed({
      ...seed,
      events: [attendance, note, { ...memorization, enrollmentId: id(10) }],
    }),
  ).toThrow('references')
})

const testDatabase = process.env.TEST_WORKBOOK_SEED_DATABASE_URL
test.skipIf(!testDatabase)(
  'seed replay leaves later edits and the ledger sequence intact',
  async () => {
    const target = new URL(testDatabase ?? '')
    expect(target.hostname).toBe('127.0.0.1')
    expect(target.pathname).toBe('/ashbal_workbook_seed_check')
    const client = new Client({ connectionString: target.href })
    await client.connect()
    try {
      const plan = validateSeed(seed)
      const count = async (sql: string) =>
        (await client.query<{ count: number }>(sql)).rows[0].count
      await client.query(
        `INSERT INTO teachers(id, auth_user_id, name, access_mode)
       VALUES ($1, 'synthetic-seed-admin', 'Synthetic Admin', 'read_write')`,
        [staffId],
      )
      await client.query(
        `INSERT INTO app_accounts(auth_user_id, role, teacher_id)
       VALUES ('synthetic-seed-admin', 'administrator', $1)`,
        [staffId],
      )
      expect((await saveSeed(client, plan, 'dry-run')).inserted).toBeGreaterThan(0)
      expect(await count('SELECT count(*)::int AS count FROM students')).toBe(0)
      await saveSeed(client, plan, 'apply')
      expect(await count('SELECT count(*)::int AS count FROM events WHERE payload_packed')).toBe(1)
      expect(
        await count(
          `SELECT count(*)::int AS count FROM events WHERE payload->>'kind' = 'memorization' AND actor = 'Synthetic Teacher'`,
        ),
      ).toBe(1)

      await client.query('UPDATE groups SET teacher_id = $1 WHERE id = $2', [staffId, groupId])
      const eventSequence = 'SELECT last_value::int AS count FROM events_sequence_seq'
      const lastSequence = await count(eventSequence)
      expect(await saveSeed(client, plan, 'apply')).toEqual({ inserted: 0 })
      expect(await count(eventSequence)).toBe(lastSequence)
      expect(await count('SELECT count(*)::int AS count FROM groups')).toBe(1)
      const group = await client.query<{ teacher_id: string }>('SELECT teacher_id FROM groups')
      expect(group.rows[0].teacher_id).toBe(staffId)

      const incomplete = validateSeed({
        ...seed,
        students: [...seed.students, { ...seed.students[0], id: id(11) }],
      })
      await expect(saveSeed(client, incomplete, 'apply')).rejects.toThrow('Populated target')
      expect(await count('SELECT count(*)::int AS count FROM students')).toBe(1)

      await saveSeed(client, plan, 'reset-dev')
      expect(await count('SELECT count(*)::int AS count FROM events')).toBe(3)
      expect(await count('SELECT count(*)::int AS count FROM app_accounts')).toBe(1)
      const resetGroup = await client.query<{ teacher_id: string }>('SELECT teacher_id FROM groups')
      expect(resetGroup.rows[0].teacher_id).toBe(teacherId)
    } finally {
      await client.end()
    }
  },
)
