import { it, expect } from 'vitest-runner'
import { audience, findPeople, taskList, type Person, type Action } from '../src/messaging/outreach'
import { sanitizedSearch } from '../src/queryState'
const student: Person = {
  studentId: 'a',
  name: 'Sample',
  roster: 'North',
  groupId: 'one',
  groupName: 'Morning',
  contacts: [
    {
      field: 'mother',
      phone: '+963999123456',
      blocked: false,
      shared: true,
      revision: 'a',
      purposes: ['announcement'],
      language: 'ar',
    },
  ],
}
it('deduplicates verified family announcements and excludes unresolved destinations', () => {
  const second = { ...student, studentId: 'b' }
  const noPhone = { ...student, studentId: 'c', contacts: [] }
  const stopped = {
    ...student,
    studentId: 'd',
    contacts: student.contacts.map((c) => ({ ...c, blocked: true })),
  }
  const group = [student, second, noPhone, stopped]
  expect(audience(group, 'one')).toEqual({
    ready: [student],
    duplicates: [second],
    review: [noPhone, stopped],
  })
  expect(audience(group, '').ready).toEqual([])
  expect(findPeople(group, '٠٩٩٩١٢٣٤٥٦')).toEqual([student, second, stopped])
})
it('keeps task state separate by source date and ignores verification events', () => {
  const a: Action = {
    id: 'a',
    action: 'later',
    student: 's',
    topic: '2026-10-15',
    owner: 'T',
    field: 'mother',
    mine: true,
    due: '2026-10-18',
    at: '2026-10-16',
  }
  const later = { ...a, topic: '2026-10-16' }
  const done: Action = { ...a, action: 'close', due: null }
  expect(taskList([done, later, a, { ...a, topic: 'permission' }])).toEqual([done, later])
})
it('never carries contact text, drafts or phone numbers in message navigation', () => {
  const q = sanitizedSearch(
    '?page=app&view=messages&messageView=whatsapp&waPage=new&q=private&waStudent=invalid&waTask=invalid&phone=555&text=test',
  )
  expect(q.toString()).toBe('page=app&view=messages&messageView=whatsapp&waPage=new')
})
