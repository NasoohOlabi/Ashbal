import { readFile } from 'node:fs/promises'
import { expect, test } from 'vitest-runner'
import { Pool } from 'pg'
import { studentNameSql } from '../scripts/student-name-sql'
import { fatherNamesCompatible, normalizeNameKey, studentNameKeys } from '../shared/studentNameKey'
import { rankStudents } from '../shared/studentSearch'
import { createStudentSearch } from '../src/rankedStudentSearch'

const equivalents = [
  ['عبدالله الخيالي', 'عبد الله الخيالي'],
  ['عبدالرحمن التجريبي', 'عبد الرحمن التجريبي'],
  ['احمد النموذجي', 'أحمد النموذجي'],
  ['ابراهيم', 'إبراهيم'],
  ['آدم', 'ادم'],
  ['ٱمنة', 'امنه'],
  ['سلمى', 'سلمي'],
  ['مُحَــمَّد', 'محمد'],
  ['رَحْمَٰن', 'رحمن'],
  ['رؤى', 'روي'],
  ['وائل', 'وايل'],
  ['براء', 'برا'],
  ['ا\u0654حمد', 'أحمد'],
  ['ﻋﺒﺪ ﷲ', 'عبدالله'],
  ['عبد\t\u00a0\u0085\u2009\ufeffالله', 'عبدالله'],
  ['ÉMILIE', 'E\u0301milie'],
  ['JOHN Smith', 'johnsmith'],
]

test.each(equivalents)('folds %s and %s to the same student key', (one, other) => {
  expect(normalizeNameKey(one)).not.toBe('')
  expect(normalizeNameKey(one)).toBe(normalizeNameKey(other))
})

test('preserves distinct names and numbered suffixes, and ignores empty keys', () => {
  for (const [one, other] of [
    ['محمد', 'أحمد'],
    ['عمار حجازي', 'عمر حجازي'],
    ['براء الخيالي 2 أسامة', 'براء الخيالي 3 علي'],
    ['براء الخيالي 2 أسامة', 'براء الخيالي 3 أسامة'],
  ]) {
    expect(normalizeNameKey(one)).not.toBe(normalizeNameKey(other))
  }
  for (const empty of ['', ' \t\u2009\u0085\n', 'ـْء']) expect(normalizeNameKey(empty)).toBe('')
  expect(studentNameKeys(' \u00a0', null, null)).toEqual([])
})

test('compares both the display name and combined parts without depending on where the name is split', () => {
  expect(studentNameKeys('براء تلو اختباري', 'براء تلو', 'اختباري')).toEqual(
    studentNameKeys('براء تلو اختباري', 'براء', 'تلو اختباري'),
  )
  expect(studentNameKeys('سجل تجريبي', 'عبد الله', 'الخيالي')).toEqual(
    ['سجل تجريبي', 'عبدالله الخيالي'].map(normalizeNameKey).sort(),
  )
})

test('only different known father names distinguish an exact namesake', () => {
  const compatible = (left: string, right: string) =>
    fatherNamesCompatible(normalizeNameKey(left), normalizeNameKey(right))
  expect(compatible('أكرم', 'اكرم')).toBe(true)
  expect(compatible('أكرم', 'ناصر')).toBe(false)
  expect(compatible('أكرم', '')).toBe(true)
  expect(compatible(' ', 'ناصر')).toBe(true)
  expect(compatible('', '')).toBe(true)
})

test('finds spelling variants in both roster and attendance search', () => {
  const students = [
    { studentId: 'one', name: 'إبراهيم الاختباري' },
    { studentId: 'two', name: 'عبد الله الخيالي' },
  ]
  for (const rank of [
    (query: string) => rankStudents(students, query),
    createStudentSearch(students, { roster: true }),
    createStudentSearch(students),
  ]) {
    expect(rank('ابراهيم')).toEqual([students[0]])
    expect(rank('عبدالله')).toEqual([students[1]])
  }
})

test('keeps the Postgres migration generated from the shared rules', async () => {
  expect(await readFile('neon/069-normalized-student-names.sql', 'utf8')).toContain(
    studentNameSql(),
  )
})

const databaseUrl = process.env.TEST_RAILWAY_DATABASE_URL
test.skipIf(!databaseUrl)(
  'Postgres computes the same keys and updates them with name changes',
  async () => {
    const pool = new Pool({ connectionString: databaseUrl })
    const client = await pool.connect()
    try {
      await client.query('BEGIN')
      const values = equivalents.flat()
      const normalized = await client.query<{ key: string }>(
        'SELECT public.ashbal_normalize_name_key(name) AS key FROM unnest($1::text[]) name',
        [values],
      )
      expect(normalized.rows.map(({ key }) => key)).toEqual(values.map(normalizeNameKey))
      const id = crypto.randomUUID()
      await client.query(
        'INSERT INTO students (id, name, first_name, last_name) VALUES ($1, $2, $3, $4)',
        [id, 'اسم اختباري', 'عبد الله', 'الخيالي'],
      )
      const row = () =>
        client.query('SELECT name, name_key, split_name_key FROM students WHERE id = $1', [id])
      expect((await row()).rows).toEqual([
        { name: 'اسم اختباري', name_key: 'اسماختباري', split_name_key: 'عبداللهالخيالي' },
      ])
      const version = () => client.query('SELECT edit_id FROM students WHERE id = $1', [id])
      const originalVersion = (await version()).rows
      await client.query('UPDATE students SET qr_revision = qr_revision + 1 WHERE id = $1', [id])
      expect((await version()).rows).toEqual(originalVersion)
      await client.query("UPDATE students SET roster_photo = 'synthetic' WHERE id = $1", [id])
      expect((await version()).rows).toEqual(originalVersion)
      await client.query(
        'UPDATE students SET name = $2, first_name = NULL, last_name = NULL WHERE id = $1',
        [id, 'إبراهيم الاختباري'],
      )
      expect((await row()).rows).toEqual([
        { name: 'إبراهيم الاختباري', name_key: 'ابراهيمالاختباري', split_name_key: null },
      ])
      expect((await version()).rows).not.toEqual(originalVersion)
      const matches = () =>
        client.query(
          'SELECT student_id FROM ashbal_matching_student_names($1, NULL, NULL) WHERE student_id = $2',
          ['ابراهيم الاختباري', id],
        )
      await client.query('UPDATE students SET active = false WHERE id = $1', [id])
      expect((await matches()).rowCount).toBe(1)
      await client.query('UPDATE students SET deleted_at = now() WHERE id = $1', [id])
      expect((await matches()).rowCount).toBe(0)
    } finally {
      await client.query('ROLLBACK')
      client.release()
      await pool.end()
    }
  },
)
