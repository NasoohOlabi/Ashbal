import { expect, test } from 'vitest-runner'
import { createStudentSearch } from '../src/rankedStudentSearch'

const students = [
  { studentId: '4', name: 'Mira Hadat' },
  { studentId: '1', name: 'Mira Haddad' },
  { studentId: '2', name: 'Mira Hadad' },
  { studentId: '3', name: 'Mira Hadar' },
  { studentId: '5', name: 'Martin Lopez' },
]

const ids = (results: { studentId: string }[]) => results.map(({ studentId }) => studentId)

test('a learned preference promotes the fourth ambiguous match while keeping exact names first', () => {
  const search = createStudentSearch(students)
  const initial = search('mira')
  expect(initial).toHaveLength(4)
  const selected = initial[3]
  expect(selected).toBeDefined()
  const preference = (studentId: string) => (studentId === selected.studentId ? 0.25 : 0)
  const preferred = search(' MIRA ', { preference })
  expect(preferred[0]).toBe(selected)
  expect(preferred).toEqual(expect.arrayContaining(initial))
  expect(
    search(' Mira Hadad ', { preference: (studentId) => (studentId === '2' ? 0 : 1) })[0],
  ).toBe(students[2])
  expect(search('mira hadab')).toEqual(expect.arrayContaining(initial))
  expect(search('martn', { preference })).toEqual([students[4]])
  expect(search('zzzzz', { preference })).toEqual([])
  expect(search(' ', { preference })).toBe(students)
})

test('attendance orders close names but cannot move a fuzzy name ahead of a clear match', () => {
  const search = createStudentSearch(students)
  const rates = new Map([
    ['1', 0.2],
    ['2', 0.8],
    ['3', 1],
  ])
  const attendance = (studentId: string) => rates.get(studentId)
  expect(ids(search('mira hada', { attendance }))).toEqual(['3', '2', '4', '1'])
  expect(ids(search('mira hadd', { attendance }))[0]).toBe('1')
  expect(ids(search('mira hada', { attendance: () => Number.NaN }))).toEqual(
    ids(search('mira hada')),
  )
})

test('normalizes Arabic, matches short terms literally, and supports partial and reordered names', () => {
  const search = createStudentSearch([
    { studentId: 'arabic', name: 'سَلْمى إبراهيم' },
    { studentId: 'swap', name: 'John Smith' },
    { studentId: 'short', name: 'Omar Haddad' },
  ])
  expect(ids(search(' سَلْمى إبر '))).toEqual(['arabic'])
  expect(ids(search('ابرا سل'))).toEqual(['arabic'])
  expect(ids(search('سل'))).toEqual(['arabic'])
  expect(ids(search('سص'))).toEqual([])
  expect(ids(search('jhon'))).toEqual(['swap'])
  expect(ids(search('smi jo'))).toEqual(['swap'])
  expect(ids(search('OMR'))).toEqual(['short'])
  expect(ids(search('omar omar omar'))).toEqual([])
  expect(ids(search('+ - ()'))).toEqual([])
})

test('roster phone search includes every saved relationship without fuzzy matches', () => {
  const search = createStudentSearch(
    [
      {
        studentId: 'one',
        name: 'Student',
        whatsapp: '0911111111',
        fatherPhone: '٠٩٢٢ ٢٢٢ ٢٢٢',
        motherPhone: '0933333333',
        personalPhone: '0944444444',
        otherPhone: '0955555555',
        unspecifiedPhone: '0966666666',
      },
    ],
    { roster: true },
  )
  for (const number of ['091111', '092222', '093333', '094444', '095555', '096666']) {
    expect(ids(search(number))).toEqual(['one'])
  }
  expect(ids(search('092223'))).toEqual([])
})

test('name qualifiers distinguish duplicate names and keep structured numbers literal', () => {
  const search = createStudentSearch([
    { studentId: 'older', name: 'Salma Ibrahim', nameQualifier: 'Leila, 2005' },
    { studentId: 'younger', name: 'Salma Ibrahim', nameQualifier: 'Nour, 2006' },
  ])
  expect(ids(search('Salma Ibrahim'))).toEqual(['older', 'younger'])
  expect(ids(search('salma leila'))).toEqual(['older'])
  expect(ids(search('salma 2006'))).toEqual(['younger'])
  expect(ids(search('salma 2007'))).toEqual([])
})

test('student search falls back to Arabic letters at the typed keyboard positions', () => {
  const arabicStudents = [
    { studentId: 'arabic', name: 'جمعة' },
    { studentId: 'lam-alef', name: 'بلال' },
  ]
  const search = createStudentSearch(arabicStudents)
  expect(ids(search('[lum'))).toEqual(['arabic'])
  expect(ids(search('[lim'))).toEqual(['arabic'])
  expect(ids(search(' [LU '))).toEqual(['arabic'])
  expect(ids(search('جمعة'))).toEqual(['arabic'])
  expect(ids(search('fbg'))).toEqual(['lam-alef'])
  expect(ids(search('...'))).toEqual([])

  const mixedSearch = createStudentSearch([...arabicStudents, { studentId: 'latin', name: 'Slim' }])
  expect(ids(mixedSearch('[lim'))).toEqual(['latin'])
})

test('roster group fallback follows matching names and phone lookup stays literal', () => {
  const roster = [
    { studentId: 'group', name: 'Omar', groupName: 'Blue circle', whatsapp: '+963 (944) 123-456' },
    { studentId: 'name', name: 'Blue Circle', groupName: 'Blue circle' },
    { studentId: 'more', name: 'Martin', groupName: 'Blue circle', whatsapp: '۰۹۳۳ ۷۶۵ ۴۳۲' },
    { studentId: 'other', name: 'Omar Santos', groupName: 'Green circle' },
    { studentId: 'arabic-group', name: 'Yara', groupName: 'مجموعة جمعة' },
  ]
  const search = createStudentSearch(roster, { roster: true })
  expect(ids(search('Blue circl', { preference: () => 1 }))).toEqual(['name', 'group', 'more'])
  expect(
    ids(search('Blue circl', { preference: (studentId) => (studentId === 'more' ? 0.25 : 0) })),
  ).toEqual(['name', 'more', 'group'])
  expect(ids(search('bl'))).toEqual(['name', 'group', 'more'])
  expect(ids(search('+٩٦٣ ٩٤٤-١٢٣'))).toEqual(['group'])
  expect(ids(search('0933 765'))).toEqual(['more'])
  expect(ids(search('[lum'))).toEqual(['arabic-group'])
  expect(ids(search('944124'))).toEqual([])
  expect(ids(search('Omar 944'))).toEqual([])
  expect(ids(search('+ - ()'))).toEqual([])
})
