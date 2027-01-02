import type { Page } from '@playwright/test'
import { makeEvent } from '../shared/ledger'
import {
  neonBatchSchema,
  neonSnapshotSchema,
  type NeonRosterStudent,
  type NeonSnapshot,
} from '../shared/neon'
import { attendanceToday } from '../src/queryState'
import { clickAccountAction } from './profileActions'
import { acceptSyntheticSync } from './syntheticSync'

const defaultUserId = '10000000-0000-4000-8000-000000000001'
export const courseId = '40000000-0000-4000-8000-000000000001'
const course = { id: courseId, name: 'Synthetic course', open: true }

export function createSyntheticNotebook({
  phone = null,
  names = ['أحمد', 'Omar'],
  role = 'administrator',
  includeGroupNames = true,
  courses = [course],
  seedDefaultCourse = true,
  studentDetails = [],
  userId = defaultUserId,
  sharedRoster,
  supportsPeers = false,
  sessionDate = attendanceToday(),
}: {
  phone?: string | null
  names?: string[]
  role?: 'administrator' | 'teacher'
  includeGroupNames?: boolean
  courses?: (typeof course & { pointsEnabled?: boolean; visibleToParents?: boolean })[]
  seedDefaultCourse?: boolean
  userId?: string
  supportsPeers?: boolean
  sessionDate?: string
  sharedRoster?: Pick<NeonSnapshot, 'students' | 'enrollments'>
  studentDetails?: Pick<
    NeonRosterStudent,
    'firstName' | 'lastName' | 'nameQualifier' | 'birthYear'
  >[]
} = {}) {
  const teacher = {
    id: userId,
    role,
    name: 'Synthetic User',
    canRead: true,
    canWrite: true,
    expiresAt: null,
  }
  const students =
    sharedRoster?.students ??
    names.map((name, index) => ({
      kind: 'student',
      studentId: crypto.randomUUID(),
      name,
      group: 'Retired roster value',
      groupName: '',
      active: true,
      whatsapp: index === 0 ? phone : null,
      ...studentDetails[index],
    }))
  const groupId = crypto.randomUUID()
  const enrollments =
    sharedRoster?.enrollments ??
    students.map((student, index) => ({
      id: crypto.randomUUID(),
      courseId,
      studentId: student.studentId,
      groupId: includeGroupNames && index < 2 ? groupId : null,
      groupName: includeGroupNames && index < 2 ? 'الحلقة الأولى' : null,
      level: 'Retired enrollment value',
      practical: null,
      theory: null,
    }))
  const snapshot = neonSnapshotSchema.parse({
    teacher,
    students,
    courses,
    enrollments,
    events: [
      makeEvent(teacher.name, {
        kind: 'attendance',
        studentId: students[0].studentId,
        enrollmentId: enrollments[0].id,
        date: sessionDate,
        status: 'present',
      }),
      makeEvent(teacher.name, {
        kind: 'note',
        studentId: students[0].studentId,
        date: sessionDate,
        tags: ['revision', 'follow-up'],
        text: 'Review the last two pages together next session.',
      }),
    ],
  })
  const now = new Date().toISOString()
  const session = {
    user: {
      id: userId,
      name: teacher.name,
      email: 'synthetic@example.test',
      emailVerified: true,
      createdAt: now,
      updatedAt: now,
    },
    session: {
      id: 'synthetic-session',
      userId,
      token: 'synthetic',
      expiresAt: new Date(Date.now() + 3600000).toISOString(),
      createdAt: now,
      updatedAt: now,
    },
  }
  return { snapshot, teacher, session, userId, role, supportsPeers, seedDefaultCourse }
}

export async function mockSyntheticNotebook(
  page: Page,
  options?: Parameters<typeof createSyntheticNotebook>[0],
) {
  const { snapshot, teacher, session, userId, role, supportsPeers, seedDefaultCourse } =
    createSyntheticNotebook(options)
  let signedIn = true
  if (seedDefaultCourse)
    await page.addInitScript(
      ({ key, value }) => {
        try {
          localStorage.setItem(key, value)
        } catch {
          // One test deliberately denies storage.
        }
      },
      { key: `halaqa-course:${userId}`, value: JSON.stringify(courseId) },
    )
  await page.route('**/api/**', (route) => {
    const url = new URL(route.request().url())
    switch (url.pathname) {
      case '/api/auth/get-session':
        return route.fulfill({ json: signedIn ? session : null })
      case '/api/auth/sign-out':
        signedIn = false
        return route.fulfill({ json: { success: true } })
      case '/api/messages/contact-admin/queue':
        return route.fulfill({ json: { reviews: [] } })
      case '/api/homework/notifications':
        return route.fulfill({ json: { rows: [], next: null, unread: 0, outstanding: 0 } })
      case '/api/device-accounts':
        return route.fulfill({ json: { accounts: [] } })
      case '/api/me':
        return route.fulfill({
          ...(supportsPeers ? { headers: { 'x-ashbal-peers': '1' } } : {}),
          json: { account: teacher },
        })
      case '/api/student-search':
        return route.fulfill({
          json: route.request().method() === 'GET' ? { hints: [] } : { accepted: true },
        })
      case '/api/roster-photos':
        if (!signedIn) return route.fulfill({ status: 401 })
        return route.fulfill({ json: url.searchParams.has('id') ? { image: null } : { ids: [] } })
      case '/api/groups':
        if (route.request().method() !== 'GET') return route.fallback()
        if (!signedIn) return route.fulfill({ status: 401 })
        return route.fulfill({ json: { courses: snapshot.courses, groups: [] } })
      case '/api/admin':
        return route.fulfill({ json: { accounts: [], teachers: [], students: [] } })
      case '/api/admin/student-flags':
        if (!signedIn) return route.fulfill({ status: 401 })
        if (role !== 'administrator') return route.fulfill({ status: 403 })
        return route.fulfill({ json: { flags: [] } })
      case '/api/dawn-attendance':
        return route.fulfill({ json: { attendance: [] } })
      case '/api/attendance/qr/sessions':
        if (route.request().method() !== 'GET') return route.fallback()
        return route.fulfill(
          role === 'administrator' ? { json: { stations: [] } } : { status: 403 },
        )
      case '/api/attendance/qr/competition':
        return route.fulfill({
          json: { today: attendanceToday(), yesterday: attendanceToday(), stations: [] },
        })
      case '/api/attendance/sync':
      case '/api/student/sync':
        return route.fulfill({
          json: acceptSyntheticSync(url.pathname, route.request().postDataJSON(), snapshot.events),
        })
      case '/api/events/correct':
      case '/api/events': {
        const { events, returnMinimal } = neonBatchSchema.parse(route.request().postDataJSON())
        snapshot.events.push(...events)
        return route.fulfill({
          json:
            url.pathname === '/api/events/correct'
              ? { workspaceSaved: true, saved: events.length }
              : returnMinimal
                ? { saved: events.length }
                : snapshot,
        })
      }
      case '/api/notebook':
        return route.fulfill({ json: snapshot })
      default:
        return route.fallback()
    }
  })
  return {
    students: snapshot.students,
    courses: snapshot.courses,
    enrollments: snapshot.enrollments,
    events: snapshot.events,
    teacher,
  }
}

export async function openNotebookHistory(page: Page, language: 'en' | 'ar' = 'en') {
  await clickAccountAction(page, language === 'en' ? 'Settings' : 'الإعدادات')
  await page
    .getByRole('link', {
      name: language === 'en' ? 'History & corrections' : 'السجل والتصحيحات',
      exact: true,
    })
    .click()
}
