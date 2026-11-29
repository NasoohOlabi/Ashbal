import { expect, test } from 'vitest-runner'
import { matchesText, rankRosterStudents, rankStudents } from '../src/studentSearch'
import type { Student } from '../shared/ledger'

const students: Student[] = [
  { kind: 'student', studentId: '1', name: 'Omar', group: '', active: true },
  { kind: 'student', studentId: '2', name: 'سَلْمى إبراهيم', group: '', active: true },
  { kind: 'student', studentId: '3', name: 'Martin', group: '', active: true },
]
test('search normalizes and ranks fuzzy names', () => {
  expect(rankStudents(students, 'OMR').map((student) => student.name)).toEqual(['Omar'])
  expect(rankStudents(students, 'سلمى').map((student) => student.name)).toEqual(['سَلْمى إبراهيم'])
  expect(rankStudents(students, ' ابرا ').map((student) => student.name)).toEqual(['سَلْمى إبراهيم'])
  expect(rankStudents(students, '')).toEqual(students)
  expect(rankStudents(students, 'not found')).toEqual([])
  expect(matchesText('سَلْمى إبراهيم', 'ابرا')).toBe(true)
  expect(matchesText('Martin', 'xz')).toBe(false)
})

test('roster search matches assigned groups and literal normalized phone digits', () => {
  const roster = [
    { name: 'Omar', groupName: 'Blue circle', whatsapp: '+963 (944) 123-456' },
    {
      name: 'Martin',
      groupName: 'Green circle',
      whatsapp: '\u06f0\u06f9\u06f3\u06f3 \u06f7\u06f6\u06f5 \u06f4\u06f3\u06f2',
    },
  ]
  expect(rankRosterStudents(roster, 'OMR')).toEqual([roster[0]])
  expect(rankRosterStudents(roster, 'Blue circl')).toEqual([roster[0]])
  expect(
    rankRosterStudents(roster, '+\u0669\u0666\u0663 \u0669\u0664\u0664-\u0661\u0662\u0663'),
  ).toEqual([roster[0]])
  expect(rankRosterStudents(roster, '0933 765')).toEqual([roster[1]])
  expect(rankRosterStudents(roster, '944124')).toEqual([])
  expect(rankRosterStudents(roster, 'Omar 944')).toEqual([])
  expect(rankRosterStudents(roster, '+ - ()')).toEqual([])
})
