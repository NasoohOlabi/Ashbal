import type { Page } from '@playwright/test'
import { makeEvent, type Attendance } from '../shared/ledger'
import { mockSyntheticNotebook } from './syntheticNotebook'

export const missedDates = Array.from(
  { length: 6 },
  (_, index) => `2026-12-${String(7 + index).padStart(2, '0')}`,
)
export const sharedAbsenceNames = ['Layla', 'Omar', 'مريم']

export async function mockDashboardAbsences(page: Page) {
  const { students, enrollments, events, teacher } = await mockSyntheticNotebook(page, {
    role: 'teacher',
    names: ['Ahmad', ...sharedAbsenceNames, 'Bilal', 'Dana', 'Hala', 'Jana', 'Salma', 'Tariq'],
    sessionDate: '2026-12-06',
  })
  const addMark = (name: string, date: string, status: Attendance['status']) => {
    const index = students.findIndex((student) => student.name === name)
    events.push(
      makeEvent(teacher.name, {
        kind: 'attendance',
        studentId: students[index].studentId,
        enrollmentId: enrollments[index].id,
        date,
        status,
      }),
    )
  }
  for (const date of [...missedDates, '2026-12-13']) addMark('Ahmad', date, 'present')
  addMark('Omar', missedDates[0], 'absent')
  addMark('Bilal', missedDates[0], 'present')
  addMark('Dana', missedDates[0], 'excused')
  addMark('Hala', missedDates[1], 'present')
  addMark('Jana', missedDates[2], 'present')
  addMark('Salma', missedDates[3], 'present')
  addMark('Tariq', missedDates[4], 'present')
}
