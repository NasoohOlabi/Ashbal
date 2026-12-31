import { openCourseSettings } from './courseSettings'
import { expandMembership, verifyCourseGroups } from './courseGroupJourney'
import { clickRecordAction, recordActions } from './recordActions'
import { clickAccountAction } from './profileActions'
import { expectMobileBack } from './headerLayout'
import { expect, test, type Locator, type Page } from '@playwright/test'
import { mkdir } from 'node:fs/promises'
import { z, type input } from 'zod'
import {
  applyGradeChanges,
  gradeChangesConflict,
  gradeOperationSchema,
  gradeRecoverySchema,
} from '../shared/gradeSync'
import type { LedgerEvent } from '../shared/ledger'
import { offlineAttendanceSyncSchema } from '../shared/offlineAttendance'
import { courseId, mockSyntheticNotebook } from './syntheticNotebook'
import { acceptSyntheticSync } from './syntheticSync'
import {
  enrollmentSchema,
  enrollmentAssignmentSchema,
  courseSchema,
  type Enrollment,
  type EnrollmentAssignment,
} from '../shared/neon'

test.use({ trace: 'off' })
for (const language of ['en', 'ar'] as const)
  test(
    `course groups on student pages in ${language}`,
    { tag: '@offline' },
    async ({ page }, info) => verifyCourseGroups(page, info, language),
  )
const teacherId = '10000000-0000-4000-8000-000000000001'
const otherAdminId = '10000000-0000-4000-8000-000000000003'
const studentId = '20000000-0000-4000-8000-000000000001'
const secondStudentId = '20000000-0000-4000-8000-000000000002'
const courseA = '30000000-0000-4000-8000-000000000001'
const courseB = '30000000-0000-4000-8000-000000000002'
const enrollA = '40000000-0000-4000-8000-000000000001'
const enrollB = '40000000-0000-4000-8000-000000000002'
const groupA = '50000000-0000-4000-8000-000000000001'
const groupB = '50000000-0000-4000-8000-000000000002'
const groupChange = z.strictObject({
  courseId: z.uuid(),
  studentIds: z.array(z.uuid()).min(1),
  groupId: z.uuid().nullable(),
})

async function selectCourse(page: Page, name: string) {
  await page.locator('.workspace-course-switcher summary').click()
  await page.locator('.workspace-course-menu').getByRole('button', { name, exact: true }).click()
}

async function expectCompactGroup(list: Locator) {
  if (((await list.page().viewportSize())?.width ?? 0) <= 1024) {
    await expect(list.locator('td[data-label]').first()).toBeVisible()
    return
  }
  const geometry = await list.locator('table').evaluate((table) => {
    const headers = [...table.querySelectorAll('thead th')]
    const levelIndex = table.classList.contains('roster-students-table') ? 4 : 1
    const level = table.querySelector(`tbody tr td:nth-child(${levelIndex + 1})`)
    if (!headers[levelIndex] || !level) throw new Error('Student and level columns must be present')
    const textCenter = (element: Element) => {
      const range = document.createRange()
      range.selectNodeContents(element.querySelector('.table-sort-label') ?? element)
      const bounds = range.getBoundingClientRect()
      return (bounds.left + bounds.right) / 2
    }
    return {
      widths: headers.map((header) => header.getBoundingClientRect().width),
      levelIndex,
      levelAlignment: Math.abs(textCenter(headers[levelIndex]) - textCenter(level)),
    }
  })
  expect(geometry.widths[geometry.levelIndex]).toBeLessThanOrEqual(120)
  if (geometry.levelIndex === 1)
    expect(geometry.widths[0]).toBeGreaterThan(geometry.widths[geometry.levelIndex] * 1.5)
  expect(geometry.levelAlignment).toBeLessThanOrEqual(2)
}

async function expectCourseBadgeLayout(row: Locator) {
  await row.page().setViewportSize({ width: 1440, height: 840 })
  const badges = row.locator('.roster-courses-desktop .roster-course-badge')
  await expect(badges).toHaveCount(4)
  const geometry = await badges.evaluateAll((elements) =>
    elements.map((badge) => {
      const text = document.createRange()
      text.selectNodeContents(badge)
      return { top: badge.getBoundingClientRect().top, lines: text.getClientRects().length }
    }),
  )
  expect(geometry.map(({ lines }) => lines)).toEqual([1, 1, 1, 1])
  expect(new Set(geometry.map(({ top }) => top)).size).toBeLessThanOrEqual(2)
  expect(await row.page().evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
    true,
  )
}

async function makeCurrent(page: Page, name: string) {
  await page.getByLabel('Change course').click()
  await page.locator('.workspace-course-menu').getByRole('button', { name, exact: true }).click()
  await page.getByLabel('Change course').click()
  const makeDefault = page.getByRole('button', { name: `Make default: ${name}`, exact: true })
  if (await makeDefault.isVisible()) await makeDefault.click()
  else await page.getByLabel('Change course').click()
}

async function setupCourses(page: Page, initialRevision?: string) {
  const teacher = {
    role: 'administrator',
    id: teacherId,
    name: 'Admin',
    canRead: true,
    canWrite: true,
    expiresAt: null,
  }
  const students = [
    {
      kind: 'student',
      studentId,
      name: 'Synthetic Student',
      firstName: 'Synthetic',
      lastName: 'Student',
      whatsapp: '012 345',
      group: 'Roster level',
      groupName: 'Assigned group',
      active: true,
    },
    {
      kind: 'student',
      studentId: secondStudentId,
      name: 'New Student',
      group: 'A',
      groupName: 'Second group',
      active: true,
    },
  ]
  const courses = [
    { id: courseA, name: 'Course A', open: true },
    { id: courseB, name: 'Course B', open: true },
  ]
  const enrollments: Enrollment[] = [
    {
      id: enrollA,
      revision: initialRevision,
      teacherId: null as string | null,
      teacherName: null as string | null,
      courseId: courseA,
      studentId,
      level: '',
      practical: null,
      theory: null,
      active: true,
      handbookReceived: false,
      folderReceivedOn: null,
      quranJuzReceivedOn: null,
      notes: '',
      gradeDecisions: [],
    },
    {
      id: enrollB,
      teacherId: null as string | null,
      teacherName: null as string | null,
      courseId: courseB,
      studentId,
      level: 'Advanced',
      practical: null,
      theory: null,
      active: true,
      handbookReceived: false,
      folderReceivedOn: null,
      quranJuzReceivedOn: null,
      notes: '',
      gradeDecisions: [],
    },
  ]
  const board = {
    accounts: [
      {
        authUserId: otherAdminId,
        verifiedPhone: '+12025550173',
        name: 'Other Admin',
        profileName: 'Other Admin',
        role: 'administrator',
        active: true,
        expiresAt: null,
        teacherId: otherAdminId,
        studentId: null,
      },
      {
        authUserId: teacherId,
        verifiedPhone: '+12025550174',
        name: 'Administrator',
        profileName: 'Updated Admin',
        role: 'administrator',
        active: true,
        expiresAt: null,
        teacherId: '10000000-0000-4000-8000-000000000006',
        studentId: null,
      },
      {
        authUserId: '10000000-0000-4000-8000-000000000005',
        verifiedPhone: '+12025550175',
        name: 'Admin',
        profileName: 'Admin',
        role: 'teacher',
        active: true,
        expiresAt: null,
        teacherId,
        studentId: null,
      },
    ],
    teachers: [{ teacherId, name: 'Admin', active: true }],
    students: students.map((student) => ({
      ...student,
      firstName: student.name.split(' ')[0],
      lastName: student.name.split(' ')[1],
      teacherId,
    })),
  }
  const events: LedgerEvent[] = []
  const attemptedCourseIds: string[] = []
  const assignments: EnrollmentAssignment[] = []
  const groupChanges: z.infer<typeof groupChange>[] = []
  let assignmentGate: Promise<void> | undefined
  let holdNotebook: (() => Promise<void>) | undefined
  let failAssignment: Promise<void> | undefined
  let dropCourseResponse = true
  let identity: string | null = teacherId
  let administratorId = teacherId
  await page.route('**/api/auth/**', async (route) => {
    if (new URL(route.request().url()).pathname.endsWith('/sign-out')) {
      identity = null
      return route.fulfill({ json: { success: true } })
    }
    if (!identity) return route.fulfill({ json: null })
    const now = new Date().toISOString()
    await route.fulfill({
      json: {
        user: {
          id: identity,
          name: 'Updated Admin',
          email: 'admin@example.test',
          emailVerified: true,
          createdAt: now,
          updatedAt: now,
        },
        session: {
          id: 'session',
          userId: identity,
          token: 'synthetic',
          expiresAt: new Date(Date.now() + 3600000).toISOString(),
          createdAt: now,
          updatedAt: now,
        },
      },
    })
  })
  await page.route('**/api/**', async (route) => {
    const path = new URL(route.request().url()).pathname
    if (path.startsWith('/api/auth/')) return route.fallback()
    if (path === '/api/me')
      return route.fulfill({ json: { account: { ...teacher, id: administratorId } } })
    if (path === '/api/attendance/qr/sessions' && route.request().method() === 'GET')
      return route.fulfill({ json: { stations: [] } })
    if (path === '/api/attendance/qr/competition')
      return route.fulfill({ json: { today: '2026-12-01', yesterday: '2026-11-30', stations: [] } })
    if (path === '/api/admin/courses/settings') {
      const body = route.request().postDataJSON()
      const index = courses.findIndex((item) => item.id === body.id)
      if (index >= 0) courses[index] = { ...courses[index], ...body }
      return route.fulfill({ json: { saved: true } })
    }
    if (path === '/api/admin/courses/status') {
      const body = route.request().postDataJSON()
      const course = courses.find((item) => item.id === body.id)
      if (course) course.open = body.open
      return route.fulfill({ json: { saved: true } })
    }
    if (path === '/api/admin/courses') {
      const course = courseSchema.parse(route.request().postDataJSON())
      attemptedCourseIds.push(course.id)
      const index = courses.findIndex((entry) => entry.id === course.id)
      if (index >= 0) courses[index] = { ...course, open: courses[index].open }
      else courses.push(course)
      if (dropCourseResponse) {
        dropCourseResponse = false
        return route.abort('failed')
      }
      return route.fulfill({ json: { saved: true } })
    }
    if (path === '/api/admin') return route.fulfill({ json: board })
    if (path === '/api/groups') {
      const scope = new URL(route.request().url()).searchParams.get('courseId')
      const groups = [groupA, groupB].map((id, index) => ({
        id,
        name: index ? 'Orchard' : 'Meadow',
        courseId: index ? courseB : courseA,
        courseName: index ? 'Course B' : 'Course A',
        teacherId: null,
        teacherName: null,
        studentIds: enrollments.filter((e) => e.active && e.groupId === id).map((e) => e.studentId),
      }))
      return route.fulfill({
        json: { groups: groups.filter((g) => !scope || g.courseId === scope) },
      })
    }
    if (path === '/api/groups/enrollments') {
      const body = groupChange.parse(route.request().postDataJSON())
      groupChanges.push(body)
      const gate = assignmentGate
      assignmentGate = undefined
      if (gate) await gate
      if (failAssignment) {
        assignmentGate = failAssignment
        failAssignment = undefined
        return route.fulfill({ status: 503, json: { error: 'Unavailable' } })
      }
      const members = enrollments.filter(
        (e) => e.active && e.courseId === body.courseId && body.studentIds.includes(e.studentId),
      )
      expect(members).toHaveLength(body.studentIds.length)
      if (body.groupId) expect(body.groupId).toBe(body.courseId === courseA ? groupA : groupB)
      for (const member of members) member.groupId = body.groupId
      return route.fulfill({ json: { ok: true } })
    }
    if (path === '/api/admin/enrollments/assignment') {
      const body = enrollmentAssignmentSchema.parse(route.request().postDataJSON())
      expect(body).not.toHaveProperty('level')
      assignments.push(body)
      const gate = assignmentGate
      assignmentGate = undefined
      if (gate) await gate
      if (failAssignment) {
        assignmentGate = failAssignment
        failAssignment = undefined
        return route.fulfill({ status: 503, json: { error: 'Unavailable' } })
      }
      const ids = body.kind === 'group' ? body.ids : [body.id]
      const entries = enrollments.filter(
        (entry) =>
          entry.courseId === body.courseId &&
          ids.includes(entry.id) &&
          (body.kind === 'edit' || entry.active),
      )
      if (entries.length !== ids.length)
        return route.fulfill({ status: 409, json: { error: 'Conflict' } })
      for (const entry of entries) {
        if (body.teacherId !== undefined) {
          entry.teacherId = body.teacherId
          entry.teacherName =
            board.teachers.find((teacher) => teacher.teacherId === body.teacherId)?.name ?? null
        }
        if (body.kind === 'edit' && body.active !== undefined) entry.active = body.active
        if (entry.revision) {
          expect(route.request().headers()['x-edit-base']).toBe(entry.revision)
          entry.revision = String(Number(entry.revision) + 1)
        }
      }
      return route.fulfill({ json: { saved: true, revision: entries[0].revision } })
    }
    if (path === '/api/admin/enrollments/membership') {
      const body = route.request().postDataJSON()
      expect(body).not.toHaveProperty('level')
      if (
        enrollments.some(
          (entry) =>
            entry.courseId === body.courseId &&
            entry.studentId === body.studentId &&
            entry.id !== body.id,
        )
      )
        return route.fulfill({ status: 409, json: { error: 'Conflict' } })
      const index = enrollments.findIndex((entry) => entry.id === body.id)
      if (index >= 0)
        enrollments[index] = {
          ...enrollments[index],
          ...body,
          teacherName: body.teacherId ? 'Admin' : null,
        }
      else
        enrollments.push({
          ...body,
          level: '',
          practical: null,
          theory: null,
          handbookReceived: false,
        })
      return route.fulfill({ json: { saved: true } })
    }
    if (path === '/api/admin/enrollments/materials') {
      const body = route.request().postDataJSON()
      const entry = enrollments.find((item) => item.id === body.id)
      if (entry && body.item === 'folder')
        entry.folderReceivedOn = body.received ? '2026-11-28' : null
      if (entry && body.item === 'quranJuz')
        entry.quranJuzReceivedOn = body.received ? '2026-11-28' : null
      return route.fulfill({ json: { saved: true } })
    }
    if (path === '/api/admin/courses/points') return route.fulfill({ json: { students: [] } })
    if (path === '/api/admin/enrollments/decision') {
      const body = route.request().postDataJSON()
      const entry = enrollments.find((item) => item.id === body.id)
      if (entry) {
        const parsed = enrollmentSchema.parse(entry)
        Object.assign(entry, {
          gradeDecisions: [
            ...parsed.gradeDecisions,
            {
              requestId: body.requestId,
              result: body.result,
              note: body.note.trim(),
              actor:
                parsed.gradeDecisions.length === 0
                  ? 'deleted-actor'
                  : parsed.gradeDecisions.length === 1
                    ? otherAdminId
                    : teacherId,
              at: new Date().toISOString(),
            },
          ],
        })
      }
      return route.fulfill({ json: { saved: true } })
    }
    if (path === '/api/admin/enrollments/grades') {
      const input: unknown = route.request().postDataJSON()
      const recovered = gradeRecoverySchema.safeParse(input)
      const body = recovered.success ? recovered.data.operation : gradeOperationSchema.parse(input)
      const index = enrollments.findIndex((entry) => entry.id === body.id)
      if (index < 0) return route.fulfill({ json: { status: 'blocked' } })
      const entry = enrollmentSchema.parse(enrollments[index])
      if (gradeChangesConflict(entry, body.fields))
        return route.fulfill({
          json: {
            status: 'conflict',
            current: { practical: entry.practical, theory: entry.theory, notes: entry.notes },
          },
        })
      enrollments[index] = { ...entry, ...applyGradeChanges(entry, body.fields) }
      return route.fulfill({ json: { status: 'accepted' } })
    }
    if (path === '/api/admin/students/enroll') {
      const body = route.request().postDataJSON()
      expect(body.enrollment).not.toHaveProperty('level')
      const student = {
        ...body.student,
        name: `${body.student.firstName} ${body.student.lastName}`,
        kind: 'student',
      }
      students.push(student)
      board.students.push(student)
      enrollments.push({
        ...body.enrollment,
        level: '',
        studentId: student.studentId,
        active: true,
        practical: null,
        theory: null,
        handbookReceived: false,
      })
      return route.fulfill({ json: { workspaceSaved: true, studentId: student.studentId } })
    }
    if (path === '/api/events/correct') {
      const changes = route.request().postDataJSON().events as LedgerEvent[]
      expect(changes.every((event) => event.payload.kind === 'reversal')).toBe(true)
      events.push(...changes)
      return route.fulfill({ json: { workspaceSaved: true, saved: changes.length } })
    }
    if (path === '/api/events') events.push(...route.request().postDataJSON().events)
    if (path === '/api/attendance/sync' || path === '/api/student/sync')
      return route.fulfill({
        json: acceptSyntheticSync(path, route.request().postDataJSON(), events),
      })
    const snapshot = {
      teacher: { ...teacher, id: administratorId },
      students,
      courses,
      enrollments,
      events,
    }
    if (path === '/api/notebook' && holdNotebook) {
      const captured = structuredClone(snapshot)
      const wait = holdNotebook
      holdNotebook = undefined
      await wait()
      return route.fulfill({ json: captured })
    }
    return route.fulfill({ json: snapshot })
  })
  const savedToast = page.getByRole('status').filter({ hasText: /^(Saved|تم الحفظ)$/ })
  return {
    board,
    addTeacher: (teacher: (typeof board.teachers)[number]) => {
      board.teachers.push(teacher)
      board.accounts.push({
        ...board.accounts[2],
        authUserId: teacher.teacherId,
        name: teacher.name,
        profileName: teacher.name,
        teacherId: teacher.teacherId,
        active: teacher.active,
      })
    },
    students,
    courses,
    enrollments,
    events,
    attemptedCourseIds,
    savedToast,
    assignments,
    groupChanges,
    failNextAssignment: () => {
      const retry = Promise.withResolvers<void>()
      failAssignment = retry.promise
      return retry.resolve
    },
    signInAs: (userId: string, adminId: string) => {
      identity = userId
      administratorId = adminId
    },
    holdNextNotebook: () => {
      const captured = Promise.withResolvers<void>()
      const release = Promise.withResolvers<void>()
      holdNotebook = () => {
        captured.resolve()
        return release.promise
      }
      return { captured: captured.promise, release: release.resolve }
    },
    holdNextAssignment: () => {
      let release = () => {}
      assignmentGate = new Promise((resolve) => {
        release = resolve
      })
      return release
    },
  }
}

for (const language of ['en', 'ar']) {
  test(`Dawn course artwork keeps course controls usable in ${language}`, async ({
    page,
  }, info) => {
    const ar = language === 'ar'
    const courseName = 'رجال الفجر'
    const { courses } = await setupCourses(page)
    courses[0].name = courseName
    await page.addInitScript((value) => {
      localStorage.setItem('halaqa-language-preference', value)
      localStorage.setItem('halaqa-theme', value === 'ar' ? 'dark' : 'light')
    }, language)
    await page.emulateMedia({ reducedMotion: 'no-preference' })
    if (info.project.name === 'mobile') await page.setViewportSize({ width: 320, height: 844 })

    await page.goto('/?page=app&view=courses&tab=roster')
    const lantern = page.locator('.course-dawn-lantern')
    const dawnCourse = page.getByRole('link', { name: courseName, exact: true })
    await expect(dawnCourse).toBeVisible()
    await expect(lantern).toHaveCount(0)
    await dawnCourse.click()
    await expect(lantern).toBeVisible()
    await expect(lantern).toHaveAttribute('aria-hidden', 'true')
    await expect(lantern).toHaveAttribute('alt', '')
    await expect(lantern).toHaveJSProperty('naturalWidth', 140)
    await expect(lantern).toHaveCSS('pointer-events', 'none')
    await expect(lantern).toHaveCSS('animation-duration', '4s')
    await expect(lantern).toHaveCSS('animation-iteration-count', '1')
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await expect(lantern).toHaveCSS('animation-name', 'none')
    const main = page.getByRole('main')
    await expect(main).toHaveCSS('background-image', /linear-gradient/)
    const dawnSky = await main.evaluate((element) => getComputedStyle(element).backgroundImage)
    const header = main.locator(':scope > .course-dawn-header')
    const heading = header.getByRole('heading', { name: new RegExp(courseName) })
    const exportLabel = ar ? 'تصدير Excel' : 'Export Excel'
    const exportButton = header.getByRole('button', { name: exportLabel })
    if (info.project.name === 'mobile') {
      const titleBox = await heading.boundingBox()
      const exportBox = await exportButton.boundingBox()
      if (!titleBox || !exportBox) throw new Error('Course title and export button must be visible')
      expect(titleBox.y + titleBox.height).toBeLessThanOrEqual(exportBox.y)
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      (await page.viewportSize())?.width ?? 0,
    )
    await page.screenshot({
      path: `.artifacts/verification/course-dawn-${info.project.name}-${language}.png`,
    })

    for (const name of ar
      ? ['خيارات الفرز', 'خيارات التصفية']
      : ['Sort options', 'Filter options']) {
      await header.getByRole('button', { name }).click()
      const popup = page.getByRole('dialog', { name })
      await expect(popup).toBeVisible()
      await page.keyboard.press('Escape')
      await expect(popup).toBeHidden()
    }
    await exportButton.click()
    const dialog = page.getByRole('dialog', { name: exportLabel })
    await expect(dialog).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(dialog).toBeHidden()

    for (const name of ar
      ? ['إدارة المجموعات', 'نقاط الدورة', 'حفظ الدورة', 'سجل الدورة']
      : ['Manage groups', 'Course points', 'Course memorization', 'Course history']) {
      const section = page.getByRole('link', { name, exact: true })
      await section.click()
      await expect(section).toHaveAttribute('aria-current', 'page')
      await expect(lantern).toBeVisible()
    }
    await page.screenshot({
      path: `.artifacts/verification/course-dawn-history-${info.project.name}-${language}.png`,
    })
    await page.getByRole('button', { name: ar ? 'كل الدورات' : 'All courses' }).click()
    await expect(dawnCourse).toBeVisible()
    await expect(lantern).toHaveCount(0)
    await page.getByRole('link', { name: 'Course B', exact: true }).click()
    await expect(page.getByRole('heading', { name: /Course B/ })).toBeVisible()
    await expect(lantern).toHaveCount(0)
    await expect(main).toHaveCSS('background-image', 'none')

    await page.goto(`/?page=app&view=notebook&tab=attendance&course=${courseA}`)
    const attendance = page.getByRole('navigation', {
      name: ar ? 'صفحات الحضور' : 'Attendance pages',
    })
    const session = attendance.getByRole('button', { name: ar ? 'الجلسة' : 'Session' })
    await expect(session).toHaveAttribute('aria-current', 'page')
    await expect(session).toHaveCSS('color', 'rgb(255, 247, 231)')
    await expect(main).toHaveCSS('background-image', dawnSky)
    await info.attach(`dawn-attendance-${language}`, {
      body: await page.screenshot({ scale: 'css', animations: 'disabled' }),
      contentType: 'image/png',
    })

    const qr = attendance.getByRole('link', { name: 'QR', exact: true })
    for (const section of [
      attendance.getByRole('button', { name: ar ? 'الملخص' : 'Summary', exact: true }),
      qr,
      session,
    ]) {
      await section.click()
      await expect(section).toHaveAttribute('aria-current', 'page')
      await expect(main).toHaveCSS('background-image', dawnSky)
      if (section === qr) {
        await expect(main.getByRole('region', { name: ar ? 'المحطات' : 'Stations' })).toBeVisible()
        await info.attach(`dawn-qr-${language}`, {
          body: await page.screenshot({ scale: 'css', animations: 'disabled' }),
          contentType: 'image/png',
        })
      }
    }

    await page.goto(`/?page=app&view=notebook&tab=attendance&course=${courseB}`)
    await expect(page.getByRole('heading', { name: 'Course B', exact: true })).toBeVisible()
    await expect(main).toHaveCSS('background-image', 'none')
  })
}

test('course sections and Settings keep their place in the workspace', async ({
  page,
}, testInfo) => {
  await setupCourses(page)
  const nav = page.getByRole('navigation', { name: 'Main navigation' })
  const sections = page.getByRole('navigation', { name: 'Course sections' })
  const main = page.getByRole('main')
  if (testInfo.project.name === 'mobile') await page.setViewportSize({ width: 320, height: 844 })
  await page.goto(`/?page=app&view=courses&course=${courseA}&courseView=students`)
  const search = page.getByRole('searchbox', { name: 'Find a student' })
  const students = sections.getByRole('link', { name: 'Manage course students' })
  const points = sections.getByRole('link', { name: 'Course points' })
  const history = sections.getByRole('link', { name: 'Course history' })
  await expect(students).toHaveAttribute('aria-current', 'page')
  const frame = await main.boundingBox()
  await search.fill('Synthetic')
  const studentLink = page.getByRole('link', { name: /^Synthetic( Student)?$/ })
  await expect(studentLink).toHaveCSS('text-decoration-line', 'underline')
  await studentLink.click()
  await expect(nav.getByRole('button', { name: 'Settings' })).toHaveAttribute(
    'aria-current',
    'page',
  )
  await page.getByRole('button', { name: 'General info', exact: true }).click()
  await expect(page).toHaveURL(/course=none/)
  await page.getByRole('button', { name: 'Back to students' }).click()
  await expect(page).toHaveURL(new RegExp(`course=${courseA}`))
  await expect(search).toHaveValue('Synthetic')
  await points.click()
  await expect(points).toHaveAttribute('aria-current', 'page')
  await history.click()
  await expect(page).toHaveURL(/courseView=history/)
  await expect(history).toHaveAttribute('aria-current', 'page')
  await expect(main.getByRole('heading', { name: /Course A.*History/, level: 1 })).toBeVisible()
  await expect(nav.getByRole('button', { name: 'Settings' })).toHaveAttribute(
    'aria-current',
    'page',
  )
  await expect(page.getByRole('navigation', { name: 'Settings sections' })).toHaveCount(0)
  await mkdir('.artifacts/verification', { recursive: true })
  await page.screenshot({
    path: `.artifacts/verification/course-history-navigation-${testInfo.project.name}-en.png`,
    scale: 'css',
  })
  await clickAccountAction(page, 'العربية')
  await expect(page.getByRole('link', { name: 'سجل الدورة' })).toHaveAttribute(
    'aria-current',
    'page',
  )
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  await page.screenshot({
    path: `.artifacts/verification/course-history-navigation-${testInfo.project.name}-ar.png`,
    scale: 'css',
  })
  await clickAccountAction(page, 'English')
  await page.reload()
  await expect(history).toHaveAttribute('aria-current', 'page')
  await page.goBack()
  await expect(page.getByRole('button', { name: 'Create course' })).toBeVisible()
  await nav.getByRole('button', { name: 'Settings' }).click()
  await expect(page).toHaveURL(/settingsSection=hub/)
  await main.getByRole('link', { name: 'History & corrections', exact: true }).click()
  await expect(page.getByRole('button', { name: 'Back to settings' })).toBeVisible()
  await expect(nav.getByRole('button', { name: 'Settings' })).toHaveAttribute(
    'aria-current',
    'page',
  )
  await expect(sections).toHaveCount(0)
  const settingsFrame = await main.boundingBox()
  expect(settingsFrame?.x).toBe(frame?.x)
  expect(settingsFrame?.width).toBe(frame?.width)
})

test('student profiles explain missing enrollment and open general information', async ({
  page,
}, testInfo) => {
  const { courses, enrollments, events } = await setupCourses(page)
  const missingCourseId = '30000000-0000-4000-8000-000000000003'
  const missingCourseName = 'A long course name for a student without an enrollment'
  const numberedCourseId = '30000000-0000-4000-8000-000000000004'
  const numberedCourseName = 'أشبال 6'
  courses.push(
    { id: missingCourseId, name: missingCourseName, open: true },
    { id: numberedCourseId, name: numberedCourseName, open: true },
  )
  enrollments[0].folderReceivedOn = '2026-11-27'
  enrollments[1].active = false
  enrollments[1].quranJuzReceivedOn = '2026-11-28'
  events.push({
    id: '50000000-0000-4000-8000-000000000001',
    actor: 'Admin',
    clientTime: '2026-01-01T12:00:00Z',
    receivedAt: '',
    payload: {
      kind: 'attendance',
      studentId,
      enrollmentId: enrollB,
      date: '2026-01-01',
      status: 'present',
    },
  })
  const mobile = testInfo.project.name === 'mobile'
  await page.setViewportSize({ width: mobile ? 320 : 1440, height: 850 })
  await page.goto('/?page=app')
  await makeCurrent(page, 'Course A')
  const profileUrl = `/?page=app&view=student&tab=roster&student=${studentId}`
  const profile = page.locator('.student-details')
  const name = profile.locator('.student-detail-name')
  const level = profile.locator('.student-detail-group')
  const history = profile.locator('.student-details-history')
  const header = page.locator('.workspace-brand')
  for (const ar of [false, true]) {
    await page.evaluate(
      (language) => localStorage.setItem('halaqa-language-preference', language),
      ar ? 'ar' : 'en',
    )
    await page.goto(`${profileUrl}&course=${courseA}`)
    const clear = header.getByRole('button', {
      name: ar ? 'المعلومات العامة' : 'General info',
      exact: true,
    })
    const missingEnrollment = ar ? /الطالب غير مسجل في الدورة/ : /Student is not enrolled in/
    await expect(name).toHaveText('Synthetic Student')
    await expect(profile.getByText(missingEnrollment)).toHaveCount(0)
    await expect(clear).toBeVisible()
    const materials = profile
      .locator('section')
      .filter({ has: page.locator('#student-materials-title') })
    await expect(materials).toContainText('2026-11-27')
    await expect(materials).not.toContainText('2026-11-28')

    await page.goto(`${profileUrl}&course=${courseB}`)
    await expect(materials).toContainText('2026-11-28')
    await expect(materials).not.toContainText('2026-11-27')
    await expect(profile.getByText(missingEnrollment)).toContainText('Course B')
    await expect(level).toHaveCount(0)
    await expect(history.getByText('Course B', { exact: true })).toBeVisible()

    await page.goto(`${profileUrl}&course=${missingCourseId}`)
    await expect(profile.getByText(missingEnrollment)).toContainText(missingCourseName)
    await expect(history.getByText('Course B', { exact: true })).toHaveCount(0)
    await expect(clear).toBeInViewport({ ratio: 1 })
    const target = await clear.boundingBox()
    expect(target?.width).toBeGreaterThanOrEqual(44)
    expect(target?.height).toBeGreaterThanOrEqual(44)
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(
      true,
    )

    await page.goto(`${profileUrl}&course=${numberedCourseId}`)
    await expect(profile.getByText(missingEnrollment)).toContainText(numberedCourseName)
    await expect(clear).toBeInViewport({ ratio: 1 })
    const logo = await header.locator('.ashbal-logo').boundingBox()
    const badge = await header.locator('.workspace-course-name span').boundingBox()
    if (!logo || !badge) throw new Error('Missing wordmark or course badge')
    expect(Math.abs(logo.y + logo.height / 2 - badge.y - badge.height / 2)).toBeLessThanOrEqual(1)
    if (mobile) {
      const back = await expectMobileBack(page, ar ? 'العودة إلى الطلاب' : 'Back to students')
      await expect(back).toBeVisible()
    }
    await mkdir('.artifacts/verification', { recursive: true })
    await page.screenshot({
      path: `.artifacts/verification/student-enrollment-${testInfo.project.name}-${ar ? 'ar' : 'en'}.png`,
      scale: 'css',
    })
    await clear.click()
    await expect(page).toHaveURL(new RegExp(`view=student.*student=${studentId}.*course=none`))
    await expect(header.getByLabel(ar ? 'تغيير الدورة' : 'Change course')).toBeFocused()
    await expect(name).toHaveText('Synthetic Student')
    await expect(level).toHaveCount(0)
    await history.locator('summary').click()
    await expect(history.getByText('Course B', { exact: true })).toBeVisible()
    await expect(profile.getByText(missingEnrollment)).toHaveCount(0)
    await expect(clear).toHaveCount(0)
    await page.reload()
    await expect(level).toHaveCount(0)
  }
  await page.goto('/?page=app')
  await expect(page).toHaveURL(new RegExp(`course=${courseA}`))
  expect(events).toHaveLength(1)
})

test('course group accepts a second edit during slow readback', async ({ page }) => {
  const { groupChanges, holdNextNotebook, savedToast } = await setupCourses(page, '41')
  await page.goto(`/?page=app&view=courses&courseView=students&course=${courseA}`)
  await expandMembership(page, 'Synthetic Student')
  const group = page.getByLabel('Course group: Synthetic Student')
  await expect(group).toHaveValue('')

  const readback = holdNextNotebook()
  try {
    await group.selectOption(groupA)
    await readback.captured
    await expect(group).toHaveValue(groupA)
    await group.selectOption('')
    await expect.poll(() => groupChanges.map((change) => change.groupId)).toEqual([groupA, null])
  } finally {
    readback.release()
  }

  await expect(savedToast).toBeVisible()
  await page.reload()
  await expect(group).toHaveValue('')
})

test('mobile course subpages put All courses in the app bar', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'mobile')
  await page.setViewportSize({ width: 360, height: 800 })
  await setupCourses(page)
  const list = '/?page=app&view=courses'
  await page.goto(list)
  for (const ar of [false, true]) {
    if (ar) await clickAccountAction(page, 'العربية')
    await expect(page.locator('html')).toHaveAttribute('lang', ar ? 'ar' : 'en')
    for (const section of ['create', 'edit', 'students', 'points', 'history', 'unavailable']) {
      await page.goto(
        section === 'unavailable'
          ? `${list}&courseView=edit`
          : `${list}&course=${courseA}&courseView=${section}`,
      )
      const back = await expectMobileBack(page, ar ? 'كل الدورات' : 'All courses')
      await back.click()
      await expect(page).toHaveURL(
        (url) =>
          url.searchParams.get('view') === 'courses' &&
          !url.searchParams.has('courseView') &&
          !url.searchParams.has('course'),
      )
      await expect(back).toHaveCount(0)
    }
  }
})

test('course name opts out of autofill in both languages', async ({ page }) => {
  await setupCourses(page)
  const list = '/?page=app&view=courses'
  await page.goto(list)

  for (const ar of [false, true]) {
    if (ar) await clickAccountAction(page, 'العربية')
    const name = page.getByRole('textbox', { name: ar ? 'اسم الدورة' : 'Course name' })
    for (const [destination, savedName] of [
      ['courseView=create', ''],
      [`course=${courseA}&courseView=edit`, 'Course A'],
    ]) {
      await page.goto(`${list}&${destination}`)
      await expect(name).toHaveValue(savedName)
      await expect(name).toHaveAttribute('autocomplete', 'off')
      await expect(name).toHaveAttribute('data-protonpass-ignore', 'true')
    }
  }
})

function trackCourseWrites(page: Page) {
  const writes: { body: unknown; id: string; time: string }[] = []
  page.on('request', (request) => {
    if (new URL(request.url()).pathname !== '/api/admin/courses') return
    const headers = request.headers()
    writes.push({
      body: request.postDataJSON(),
      id: headers['x-edit-id'],
      time: headers['x-edit-time'],
    })
  })
  return async () => {
    await expect.poll(() => writes.length).toBe(2)
    expect(writes[0].id).toBeTruthy()
    expect(writes[0].time).toBeTruthy()
    expect(writes[1]).toEqual(writes[0])
    return writes[0].body
  }
}

test('course creation keeps retry and navigation identities separate', async ({ page }) => {
  const { courses, attemptedCourseIds, savedToast } = await setupCourses(page)
  await page.goto('/?page=app&view=courses')
  await page.getByRole('button', { name: 'Create course' }).click()
  await expect(page.getByRole('region', { name: 'Course list' })).toHaveCount(0)
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Create course')
  await expect(
    page.getByLabel('Course name').locator('xpath=ancestor::section[1]').getByRole('heading'),
  ).toHaveCount(1)
  await page.getByLabel('Course name').fill('Created course')
  const retried = trackCourseWrites(page)
  await page.getByRole('button', { name: 'Save course' }).click()
  await expect(page.getByRole('row').filter({ hasText: 'Created course' })).toBeVisible()
  await expect(page.getByRole('alert')).toBeHidden()
  expect(await retried()).toMatchObject({ name: 'Created course' })
  await expect.poll(() => courses.length).toBe(3)
  await expect.poll(() => attemptedCourseIds.length).toBe(2)
  expect(attemptedCourseIds[0]).toBe(attemptedCourseIds[1])
  await expect(savedToast).toHaveText('Saved')
  await expect(page.getByRole('row').filter({ hasText: 'Created course' })).toBeVisible()
  await page.reload()
  await expect(page.getByRole('row').filter({ hasText: 'Created course' })).toBeVisible()
  await page.getByRole('button', { name: 'Create course' }).click()
  await page.getByLabel('Course name').fill('Another course')
  await page.getByRole('button', { name: 'Save course' }).click()
  await expect.poll(() => courses.length).toBe(4)
  expect(courses[2].id).not.toBe(courses[3].id)
  await expect(page.getByRole('row').filter({ hasText: 'Created course' })).toBeVisible()
  await page.goto(`/?page=app&view=courses&courseView=create&course=${courseA}`)
  await expect(page.getByLabel('Course name')).toHaveValue('')
  await page.getByLabel('Course name').fill('Direct link course')
  await page.getByRole('button', { name: 'Save course' }).click()
  await expect.poll(() => courses.length).toBe(5)
  expect(courses.find((course) => course.id === courseA)?.name).toBe('Course A')
  expect(attemptedCourseIds.at(-1)).not.toBe(courseA)
  const directCourseId = attemptedCourseIds.at(-1)
  await expect(page.getByRole('row').filter({ hasText: 'Direct link course' })).toBeVisible()
  await page.goBack()
  await expect(page.getByRole('heading', { name: 'Settings', exact: true })).toBeVisible()
  await page.getByRole('link', { name: 'Courses', exact: true }).click()
  await page.getByRole('button', { name: 'Create course' }).click()
  await expect(page.getByLabel('Course name')).toHaveValue('')
  await page.getByLabel('Course name').fill('Back navigation course')
  await page.getByRole('button', { name: 'Save course' }).click()
  await expect.poll(() => courses.length).toBe(6)
  expect(attemptedCourseIds.at(-1)).not.toBe(directCourseId)
})

test('course enrollment and same-day attendance stay separate', async ({ page }, testInfo) => {
  await page.clock.install()
  const { board, courses, enrollments, savedToast } = await setupCourses(page)
  Object.assign(enrollments[0], { groupId: groupA, groupName: 'Meadow' })
  Object.assign(enrollments[1], { groupId: groupB, groupName: 'River' })
  const coursePanel = page
    .locator('section.panel')
    .filter({ has: page.locator('.course-list-table') })
  if (testInfo.project.name === 'chromium') {
    await page.goto('/?page=app&view=courses')
    await expect(coursePanel).toBeVisible()
    const panel = await coursePanel.boundingBox()
    const content = await page.getByRole('main').boundingBox()
    if (!panel || !content) throw new Error('Missing course list or workspace content')
    expect(panel.y - content.y).toBeGreaterThanOrEqual(32)
  }
  await page.goto('/?page=app&tab=attendance')
  await makeCurrent(page, 'Course B')
  await page.getByRole('button', { name: 'Students', exact: true }).click()
  await selectCourse(page, 'All students')
  const list = page.getByRole('region', { name: 'Student list' })
  const row = list.locator(`[data-student-id="${studentId}"]`)
  await expect(
    list.locator('thead th > button.table-sort, thead th:not(:has(button.table-sort))'),
  ).toHaveText([
    'First name',
    'Last name',
    'Phone',
    'Attendance',
    'Group name',
    'Courses',
    'Actions',
  ])
  const level = row.locator('td[data-label="Group name"]')
  await expect(level).toHaveText('—')
  await expect(row.getByRole('img', { name: 'Active', exact: true })).toHaveCount(0)
  await expectCompactGroup(list)
  await selectCourse(page, 'Course A')
  await expect(level).toHaveText('Meadow')
  await page.getByRole('combobox', { name: 'Group', exact: true }).selectOption('Meadow')
  await expect(row).toBeVisible()
  await selectCourse(page, 'Course B')
  await expect(level).toHaveText('River')
  await page.reload()
  await expect(level).toHaveText('River')
  await mkdir('.artifacts/verification', { recursive: true })
  if (testInfo.project.name === 'chromium') {
    await page.setViewportSize({ width: 1040, height: 900 })
    expect(await list.evaluate((element) => element.scrollWidth <= element.clientWidth + 1)).toBe(
      true,
    )
    await page.setViewportSize({ width: 1715, height: 993 })
  }
  await expectCompactGroup(list)
  if (testInfo.project.name === 'mobile') {
    for (const width of [320, 390, 430, 844]) {
      await page.setViewportSize({ width, height: width === 844 ? 390 : 844 })
      await expect(list).toHaveAttribute('tabindex', '0')
      const open = row.getByRole('button', { name: 'Open student' })
      await expect(open).toHaveText('Synthetic Student')
      const openBounds = await open.boundingBox()
      expect(openBounds && openBounds.x >= 0 && openBounds.x + openBounds.width <= width).toBe(true)
      expect(await list.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(
        true,
      )
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
      ).toBe(true)
      await page.screenshot({
        path: `.artifacts/verification/student-levels-${width}-en.png`,
        fullPage: true,
      })
    }
  }
  await page.screenshot({
    path: `.artifacts/verification/student-levels-${testInfo.project.name}-en.png`,
    fullPage: true,
  })
  if (testInfo.project.name === 'chromium') {
    await expect(row.locator('.roster-first-name')).toBeVisible()
    await expect(row.locator('.roster-last-name')).toBeVisible()
  }
  const phone = row.getByRole('link', { name: '012 345' })
  await expect(phone).toHaveAttribute('dir', 'ltr')
  await expect(phone).toHaveAttribute('href', 'tel:012345')
  await row.getByRole('button', { name: 'Open student' }).click()
  await expect(page.getByRole('heading', { name: 'Student information' })).toBeVisible()
  const profile = page.locator('.student-detail-profile')
  await expect(profile.locator('.student-detail-group')).toHaveCount(0)
  await expect(profile.locator('.student-detail-name')).toHaveText('Synthetic Student')
  await expect(
    page.locator('.student-details').getByText('012 345', { exact: true }),
  ).toHaveAttribute('dir', 'ltr')
  await page.reload()
  await expect(
    page.locator('.student-details').getByText('012 345', { exact: true }),
  ).toHaveAttribute('dir', 'ltr')
  await page.getByRole('button', { name: 'Take attendance' }).click()
  await expect(page.getByLabel('Attendance for Synthetic Student')).toBeVisible()
  const attendanceRow = page
    .getByRole('region', { name: 'Attendance list' })
    .getByRole('row')
    .filter({ hasText: 'Synthetic Student' })
  await expect(attendanceRow.locator('.attendance-group-pill:visible')).toHaveText('River')
  await expect(attendanceRow.getByRole('button', { name: 'Synthetic Student' })).toBeVisible()
  await expectCompactGroup(page.getByRole('region', { name: 'Attendance list' }))
  await page.getByRole('button', { name: 'Attendance', exact: true }).click()
  await makeCurrent(page, 'Course A')
  await expect(attendanceRow.locator('.attendance-group-pill:visible')).toHaveText('Meadow')
  await page.getByRole('button', { name: 'Students', exact: true }).click()
  await clickAccountAction(page, 'العربية')
  const arabicList = page.getByRole('region', { name: 'قائمة الطلاب' })
  await expect(arabicList.getByRole('img', { name: 'نشط', exact: true }).first()).toBeVisible()
  await expect(arabicList.getByRole('img', { name: 'نشط', exact: true }).first()).toHaveAttribute(
    'title',
    'نشط',
  )
  await expect(
    arabicList.locator('tbody tr').first().locator('td[data-label="الحالة"]'),
  ).toHaveText('')
  await expectCompactGroup(arabicList)
  await page.screenshot({
    path: `.artifacts/verification/roster-layout-${testInfo.project.name}-ar.png`,
    fullPage: true,
  })
  await expect(
    arabicList.locator('thead th > button.table-sort, thead th:not(:has(button.table-sort))'),
  ).toHaveText([
    'الاسم الأول',
    'اسم العائلة',
    'رقم الهاتف',
    'الحضور',
    'اسم المجموعة',
    'الدورات',
    'الحالة',
    'الإجراءات',
  ])
  if (testInfo.project.name === 'chromium') {
    await page.setViewportSize({ width: 1040, height: 900 })
    expect(
      await arabicList.evaluate((element) => element.scrollWidth <= element.clientWidth + 1),
    ).toBe(true)
    await page.setViewportSize({ width: 1715, height: 993 })
  } else {
    for (const width of [320, 390, 430]) {
      await page.setViewportSize({ width, height: 844 })
      await expect(arabicList).toHaveAttribute('tabindex', '0')
      expect(
        await arabicList.evaluate((element) => element.scrollWidth <= element.clientWidth),
      ).toBe(true)
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
      ).toBe(true)
      await page.screenshot({
        path: `.artifacts/verification/student-levels-${width}-ar.png`,
        fullPage: true,
      })
    }
  }
  await clickAccountAction(page, 'English')
  await openCourseSettings(page)
  const courseList = page.getByRole('region', { name: 'Course list' })
  const wide = testInfo.project.name === 'chromium'
  const firstCourseRow = page.getByRole('row').filter({ hasText: 'Course A' })
  const firstCourseActions = recordActions(firstCourseRow)
  const firstCourseMenu = firstCourseRow.getByRole('group', { name: 'Actions for Course A' })
  const expectActionDivider = async (language: string) => {
    const header = coursePanel.getByRole('columnheader', {
      name: language === 'en' ? 'Actions' : 'الإجراءات',
      exact: true,
    })
    const statusHeader = coursePanel.getByRole('columnheader', {
      name: language === 'en' ? 'Status' : 'الحالة',
    })
    const headerBox = await header.boundingBox()
    const statusBox = await statusHeader.boundingBox()
    const actionBox = await firstCourseRow.getByRole('cell').last().boundingBox()
    if (!headerBox || !statusBox || !actionBox) throw new Error('Missing course table cells')
    expect(headerBox.x).toBeCloseTo(actionBox.x)
    expect(headerBox.width).toBeCloseTo(actionBox.width)
    expect(headerBox.y + headerBox.height).toBeCloseTo(statusBox.y + statusBox.height)
    await expect(header).toHaveCSS(
      'border-bottom',
      await statusHeader.evaluate((cell) => getComputedStyle(cell).borderBottom),
    )
  }
  await expectActionDivider('en')
  if (wide) {
    await expect(recordActions(courseList)).toHaveCount(0)
    const courseBGroup = courseList.getByRole('group', { name: 'Actions for Course B' })
    const icons = courseBGroup.getByRole('button')
    await expect(icons).toHaveCount(7)
    await expect(courseBGroup.getByRole('button', { name: 'Manage groups' })).toHaveAttribute(
      'title',
      'Manage groups',
    )
    const bounds = await icons.evaluateAll((buttons) =>
      buttons.map((button) => {
        const { left, right, top, width, height } = button.getBoundingClientRect()
        return { left, right, top, width, height }
      }),
    )
    const cell = await courseBGroup.locator('..').boundingBox()
    if (!cell) throw new Error('Missing course action cell')
    expect(
      bounds.every(
        ({ left, right, top, width, height }) =>
          left >= cell.x &&
          right <= cell.x + cell.width &&
          top === bounds[0].top &&
          width >= 44 &&
          height >= 44,
      ),
    ).toBe(true)
    await expect(icons.last()).toHaveAttribute('title', 'Close course')
    await page.screenshot({
      path: '.artifacts/verification/course-list-wide-en.png',
      fullPage: true,
    })
    await courseList.evaluate((list) => (list.style.maxInlineSize = '40rem'))
  }
  await expect(firstCourseActions).toBeVisible()
  await expect(firstCourseMenu).toBeHidden()
  await firstCourseRow.getByRole('cell').nth(1).click({ button: 'right' })
  await expect(firstCourseMenu).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(firstCourseActions).toBeFocused()
  if (testInfo.project.name === 'mobile') {
    const cell = firstCourseRow.getByRole('cell').nth(1)
    const box = await cell.boundingBox()
    if (!box) throw new Error('Missing course row')
    const touch = await page.context().newCDPSession(page)
    const point = { x: box.x + box.width - 4, y: box.y + box.height - 4 }
    await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [point] })
    await page.waitForTimeout(700)
    await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
    await expect(firstCourseMenu).toBeVisible()
    await page.keyboard.press('Escape')
    await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [point] })
    await touch.send('Input.dispatchTouchEvent', {
      type: 'touchMove',
      touchPoints: [{ ...point, y: point.y + 30 }],
    })
    await page.waitForTimeout(700)
    await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
    await expect(firstCourseMenu).toBeHidden()
    await touch.detach()
  }
  const coursesBeforeOpening = structuredClone(courses)
  await firstCourseActions.press('Enter')
  await expect(firstCourseMenu).toBeVisible()
  await page.keyboard.press('Tab')
  await expect(firstCourseMenu.locator('button:focus')).toHaveCount(1)
  await page.keyboard.press('Escape')
  await expect(firstCourseMenu).toBeHidden()
  await expect(firstCourseActions).toBeFocused()
  await firstCourseActions.click()
  await recordActions(page.getByRole('row').filter({ hasText: 'Course B' })).press('Enter')
  const secondCourseMenu = page.getByRole('group', { name: 'Actions for Course B' })
  await expect(secondCourseMenu).toBeVisible()
  await expect(firstCourseMenu).toBeHidden()
  await page.mouse.click(2, 2)
  await expect(secondCourseMenu).toBeHidden()
  expect(courses).toEqual(coursesBeforeOpening)
  if (wide) await courseList.evaluate((list) => list.style.removeProperty('max-inline-size'))
  await clickRecordAction(firstCourseRow, 'Edit')
  await expect(page.getByRole('heading', { name: 'Edit course' })).toBeVisible()
  await expect(page.getByLabel('Course name')).toHaveValue('Course A')
  await page.getByRole('button', { name: 'All courses' }).click()
  if (testInfo.project.name === 'mobile') {
    for (const language of ['en', 'ar']) {
      if (language === 'ar') {
        await clickAccountAction(page, '\u0627\u0644\u0639\u0631\u0628\u064a\u0629')
        await clickAccountAction(page, 'داكن')
      }
      for (const width of [320, 390, 430]) {
        await page.setViewportSize({ width, height: 844 })
        await expectActionDivider(language)
        const panel = await coursePanel.boundingBox()
        const header = await page.locator('.workspace-rail').boundingBox()
        if (!panel || !header) throw new Error('Missing course list or workspace header')
        expect(panel.y - header.y - header.height).toBeGreaterThanOrEqual(16)
        const actions = page.getByRole('region', {
          name:
            language === 'en'
              ? 'Course list'
              : '\u0642\u0627\u0626\u0645\u0629 \u0627\u0644\u062f\u0648\u0631\u0627\u062a',
        })
        const triggers = recordActions(actions)
        await expect(triggers).toHaveCount(2)
        const bounds = await triggers.evaluateAll((buttons) =>
          buttons.map((button) => {
            const rect = button.getBoundingClientRect()
            return {
              left: rect.left,
              right: rect.right,
              top: rect.top,
              width: rect.width,
              height: rect.height,
            }
          }),
        )
        expect(bounds.every((rect) => rect.left >= 0 && rect.right <= width)).toBe(true)
        expect(bounds.every((rect) => rect.width >= 44 && rect.height >= 44)).toBe(true)
        expect(
          await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
        ).toBe(true)
        await page.screenshot({
          path: `.artifacts/verification/course-list-${width}-${language}.png`,
          fullPage: true,
        })
        await firstCourseActions.click()
        const popup = firstCourseRow.getByRole('group', {
          name: language === 'en' ? 'Actions for Course A' : 'إجراءات Course A',
        })
        const menuBounds = await popup.boundingBox()
        if (!menuBounds) throw new Error('Missing course action menu')
        expect(menuBounds.x).toBeGreaterThanOrEqual(0)
        expect(menuBounds.y).toBeGreaterThanOrEqual(0)
        expect(menuBounds.x + menuBounds.width).toBeLessThanOrEqual(width)
        expect(menuBounds.y + menuBounds.height).toBeLessThanOrEqual(844)
        expect(
          await popup
            .getByRole('button')
            .evaluateAll((buttons) =>
              buttons.every((button) => button.getBoundingClientRect().height >= 44),
            ),
        ).toBe(true)
        await expect(
          popup.getByRole('button', { name: language === 'en' ? 'Edit' : 'تعديل' }),
        ).toBeVisible()
        await page.screenshot({
          path: `.artifacts/verification/course-menu-${width}-${language}.png`,
        })
        await page.keyboard.press('Escape')
      }
    }
    await clickAccountAction(page, 'English')
    await clickAccountAction(page, 'Device')
  }
  courses.push({ id: '30000000-0000-4000-8000-000000000003', name: 'Created course', open: true })
  await page.reload()
  await clickRecordAction(
    page.getByRole('row').filter({ hasText: 'Created course' }),
    'Manage students',
  )
  await expect(page.getByRole('button', { name: 'All courses' })).toBeVisible()
  await page.getByRole('searchbox', { name: 'Find a student' }).fill('Nw Student')
  const newRow = page.getByRole('row').filter({ hasText: 'New' })
  await expect(newRow.locator('.course-student-group')).not.toContainText('Second group')
  await page.getByRole('searchbox', { name: 'Find a student' }).fill('Synthetic')
  await page.getByRole('searchbox', { name: 'Find a student' }).fill('New')
  await expect(newRow.locator('.course-student-group')).not.toContainText('Second group')
  await expect(newRow.getByLabel('Teacher: New Student')).toHaveCount(0)
  const membershipHeading = page.getByRole('heading', { name: /Manage students/ })
  const headingTop = () =>
    membershipHeading.evaluate((heading) => heading.getBoundingClientRect().top + window.scrollY)
  const beforeSave = await headingTop()
  await newRow.getByRole('switch').click()
  await expect.poll(() => enrollments.length).toBe(3)
  expect(enrollments[2].teacherId).toBeUndefined()
  await expect(savedToast).toHaveText('Saved')
  await expect(savedToast).toHaveCSS('position', 'fixed')
  expect(await headingTop()).toBeCloseTo(beforeSave)
  await page.clock.fastForward(4_000)
  await expect(savedToast).toBeHidden()
  await page.reload()
  await expect(newRow.locator('.course-student-group')).not.toContainText('Second group')
  await newRow.getByRole('switch').click()
  await expect.poll(() => enrollments[2].active).toBe(false)
  await clickAccountAction(page, 'العربية')
  if (testInfo.project.name === 'mobile') await page.setViewportSize({ width: 320, height: 844 })
  await newRow.getByRole('switch').click()
  await expect.poll(() => enrollments[2].active).toBe(true)
  await expect(savedToast).toHaveText('تم الحفظ')
  await expect(savedToast).toBeInViewport({ ratio: 1 })
  if (testInfo.project.name === 'mobile') {
    const toast = await savedToast.boundingBox()
    const nav = await page.locator('.workspace-rail nav').boundingBox()
    if (!toast || !nav) throw new Error('Missing save toast or phone navigation')
    expect(toast.y + toast.height).toBeLessThan(nav.y)
  }
  await page.screenshot({
    path: `.artifacts/verification/course-save-${testInfo.project.name}-ar.png`,
  })
  await clickAccountAction(page, 'English')
  if (testInfo.project.name === 'mobile') {
    for (const width of [320, 390, 430]) {
      await page.setViewportSize({ width, height: 844 })
      const table = page.getByRole('region', { name: 'Course students' })
      expect(await table.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(
        true,
      )
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
      ).toBe(true)
      const box = await newRow.getByRole('switch').boundingBox()
      expect(box?.width).toBeGreaterThanOrEqual(44)
      expect(box?.height).toBeGreaterThanOrEqual(44)
      await page.screenshot({
        path: `.artifacts/verification/course-students-${width}-en.png`,
        fullPage: true,
      })
    }
    await clickAccountAction(page, '\u0627\u0644\u0639\u0631\u0628\u064a\u0629')
    for (const width of [320, 390, 430]) {
      await page.setViewportSize({ width, height: 844 })
      const table = page.getByRole('region', {
        name: '\u0637\u0644\u0627\u0628 \u0627\u0644\u062f\u0648\u0631\u0629',
      })
      await expect(table.locator('thead')).toBeVisible()
      await expect(page.getByRole('button', { name: 'العودة للدورات' })).toHaveCount(0)
      await expect(page.getByRole('button', { name: 'خيارات الفرز' })).toBeVisible()
      expect(await table.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(
        true,
      )
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
      ).toBe(true)
      await page.screenshot({
        path: `.artifacts/verification/course-students-${width}-ar.png`,
        fullPage: true,
      })
    }
    await clickAccountAction(page, 'English')
  }
  await page.getByRole('button', { name: 'Add new student to this course' }).click()
  await page.reload()
  await expect(page.getByText('Created course')).toBeVisible()
  await expect(page.getByLabel('Role', { exact: true })).toHaveCount(0)
  await page.getByRole('button', { name: 'Cancel' }).click()
  await expect(page.getByRole('heading', { name: /Manage students/ })).toBeVisible()
  await page.getByRole('button', { name: 'Add new student to this course' }).click()
  await page.getByLabel('First name').fill('Quick')
  await page.getByLabel('Last name').fill('Student')
  await expect(page.getByLabel('Level', { exact: true })).toHaveCount(0)
  await expect(page.getByLabel('Course level')).toHaveCount(0)
  await page.getByLabel('Phone number: Unspecified').fill('+963 123')
  await page.getByLabel('Location').fill('Area')
  await page.getByLabel('Birth year').fill('2000')
  await expect(page.getByLabel('Teacher', { exact: true })).toHaveCount(0)
  await page.getByRole('button', { name: 'Save student' }).click()
  await expect(page.getByRole('heading', { name: /Manage students/ })).toBeVisible()
  await expect.poll(() => enrollments.length).toBe(4)
  expect(board.students.find((student) => student.firstName === 'Quick')).toMatchObject({
    whatsapp: '+963 123',
    location: 'Area',
    birthYear: 2000,
  })
  await openCourseSettings(page)
  await expect(page.getByRole('heading', { name: 'Courses', exact: true })).toBeVisible()
  await clickRecordAction(page.getByRole('row').filter({ hasText: 'Course A' }), 'Manage students')
  if (testInfo.project.name === 'mobile') {
    await page.setViewportSize({ width: 320, height: 844 })
    const tabs = page.getByRole('navigation', { name: 'Course sections' })
    const links = tabs.getByRole('link')
    await expect(links).toHaveCount(6)
    await expect(tabs.getByRole('link', { name: 'Course homework' })).toBeVisible()
    await expect(tabs.getByRole('link', { name: 'Course memorization' })).toBeVisible()
    const boxes = await links.evaluateAll((items) =>
      items.map((item) => {
        const r = item.getBoundingClientRect()
        return { y: r.y, height: r.height }
      }),
    )
    expect(boxes.every((box) => box.height >= 44 && box.y === boxes[0].y)).toBe(true)
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
    await page.screenshot({
      path: '.artifacts/verification/course-membership-320.png',
      fullPage: true,
    })
  }
  await expandMembership(page, 'Synthetic Student')
  const handbook = page.getByRole('checkbox', { name: 'Folder received: Synthetic Student' })
  const handbookTarget = handbook.locator('..')
  await expect(handbook).toHaveCSS('width', '20px')
  await expect(handbook).toHaveCSS('height', '20px')
  await expect(handbook).toHaveCSS('cursor', 'pointer')
  expect((await handbookTarget.boundingBox())?.width).toBeGreaterThanOrEqual(44)
  await expect(handbookTarget).toHaveCSS('height', '44px')
  await expect(handbookTarget).toHaveCSS('cursor', 'pointer')
  await expect(page.getByLabel('Folder received: Quick Student')).toBeDisabled()
  await expect(handbook).not.toBeChecked()
  await handbookTarget.click({ position: { x: 4, y: 4 } })
  await expect(handbook).toBeChecked()
  const juz = page.getByLabel('Qur’an juz’ received: Synthetic Student')
  await expect(juz).not.toBeChecked()
  await juz.click()
  await expect(juz).toBeChecked()
  await page.reload()
  await expandMembership(page, 'Synthetic Student')
  await expect(juz).toBeChecked()
  await expect(handbook).toBeChecked()
  await handbook.scrollIntoViewIfNeeded()
  await page.screenshot({
    path: `.artifacts/verification/handbook-${testInfo.project.name}.png`,
    fullPage: true,
  })
  const syntheticRow = page.getByRole('row').filter({ hasText: 'Synthetic' })
  await expect(syntheticRow).not.toContainText('Assigned group')
  Object.assign(enrollments[0], { groupId: null, groupName: null })
  await page.reload()
  await expandMembership(page, 'Synthetic Student')
  await page.getByLabel('Course group: Synthetic Student').selectOption(groupA)
  await expect.poll(() => enrollments[0].groupId).toBe(groupA)
  await openCourseSettings(page)
  await clickRecordAction(page.getByRole('row').filter({ hasText: 'Course B' }), 'Manage students')
  await expect(page.getByLabel('Folder received: Synthetic Student')).not.toBeChecked()
  await expect(syntheticRow).not.toContainText('Assigned group')
  await openCourseSettings(page)
  await clickRecordAction(page.getByRole('row').filter({ hasText: 'Course A' }), 'Manage students')
  await expect(syntheticRow).not.toContainText('Assigned group')
  await expect(page.getByLabel('Course group: Synthetic Student')).toHaveValue(groupA)
})

test('course management updates an existing enrollment for an inactive roster student', async ({
  page,
}, testInfo) => {
  const { assignments, board, enrollments, savedToast, students } = await setupCourses(page)
  students[0].active = false
  board.students[0].active = false
  Object.assign(enrollments[0], { level: '4', theory: 90, folderReceivedOn: '2026-11-28' })
  const ar = testInfo.project.name === 'mobile'
  if (ar) await page.addInitScript(() => localStorage.setItem('halaqa-language-preference', 'ar'))
  await page.goto(`/?page=app&view=courses&courseView=students&course=${courseA}`)

  const membership = page.getByRole('switch', {
    name: `${ar ? 'مسجل' : 'Enrolled'}: Synthetic Student`,
  })
  const handbook = page.getByRole('checkbox', {
    name: `${ar ? 'استلم الملف' : 'Folder received'}: Synthetic Student`,
  })
  await expect(membership).toBeChecked()
  await expandMembership(page, 'Synthetic Student')
  await expect(handbook).toBeChecked()

  await membership.click()
  await expect(savedToast).toBeVisible()
  await expect(savedToast.locator('span')).toHaveCSS('background-color', 'rgb(98, 93, 48)')
  await page.reload()
  await expect(membership).not.toBeChecked()
  await membership.click()
  await expect(savedToast).toBeVisible()
  await page.reload()
  await expect(membership).toBeChecked()
  await expandMembership(page, 'Synthetic Student')
  await expect(handbook).toBeChecked()
  expect(assignments).toEqual([
    { kind: 'edit', courseId: courseA, id: enrollA, active: false },
    { kind: 'edit', courseId: courseA, id: enrollA, active: true },
  ])
  expect(enrollments.filter((entry) => entry.courseId === courseA)).toMatchObject([
    { id: enrollA, level: '4', theory: 90, folderReceivedOn: '2026-11-28' },
  ])
  expect(students[0].active).toBe(false)
})

test('course group move modal cancels and retries one enrollment assignment', async ({
  page,
}, testInfo) => {
  const { addTeacher, assignments, board, enrollments, failNextAssignment, students } =
    await setupCourses(page)
  const destinationId = '10000000-0000-4000-8000-000000000004'
  addTeacher({ teacherId: destinationId, name: 'Destination Teacher', active: false })
  board.teachers.push({ teacherId: otherAdminId, name: 'Destination Teacher', active: false })
  students[0].active = false
  board.students[0].active = false
  Object.assign(enrollments[0], {
    teacherId,
    teacherName: 'Admin',
    level: '4',
    practical: 0,
    theory: 91,
    notes: 'Saved feedback',
    handbookReceived: true,
  })
  enrollments.push({
    ...enrollments[0],
    id: '40000000-0000-4000-8000-000000000003',
    studentId: secondStudentId,
    teacherId: null,
    teacherName: null,
  })
  const [original, otherCourse] = structuredClone(enrollments)
  const ar = testInfo.project.name === 'mobile'
  if (ar) {
    await page.setViewportSize({ width: 320, height: 844 })
    await page.addInitScript(() => localStorage.setItem('halaqa-language-preference', 'ar'))
  }
  await page.goto('/?page=app&view=courses')
  const course = page.getByRole('row').filter({ hasText: 'Course A' })
  if (!ar)
    await page
      .locator('.course-list-scroll')
      .evaluate((container) => (container.style.maxInlineSize = '40rem'))
  await recordActions(course).click()
  await course.getByRole('button', { name: ar ? 'إدارة المجموعات' : 'Manage groups' }).click()
  await expect(page).toHaveURL(/courseView=groups/)
  await page
    .getByRole('link', { name: ar ? 'تعيينات معلمي الدورة' : 'Course teacher assignments' })
    .click()
  await expect(page).toHaveURL(/courseView=group-assignments/)
  const sections = page.getByRole('navigation', { name: ar ? 'أقسام الدورة' : 'Course sections' })
  await expect(
    sections.getByRole('link', { name: ar ? 'إدارة المجموعات' : 'Manage groups' }),
  ).toHaveAttribute('aria-current', 'page')
  const sectionTops = await sections
    .getByRole('link')
    .evaluateAll((links) => links.map((link) => link.getBoundingClientRect().top))
  expect(new Set(sectionTops).size).toBe(1)

  const group = (name: string) =>
    page.locator('details').filter({
      has: page.locator('summary').filter({ hasText: name }),
    })
  const source = group('Admin')
  const destination = group('Destination Teacher')
  const unassigned = group(ar ? 'غير معيّن' : 'Unassigned')
  const moveName = ar ? 'نقل Synthetic Student إلى مجموعة' : 'Move Synthetic Student to group'
  const move = source.getByRole('button', { name: moveName })
  const dialog = page.getByRole('dialog', { name: moveName })
  const teacherLabel = ar ? 'Destination Teacher (معلم)' : 'Destination Teacher (Teacher)'
  const adminLabel = ar ? 'Destination Teacher (مسؤول)' : 'Destination Teacher (Administrator)'
  const chooseTeacher = dialog.getByRole('button', { name: teacherLabel, exact: true })
  await expect(move).toBeHidden()
  await source.locator('summary').click()
  await expect(move).toBeVisible()
  await expect(move).toHaveText('')
  await expect(move).toHaveAttribute('title', moveName)
  await expect(move).toHaveAttribute('aria-haspopup', 'dialog')
  await unassigned.locator('summary').click()
  await expect(unassigned.getByText('New Student', { exact: true })).toBeVisible()
  await expect(destination).toHaveCount(0)
  const moveBounds = await move.boundingBox()
  const nameBounds = await source.getByText('Synthetic Student', { exact: true }).boundingBox()
  if (!moveBounds || !nameBounds) throw new Error('Missing student row')
  expect(moveBounds.height).toBeGreaterThanOrEqual(44)
  expect(moveBounds.width).toBeGreaterThanOrEqual(44)
  expect(
    Math.abs(moveBounds.y + moveBounds.height / 2 - nameBounds.y - nameBounds.height / 2),
  ).toBeLessThan(2)
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
    await page.evaluate(() => window.innerWidth),
  )
  if (ar) await page.screenshot({ path: '.artifacts/verification/course-groups-ar-320.png' })

  await move.press('Enter')
  await expect(dialog).toBeVisible()
  await expect(chooseTeacher).toHaveCount(1)
  await expect(dialog.getByRole('button', { name: adminLabel, exact: true })).toBeVisible()
  await expect(chooseTeacher).toBeVisible()
  await expect(
    dialog.getByRole('button', { name: ar ? 'غير معيّن' : 'Unassigned', exact: true }),
  ).toBeVisible()
  await expect(dialog.getByRole('button', { name: 'Admin', exact: true })).toHaveCount(0)
  expect(await dialog.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true)
  await page.keyboard.press('Escape')
  await expect(dialog).toBeHidden()
  await expect(move).toBeFocused()
  await move.press('Enter')
  await dialog.getByRole('button', { name: ar ? 'إلغاء' : 'Cancel', exact: true }).click()
  await expect(dialog).toBeHidden()
  await expect(move).toBeFocused()
  expect(assignments).toEqual([])

  const deliverRetry = failNextAssignment()
  await move.click()
  if (ar) await page.screenshot({ path: '.artifacts/verification/course-group-move-ar-320.png' })
  await chooseTeacher.click()
  await expect(dialog).toBeHidden()
  try {
    await expect(destination.locator('summary')).toBeVisible()
    await expect(move).toHaveCount(0)
    await expect.poll(() => assignments.length).toBe(2)
    expect(enrollments[0]).toEqual(original)
  } finally {
    deliverRetry()
  }
  await expect.poll(() => enrollments[0].teacherId).toBe(destinationId)
  await destination.locator('summary').click()
  await expect(destination.getByRole('button', { name: moveName })).toBeVisible()
  await expect(move).toHaveCount(0)
  await expect(source).toHaveCount(0)
  const assignment = { kind: 'group', courseId: courseA, ids: [enrollA], teacherId: destinationId }
  expect(assignments).toEqual([assignment, assignment])
  expect(enrollments[0]).toEqual({
    ...original,
    teacherId: destinationId,
    teacherName: 'Destination Teacher',
  })
  expect(enrollments[1]).toEqual(otherCourse)
  expect(students[0].active).toBe(false)

  await page.reload()
  await destination.locator('summary').click()
  await expect(destination.getByRole('button', { name: moveName })).toBeVisible()
  await expect(destination.locator('summary')).toContainText(teacherLabel)
  await destination.getByRole('button', { name: moveName }).click()
  await dialog.getByRole('button', { name: adminLabel, exact: true }).click()
  await expect.poll(() => enrollments[0].teacherId).toBe(otherAdminId)
  await expect(group(adminLabel).locator('summary')).toBeVisible()
})

test('course groups accept a student drag onto a collapsed group', async ({ page }, testInfo) => {
  const { addTeacher, assignments, enrollments, failNextAssignment } = await setupCourses(page)
  const destinationId = '10000000-0000-4000-8000-000000000004'
  addTeacher({ teacherId: destinationId, name: 'Destination Teacher', active: true })
  Object.assign(enrollments[0], { teacherId, teacherName: 'Admin', level: '4', theory: 91 })
  enrollments.push({
    ...enrollments[0],
    id: '40000000-0000-4000-8000-000000000003',
    studentId: secondStudentId,
    teacherId: destinationId,
    teacherName: 'Destination Teacher',
  })
  const [original, otherCourse] = structuredClone(enrollments)
  const mobile = testInfo.project.name === 'mobile'
  if (mobile) {
    await page.setViewportSize({ width: 320, height: 844 })
    await page.addInitScript(() => localStorage.setItem('halaqa-language-preference', 'ar'))
  }
  await page.goto(`/?page=app&view=courses&course=${courseA}&courseView=group-assignments`)
  const source = page.locator(`[data-course-group="${teacherId}"]`)
  const destination = page.locator(`[data-course-group="${destinationId}"]`)
  const destinationGroup = destination.locator('..')
  await source.click()
  const grip = source.locator('..').getByRole('button', {
    name: `${mobile ? 'اسحب الطالب' : 'Drag student'}: Synthetic Student`,
  })
  const preview = page.locator('.course-group-overlay')
  await expect(grip).toBeVisible()
  await destination.scrollIntoViewIfNeeded()
  await expect(destinationGroup).not.toHaveAttribute('open')
  const handle = await grip.boundingBox()
  const header = await destination.boundingBox()
  if (!handle || !header) throw new Error('Missing course group drag controls')
  expect(handle.width).toBeGreaterThanOrEqual(44)
  expect(handle.height).toBeGreaterThanOrEqual(44)
  const start = { x: handle.x + handle.width / 2, y: handle.y + handle.height / 2 }
  const end = { x: header.x + header.width / 2, y: header.y + header.height / 2 }
  const outside = { ...end, y: header.y + header.height + 4 }
  const touch = mobile ? await page.context().newCDPSession(page) : null

  async function drag(action: 'cancel' | 'outside' | 'drop') {
    if (touch) {
      await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [start] })
    } else {
      await page.mouse.move(start.x, start.y)
      await page.mouse.down()
      await page.mouse.move(start.x, start.y + 12)
    }
    await expect(preview).toHaveText('Synthetic Student')
    const initial = await preview.boundingBox()
    const point = action === 'outside' ? outside : end
    if (touch) {
      await touch.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [point] })
    } else {
      await page.mouse.move(point.x, point.y, { steps: 8 })
    }
    if (action === 'outside') await expect(destination).not.toHaveAttribute('data-drop-target')
    else await expect(destination).toHaveAttribute('data-drop-target', 'true')
    const moved = await preview.boundingBox()
    if (!initial || !moved) throw new Error('Missing course group drag preview')
    expect(Math.abs(moved.y - initial.y)).toBeGreaterThan(12)
    if (touch) {
      await touch.send('Input.dispatchTouchEvent', {
        type: action === 'cancel' ? 'touchCancel' : 'touchEnd',
        touchPoints: [],
      })
    } else {
      if (action === 'cancel') await page.keyboard.press('Escape')
      await page.mouse.up()
    }
    await expect(preview).toBeHidden()
  }

  await drag('cancel')
  await drag('outside')
  expect(assignments).toEqual([])
  const deliverRetry = failNextAssignment()
  await drag('drop')
  await touch?.detach()
  try {
    await expect(destination).toContainText('(2)')
    await expect(grip).toBeHidden()
    await expect.poll(() => assignments.length).toBe(2)
    expect(enrollments[0]).toEqual(original)
  } finally {
    deliverRetry()
  }
  await expect.poll(() => enrollments[0].teacherId).toBe(destinationId)
  await expect(destination).toContainText('(2)')
  await expect(source).toHaveCount(0)
  await expect(grip).toBeHidden()
  const assignment = { kind: 'group', courseId: courseA, ids: [enrollA], teacherId: destinationId }
  expect(assignments).toEqual([assignment, assignment])
  expect(enrollments[0]).toEqual({
    ...original,
    teacherId: destinationId,
    teacherName: 'Destination Teacher',
  })
  expect(enrollments[1]).toEqual(otherCourse)
  await page.reload()
  await destination.click()
  await expect(destinationGroup.getByText('Synthetic Student', { exact: true })).toBeVisible()
})

test('course drag scrolls to a populated teacher below the phone viewport', async ({
  page,
}, testInfo) => {
  test.skip(testInfo.project.name !== 'mobile', 'Uses Chromium touch input on a phone')
  const { addTeacher, assignments, board, enrollments } = await setupCourses(page)
  Object.assign(enrollments[0], { teacherId, teacherName: 'Admin' })
  const destinationId = '10000000-0000-4000-8000-000000000022'
  for (let index = 10; index <= 22; index++) {
    const groupTeacherId = `10000000-0000-4000-8000-0000000000${index}`
    const groupStudentId = `20000000-0000-4000-8000-0000000000${index}`
    const teacherName = `Teacher ${index}`
    addTeacher({ teacherId: groupTeacherId, name: teacherName, active: true })
    board.students.push({
      ...board.students[0],
      studentId: groupStudentId,
      name: `Member ${index}`,
    })
    enrollments.push({
      ...enrollments[0],
      id: `40000000-0000-4000-8000-0000000000${index}`,
      studentId: groupStudentId,
      teacherId: groupTeacherId,
      teacherName,
    })
  }
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto(`/?page=app&view=courses&course=${courseA}&courseView=group-assignments`)
  await page.locator(`[data-course-group="${teacherId}"]`).click()
  const grip = page.getByRole('button', { name: 'Drag student: Synthetic Student' })
  await grip.scrollIntoViewIfNeeded()
  const handle = await grip.boundingBox()
  const target = page.locator(`[data-course-group="${destinationId}"]`)
  const offscreen = await target.boundingBox()
  if (!handle || !offscreen) throw new Error('Missing drag controls')
  expect(offscreen.y).toBeGreaterThan(844)
  const touch = await page.context().newCDPSession(page)
  const x = handle.x + handle.width / 2
  const y = handle.y + handle.height / 2
  await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] })
  const overlay = page.locator('.course-group-overlay')
  await expect(overlay).toHaveText('Synthetic Student')
  for (const py of [y + 25, 520, 630, 725, 748]) {
    await touch.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x, y: py }] })
    await expect(overlay).toBeVisible()
  }
  // Edge scrolling can continue after the header first becomes visible.
  let previousY = offscreen.y
  await expect
    .poll(
      async () => {
        const current = await target.boundingBox()
        if (!current) return false
        const settled = current.y === previousY && current.y < 735
        previousY = current.y
        return settled
      },
      { timeout: 6000, intervals: [100] },
    )
    .toBe(true)
  const box = await target.boundingBox()
  if (!box) throw new Error('Missing scrolled drop target')
  await touch.send('Input.dispatchTouchEvent', {
    type: 'touchMove',
    touchPoints: [{ x: box.x + box.width / 2, y: box.y + box.height / 2 }],
  })
  await expect(target).toHaveAttribute('data-drop-target', 'true')
  await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
  await expect(target).toContainText('(2)')
  await expect
    .poll(() => assignments)
    .toEqual([{ kind: 'group', courseId: courseA, ids: [enrollA], teacherId: destinationId }])
  expect(enrollments[0].teacherId).toBe(destinationId)
  await touch.detach()
})

test('course roster modes focus the table and save a group across searches', async ({
  page,
}, testInfo) => {
  const { board, enrollments, groupChanges, failNextAssignment, holdNextAssignment, savedToast } =
    await setupCourses(page)
  const secondId = '40000000-0000-4000-8000-000000000003'
  enrollments.push({
    ...enrollments[0],
    id: secondId,
    studentId: secondStudentId,
    level: 'Individual B',
  })
  Object.assign(enrollments[0], { practical: 0, theory: 92, notes: 'Private feedback' })
  await page.goto(`/?page=app&view=courses&courseView=students&course=${courseA}`)
  const view = page.getByRole('combobox', { name: 'Student view' })
  const level = page.getByRole('row').filter({ hasText: 'Synthetic' }).locator('.table-pill')
  const receipt = page.getByLabel('Folder received: Synthetic Student')
  const groups = page.getByRole('combobox', { name: 'Course group for selected students' })
  const apply = page.getByRole('button', { name: 'Apply to selected' })
  const search = page.getByRole('searchbox', { name: 'Find a student' })

  await expect(view).toHaveValue('all')
  await expect(level).toHaveCount(0)
  await expect(page.locator('th').filter({ hasText: /^Roster group$/ })).toHaveCount(0)
  await expect(page.locator('th').filter({ hasText: /^Roster level$/ })).toHaveCount(0)
  await expect(page.getByLabel('Course level: Synthetic Student')).toHaveCount(0)
  await expect(page.getByRole('columnheader', { name: 'Actions' })).toHaveCount(0)
  await view.selectOption('books')
  await expect(page.locator('th').filter({ hasText: /^Roster group$/ })).toHaveCount(0)
  await receipt.click()
  await expect(savedToast).toHaveText('Saved')
  await page.reload()
  await expect(view).toHaveValue('books')
  await expect(receipt).toBeChecked()

  await view.selectOption('groups')
  await expect(receipt).toHaveCount(0)
  const selectStudent = page.getByRole('checkbox', { name: 'Select: Synthetic Student' })
  await expect(selectStudent.locator('..')).toHaveCSS('flex-direction', 'row')
  expect((await selectStudent.locator('..').boundingBox())?.height).toBeGreaterThanOrEqual(44)
  await selectStudent.check()
  await search.fill('New')
  await expect(page.getByRole('checkbox', { name: 'Select: Synthetic Student' })).toHaveCount(0)
  await page.getByRole('button', { name: 'Select visible' }).click()
  await expect(page.getByText('Selected: 2', { exact: true })).toBeVisible()
  await expect(apply).toBeDisabled()
  await groups.selectOption({ label: 'Meadow' })
  const deliverBulkRetry = failNextAssignment()
  await apply.click()
  try {
    await expect(page.getByLabel('Course group: New Student')).toHaveValue(groupA)
    await expect.poll(() => groupChanges.length).toBe(2)
    expect(groupChanges[0]).toEqual(groupChanges[1])
    expect(enrollments.map((entry) => entry.teacherId)).toEqual([null, null, null])
  } finally {
    deliverBulkRetry()
  }
  await expect.poll(() => enrollments[0].groupId).toBe(groupA)
  await expect(savedToast).toHaveText('Saved')
  expect(groupChanges.at(-1)).toMatchObject({
    courseId: courseA,
    studentIds: expect.arrayContaining([studentId, secondStudentId]),
    groupId: groupA,
  })
  expect(enrollments.map((entry) => entry.level)).toEqual(['', 'Advanced', 'Individual B'])

  await search.fill('')
  await page.reload()
  await expect(view).toHaveValue('groups')
  await expect(level).toHaveCount(0)
  expect(enrollments[0]).toMatchObject({
    groupId: groupA,
    practical: 0,
    theory: 92,
    notes: 'Private feedback',
    folderReceivedOn: '2026-11-28',
    level: '',
  })
  expect(enrollments[1]).toMatchObject({ level: 'Advanced', teacherId: null })

  const group = page.getByLabel('Course group: Synthetic Student')
  const deliverSingleRetry = failNextAssignment()
  await group.selectOption('')
  try {
    await expect(group).toHaveValue('')
    await expect.poll(() => groupChanges.length).toBe(4)
    expect(groupChanges[2]).toEqual(groupChanges[3])
    expect(enrollments[0].groupId).toBe(groupA)
  } finally {
    deliverSingleRetry()
  }
  await expect.poll(() => enrollments[0].groupId).toBeNull()

  const release = holdNextAssignment()
  try {
    await group.selectOption(groupA)
    await expect.poll(() => groupChanges.at(-1)?.groupId).toBe(groupA)
    await expect(group).toBeDisabled()
  } finally {
    release()
  }
  await expect(group).toHaveValue(groupA)
  await group.selectOption('')
  await expect.poll(() => groupChanges.at(-1)?.groupId).toBeNull()
  await expect(savedToast).toHaveText('Saved')
  await page.reload()
  await expect(group).toHaveValue('')
  await expect(level).toHaveCount(0)

  Object.assign(board.students[1], {
    firstName: 'LongSyntheticGivenName',
    lastName: 'اسم عائلة طويل للاختبار',
    name: 'LongSyntheticGivenName اسم عائلة طويل للاختبار',
  })
  await page.reload()

  for (const language of ['en', 'ar']) {
    const ar = language === 'ar'
    if (ar) await clickAccountAction(page, 'العربية')
    const addStudent = page.getByRole('button', {
      name: ar ? 'إضافة طالب جديد إلى هذه الدورة' : 'Add new student to this course',
      exact: true,
    })
    const studentSearch = page.getByRole('searchbox', {
      name: ar ? 'البحث عن طالب' : 'Find a student',
    })
    await expect(addStudent).toHaveText('')
    await expect(addStudent.locator('svg')).toBeVisible()
    await expect(addStudent).toBeEnabled()
    for (const width of testInfo.project.name === 'mobile' ? [320, 390, 430, 800] : [1440]) {
      await page.setViewportSize({ width, height: width === 800 ? 360 : 844 })
      await expect
        .poll(async () => {
          const [addBox, searchBox] = await Promise.all([
            addStudent.boundingBox(),
            studentSearch.boundingBox(),
          ])
          if (!addBox || !searchBox) return null
          const gap = ar
            ? searchBox.x - addBox.x - addBox.width
            : addBox.x - searchBox.x - searchBox.width
          return [
            addBox.width,
            addBox.height,
            Math.round(gap * 100) / 100,
            Math.round((addBox.y + addBox.height - searchBox.y - searchBox.height) * 100) / 100,
          ]
        })
        .toEqual([44, 44, 8, 0])
      for (const mode of ['all', 'groups', 'books']) {
        await page
          .locator('select')
          .filter({ has: page.locator('option[value="groups"]') })
          .selectOption(mode)
        const table = page.locator('.course-students-table')
        await expect(table).toBeVisible()
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
          true,
        )
        const { scrollWidth, clientWidth } = await table.locator('..').evaluate((element) => ({
          scrollWidth: element.scrollWidth,
          clientWidth: element.clientWidth,
        }))
        expect(scrollWidth, `${language} ${width} ${mode}`).toBeLessThanOrEqual(clientWidth + 1)
        const firstRowFields = 2
        for (const row of await table.locator('tbody tr').all()) {
          if (width !== 1440 && mode === 'all') {
            const expand = row.locator('.membership-expand')
            const materials = row.getByRole('checkbox')
            await expect(materials).toHaveCount(0)
            await expect(row.getByRole('switch')).toBeVisible()
            await expand.click()
            await expect(materials).toHaveCount(2)
            await expect(row.locator('.course-student-group')).toBeVisible()
            expect(await row.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true)
            await expand.click()
            await expect(materials).toHaveCount(0)
            continue
          }
          const fields = await row.locator('td').evaluateAll((cells) =>
            cells.map((cell) => {
              const rect = cell.getBoundingClientRect()
              return {
                top: rect.top,
                center: rect.top + rect.height / 2,
                fits: cell.scrollWidth <= cell.clientWidth,
              }
            }),
          )
          const tops = fields.map((field) => field.top)
          if (width === 1440) {
            expect(new Set(tops).size).toBe(1)
          } else {
            const identityBottom = Math.max(...tops.slice(0, firstRowFields))
            expect(tops.slice(firstRowFields).every((top) => top > identityBottom)).toBe(true)
            if (mode === 'groups') {
              expect(Math.abs(fields[3].center - fields[2].center)).toBeLessThanOrEqual(2)
            } else {
              expect(new Set(tops.slice(2)).size).toBe(1)
            }
            expect(fields.every((field) => field.fits)).toBe(true)
          }
        }
        if (width === 320 || width === 800 || width === 1440)
          await page.screenshot({
            path: `.artifacts/verification/course-student-${mode}-${width}-${language}.png`,
          })
      }
    }
  }
})

test('attendance and withdrawal preserve course history through closing and reopening', async ({
  page,
}, testInfo) => {
  const { events, enrollments } = await setupCourses(page)
  enrollments[1].teacherId = teacherId
  enrollments[1].teacherName = 'Admin'
  await page.goto('/?page=app')
  await mkdir('.artifacts/verification', { recursive: true })
  await page.getByRole('button', { name: 'Attendance', exact: true }).click()
  await makeCurrent(page, 'Course A')
  const date = await page.getByLabel('Session date').inputValue()
  events.push({
    id: '50000000-0000-4000-8000-000000000001',
    actor: 'Admin',
    clientTime: new Date().toISOString(),
    receivedAt: '',
    payload: { kind: 'attendance', studentId, enrollmentId: enrollA, date, status: 'late' },
  })
  await page.reload()
  await expect(
    page.getByLabel('Attendance for Synthetic Student').getByRole('button', { pressed: true }),
  ).toHaveAccessibleName('present')
  const historyHeading = page.getByRole('heading', { name: 'History & corrections' })
  await expect(page.locator('.workspace-rail nav').getByText(/History/)).toHaveCount(0)
  await clickAccountAction(page, 'Settings')
  const historySection = page
    .getByRole('main')
    .getByRole('link', { name: 'History & corrections', exact: true })
  await historySection.click()
  await expect(historyHeading).toBeVisible()
  await expect(page).toHaveURL(/view=history/)
  await expect(page).toHaveURL(new RegExp(`course=${courseA}`))
  await page.reload()
  await expect(historyHeading).toBeVisible()
  await expect(page.getByRole('button', { name: 'Back to settings' })).toBeVisible()
  await page.goBack()
  await expect(page).toHaveURL(/settingsSection=hub/)
  await expect(page.getByRole('heading', { name: 'Settings', exact: true })).toBeVisible()
  await page.goForward()
  const legacyRecord = page.locator('li').filter({ hasText: 'Synthetic Student' })
  await expect(legacyRecord).toContainText('present')
  await clickRecordAction(legacyRecord, 'Record details')
  await expect(legacyRecord.locator('pre')).toContainText('"status": "late"')
  await clickRecordAction(legacyRecord, 'Record details')
  await expect(legacyRecord.locator('pre')).toBeHidden()
  await page.getByRole('button', { name: 'Attendance', exact: true }).click()
  await makeCurrent(page, 'Course B')
  await expect(
    page
      .getByRole('region', { name: 'Attendance list' })
      .getByRole('row')
      .filter({ hasText: 'Synthetic Student' })
      .locator('td[data-label="Teacher"]'),
  ).toHaveText('Admin')
  await page
    .getByLabel('Attendance for Synthetic Student')
    .getByRole('button', { name: 'present', exact: true })
    .click()
  await expect.poll(() => events.length).toBe(2)
  await makeCurrent(page, 'Course A')
  await expect(
    page.getByLabel('Attendance for Synthetic Student').getByRole('button', { pressed: true }),
  ).toHaveAccessibleName('present')
  await openCourseSettings(page)
  const courseRow = page.getByRole('row').filter({ hasText: 'Course A' })
  await clickRecordAction(courseRow, 'Close course')
  await expect(courseRow).toContainText('Closed')
  await clickAccountAction(page, 'العربية')
  await expect(courseRow).toContainText('مغلقة')
  if (testInfo.project.name === 'chromium') {
    await expect(recordActions(courseRow)).toHaveCount(0)
    await expect(courseRow.getByRole('button', { name: 'إعادة فتح الدورة' })).toHaveAttribute(
      'title',
      'إعادة فتح الدورة',
    )
  } else {
    await recordActions(courseRow).click()
  }
  await expect(courseRow.getByRole('button', { name: 'إعادة فتح الدورة' })).toBeVisible()
  await page.keyboard.press('Escape')
  await page.screenshot({
    path: `.artifacts/verification/closed-course-${testInfo.project.name}-ar.png`,
    fullPage: true,
  })
  await clickAccountAction(page, 'English')
  await page.reload()
  await expect(courseRow).toContainText('Closed')
  await clickRecordAction(courseRow, 'History')
  await expect(page).toHaveURL(/courseView=history/)
  await expect(page.getByRole('status').filter({ hasText: 'This course is closed' })).toBeVisible()
  await expect(page).toHaveURL(new RegExp(`course=${courseA}`))
  await expect(
    page.locator('li').filter({ hasText: 'Synthetic Student' }).filter({ hasText: 'present' }),
  ).toBeVisible()
  await page.getByRole('button', { name: 'Attendance', exact: true }).click()
  await expect(page.getByLabel('Attendance for Synthetic Student')).toHaveCount(0)
  await openCourseSettings(page)
  await clickRecordAction(courseRow, 'Reopen course')
  await expect(courseRow).toContainText('Open')
  await page.getByRole('button', { name: 'Attendance', exact: true }).click()
  await makeCurrent(page, 'Course A')
  await expect(page.getByLabel('Attendance for Synthetic Student')).toBeVisible()
  await openCourseSettings(page)
  await clickRecordAction(courseRow, 'Manage students')
  await page.getByRole('switch', { name: 'Enrolled: Synthetic Student' }).click()
  await expect.poll(() => enrollments[0].active).toBe(false)
  await clickAccountAction(page, 'Settings')
  await page.getByRole('link', { name: 'History & corrections', exact: true }).click()
  const presentRecord = page
    .locator('li')
    .filter({ hasText: 'Synthetic Student' })
    .filter({ hasText: 'present' })
  await expect(presentRecord).toBeVisible()
  await clickRecordAction(presentRecord, 'Undo')
  await page.getByLabel('Reason').fill('Correct historical attendance')
  await page.getByRole('button', { name: 'Append correction' }).click()
  await expect(presentRecord).toContainText('Undone')
  await expect
    .poll(() => events.at(-1))
    .toMatchObject({
      payload: { kind: 'reversal', targetId: '50000000-0000-4000-8000-000000000001' },
    })
  await page.getByRole('button', { name: 'Attendance', exact: true }).click()
  await expect(page.getByLabel('Attendance for Synthetic Student')).toHaveCount(0)
  if (testInfo.project.name === 'mobile') {
    for (const width of [320, 390, 430]) {
      await page.setViewportSize({ width, height: 844 })
      const navigation = page.locator('.workspace-rail nav')
      const buttons = await navigation.locator('button').evaluateAll((elements) =>
        elements.map((element) => {
          const bounds = element.getBoundingClientRect()
          return { top: bounds.top, width: bounds.width }
        }),
      )
      expect(new Set(buttons.map((button) => button.top)).size).toBe(1)
      expect(buttons.every((button) => button.width >= 44)).toBe(true)
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
      ).toBe(true)
    }
  }
  await page.screenshot({
    path: `.artifacts/verification/courses-${testInfo.project.name}-ar.png`,
    fullPage: true,
  })
})

test('administrator no-course Students includes the complete inactive register', async ({
  page,
}, testInfo) => {
  const teacher = {
    role: 'administrator',
    id: teacherId,
    name: 'Synthetic Admin',
    canRead: true,
    canWrite: true,
    expiresAt: null,
  }
  const students = [
    {
      kind: 'student',
      studentId,
      name: 'Current Student',
      group: 'Legacy Current',
      groupName: 'Current',
      active: true,
    },
    {
      kind: 'student',
      studentId: secondStudentId,
      name: 'Historical Student',
      group: 'Legacy History',
      groupName: 'History',
      active: false,
    },
    {
      kind: 'student',
      studentId: '20000000-0000-4000-8000-000000000003',
      name: 'Unassigned Historical',
      group: '',
      active: false,
    },
  ]
  const courses = [
    { id: courseA, name: 'Synthetic Course', open: true },
    { id: courseB, name: 'Closed Course', open: false },
    { id: '30000000-0000-4000-8000-000000000003', name: 'دورة الشتاء', open: true },
    { id: '30000000-0000-4000-8000-000000000004', name: 'دورة الصيف', open: true },
    { id: '30000000-0000-4000-8000-000000000005', name: 'Withdrawn Course', open: true },
  ]
  const enrollments: input<typeof enrollmentSchema>[] = [
    {
      id: enrollA,
      courseId: courseA,
      studentId,
      level: 'Course level',
      active: true,
      practical: null,
      theory: null,
      gradeDecisions: [],
    },
  ]
  for (const [index, course] of courses.entries()) {
    enrollments.push({
      id: `40000000-0000-4000-8000-00000000001${index}`,
      courseId: course.id,
      studentId: secondStudentId,
      level: 'Historical level',
      active: index < 4,
      practical: index === 0 ? 0 : null,
      theory: index === 0 ? 90 : null,
      gradeDecisions:
        index === 1
          ? [
              {
                requestId: '60000000-0000-4000-8000-000000000001',
                result: 'pass',
                note: 'Synthetic decision',
                actor: 'admin',
                at: '2026-01-01T00:00:00.000Z',
              },
            ]
          : [],
    })
  }
  const historyEvents = [
    {
      id: '50000000-0000-4000-8000-000000000011',
      actor: 'Admin',
      clientTime: '2026-01-01T00:00:00.000Z',
      receivedAt: '',
      payload: {
        kind: 'attendance',
        studentId: secondStudentId,
        enrollmentId: '40000000-0000-4000-8000-000000000010',
        date: '2026-01-01',
        status: 'late',
      },
    },
    {
      id: '50000000-0000-4000-8000-000000000012',
      actor: 'Admin',
      clientTime: '2026-01-02T00:00:00.000Z',
      receivedAt: '',
      payload: {
        kind: 'attendance',
        studentId: secondStudentId,
        enrollmentId: '40000000-0000-4000-8000-000000000011',
        date: '2026-01-02',
        status: 'absent',
      },
    },
    {
      id: '50000000-0000-4000-8000-000000000013',
      actor: 'Admin',
      clientTime: '2026-01-03T00:00:00.000Z',
      receivedAt: '',
      payload: {
        kind: 'attendance',
        studentId: secondStudentId,
        date: '2026-01-01',
        status: 'excused',
      },
    },
    {
      id: '50000000-0000-4000-8000-000000000014',
      actor: 'Admin',
      clientTime: '2026-01-04T00:00:00.000Z',
      receivedAt: '',
      payload: {
        kind: 'reversal',
        targetId: '50000000-0000-4000-8000-000000000012',
        reason: 'Correction',
      },
    },
  ]
  await page.route('**/api/auth/**', (route) =>
    route.fulfill({
      json: {
        user: { id: teacherId, name: teacher.name, email: 'synthetic@example.test' },
        session: {
          id: 'synthetic',
          userId: teacherId,
          expiresAt: new Date(Date.now() + 3600000).toISOString(),
        },
      },
    }),
  )
  await page.route('**/api/**', (route) =>
    new URL(route.request().url()).pathname.startsWith('/api/auth/')
      ? route.fallback()
      : route.fulfill({
          json:
            new URL(route.request().url()).pathname === '/api/me'
              ? { account: teacher }
              : new URL(route.request().url()).pathname === '/api/admin'
                ? { accounts: [], teachers: [], students: [] }
                : { teacher, students, courses, enrollments, events: historyEvents },
        }),
  )
  await page.goto('/?page=app&tab=roster')
  const rows = page.locator('.roster-table tbody tr'),
    count = page.locator('.roster-count strong')
  const status = page.getByRole('combobox', { name: 'Student status' })
  await expect(status).toHaveValue('active')
  await expect(rows).toHaveCount(1)
  await expect(count).toHaveText('1')
  await expect(page.getByRole('columnheader', { name: 'Status' })).toHaveCount(0)
  await status.selectOption('inactive')
  await expect(rows).toHaveCount(2)
  await expect(count).toHaveText('2')
  await expect(page.locator('td[data-label="Status"]')).toHaveCount(0)
  await status.selectOption('all')
  await expect(rows).toHaveCount(3)
  await expect(page.locator('td[data-label="Status"]')).toHaveCount(3)
  await expect(page.locator('.workspace-course-name')).toHaveText('All students')
  await page.locator('.workspace-course-switcher summary').click()
  await expect(
    page
      .locator('.workspace-course-menu')
      .getByRole('button', { name: 'All students', exact: true }),
  ).toBeVisible()
  await page.locator('.workspace-course-switcher summary').click()
  const historical = rows.filter({ hasText: 'Historical Student' })
  const unassigned = rows.filter({ hasText: 'Unassigned Historical' })
  const activeCourseNames = courses.slice(0, 4).map(({ name }) => name)
  await expect(unassigned.locator('td[data-label="Courses"]')).toHaveText('None')
  await expect(unassigned.locator('td[data-label="Attendance"]')).toHaveText('Not recorded')
  await expect(historical.locator('td[data-label="Attendance"]')).toContainText('50.0%')
  await expect(historical.locator('td[data-label="Attendance"]')).toContainText(
    'Recorded sessions: 2',
  )
  await historical.getByRole('button', { name: 'Open student' }).click()
  const detail = page.locator('.student-details')
  await expect(detail.getByText('Not provided')).toBeVisible()
  await expect(
    detail.getByText('Recorded sessions', { exact: true }).locator('..').locator('dd'),
  ).toHaveText('2')
  await expect(
    detail.locator('.student-detail-totals').getByText('50.0%', { exact: true }),
  ).toBeVisible()
  await expect(detail.getByRole('button', { name: 'Take attendance' })).toHaveCount(0)
  const results = detail.locator('.student-course-results')
  const firstResult = results.locator('tbody tr').filter({ hasText: 'Synthetic Course' })
  await expect(firstResult.locator('td[data-label="Attendance rate"]')).toHaveText('100.0%')
  const closedResult = results.locator('tbody tr').filter({ hasText: 'Closed Course' })
  await expect(closedResult).toContainText('Closed')
  await expect(closedResult.locator('td[data-label="Attendance rate"]')).toHaveText('—')
  await expect(results.locator('tbody tr').filter({ hasText: 'Withdrawn Course' })).toContainText(
    'Withdrawn',
  )
  const history = detail.locator('details')
  await expect(history).not.toHaveAttribute('open', '')
  await history.locator('summary').click()
  const calendar = detail.getByRole('region', { name: 'Attendance history' })
  const recordedDays = calendar.getByRole('table').getByRole('button')
  await expect(recordedDays).toHaveCount(1)
  await expect(recordedDays).toHaveAccessibleName(/present/i)
  await expect(recordedDays).toHaveAccessibleName(/excused/i)
  await expect(calendar.getByText('Synthetic Course', { exact: true })).toBeVisible()
  await expect(calendar.getByText('No course', { exact: true })).toBeVisible()
  await page.reload()
  await expect(
    detail.locator('.student-detail-totals').getByText('50.0%', { exact: true }),
  ).toBeVisible()
  await selectCourse(page, 'Synthetic Course')
  await expect(
    detail.getByText('Recorded sessions', { exact: true }).locator('..').locator('dd'),
  ).toHaveText('1')
  await expect(
    detail.locator('.student-detail-totals').getByText('100.0%', { exact: true }),
  ).toBeVisible()
  await expect(history).toHaveAttribute('open', '')
  await page.goBack()
  await expect(historical).toBeVisible()
  const registerUrl = page.url()
  await page.goto(`/?page=app&view=student&tab=roster&student=${secondStudentId}&course=${courseB}`)
  await expect(history.locator('summary')).toBeVisible()
  await expect(history).not.toHaveAttribute('open', '')
  await page.goBack()
  await page.goto('/?page=app&view=student&tab=roster&student=20000000-0000-4000-8000-000000000099')
  await expect(page.getByText('Student unavailable')).toBeVisible()
  await expect(page.locator('.student-details')).toHaveCount(0)
  await page.goBack()
  await expect(page).toHaveURL(/tab=roster/)
  await page.goto(registerUrl)
  await unassigned.getByRole('button', { name: 'Open student' }).click()
  await page.locator('.student-details details summary').click()
  await expect(page.locator('.student-details').getByText('No attendance records')).toBeVisible()
  await page.goBack()

  if (testInfo.project.name === 'chromium') {
    await expectCourseBadgeLayout(historical)
    for (const name of activeCourseNames)
      await expect(
        historical.locator('.roster-courses-desktop').getByText(name, { exact: true }),
      ).toBeVisible()
    await expect(historical).not.toContainText('Withdrawn Course')
    await testInfo.attach('roster-desktop-en', {
      body: await page.screenshot(),
      contentType: 'image/png',
    })
  }
  for (const width of [320, 390, 430]) {
    await page.setViewportSize({ width, height: 844 })
    const disclosure = historical.locator('.roster-courses-mobile')
    if (!(await disclosure.evaluate((element) => element.hasAttribute('open'))))
      await disclosure.locator('summary').click()
    for (const name of activeCourseNames)
      await expect(disclosure.getByText(name, { exact: true })).toBeVisible()
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  }
  await expect(count).toHaveText('3')
  await expect(page.getByRole('img', { name: 'Inactive', exact: true })).toHaveCount(2)
  await page.getByLabel('Find a student').fill('Historical')
  await expect(rows).toHaveCount(2)
  await page.getByLabel('Find a student').fill('')
  await page.getByRole('combobox', { name: 'Group', exact: true }).selectOption('History')
  await expect(rows).toHaveCount(1)
  await page.getByRole('combobox', { name: 'Group', exact: true }).selectOption('')
  await page.reload()
  await expect(rows).toHaveCount(3)
  await selectCourse(page, 'Synthetic Course')
  await expect(rows).toHaveCount(1)
  await expect(count).toHaveText('1')
  await page.getByRole('button', { name: 'Attendance', exact: true }).click()
  await expect(page.getByLabel('Attendance for Historical Student')).toHaveCount(0)
  await page.getByRole('button', { name: 'Students', exact: true }).click()
  await selectCourse(page, 'All students')
  await expect(rows).toHaveCount(3)
  await page.getByRole('button', { name: 'Dashboard', exact: true }).click()
  await expect(page.locator('.workspace-count strong')).toHaveText('1')
  await expect(count).toHaveCount(0)
  await page.getByRole('button', { name: 'Students', exact: true }).click()
  await selectCourse(page, 'All students')
  await expect(rows).toHaveCount(3)
  await clickAccountAction(page, 'العربية')
  await expect(
    page.locator('thead th > button.table-sort, thead th:not(:has(button.table-sort))'),
  ).toHaveText([
    'الاسم الأول',
    'اسم العائلة',
    'رقم الهاتف',
    'الحضور',
    'اسم المجموعة',
    'الدورات',
    'الحالة',
    'الإجراءات',
  ])
  await historical.getByRole('button', { name: 'فتح الطالب' }).click()
  await expect(page.getByRole('heading', { name: 'معلومات الطالب' })).toBeVisible()
  await expect(page.locator('.student-details').getByText('غير متوفر')).toBeVisible()
  for (const width of [320, 390, 430]) {
    await page.setViewportSize({ width, height: 844 })
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  }
  await page.goBack()
  await expect(page.getByRole('img', { name: 'غير نشط', exact: true })).toHaveCount(2)
  if (testInfo.project.name === 'chromium') {
    await expectCourseBadgeLayout(historical)
    await testInfo.attach('roster-desktop-ar', {
      body: await page.screenshot(),
      contentType: 'image/png',
    })
  }
  for (const width of [320, 390, 430]) {
    await page.setViewportSize({ width, height: 844 })
    const disclosure = historical.locator('.roster-courses-mobile')
    if (!(await disclosure.evaluate((element) => element.hasAttribute('open'))))
      await disclosure.locator('summary').click()
    for (const name of activeCourseNames)
      await expect(disclosure.getByText(name, { exact: true })).toBeVisible()
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  }
  await mkdir('.artifacts/verification', { recursive: true })
  await page.screenshot({
    path: `.artifacts/verification/full-register-${testInfo.project.name}-ar.png`,
    fullPage: false,
  })
  await expect(page.locator('.workspace-rail nav').getByText('السجل')).toHaveCount(0)
  await clickAccountAction(page, 'الإعدادات')
  await page.getByRole('link', { name: 'السجل والتصحيحات' }).click()
  await expect(page.getByRole('heading', { name: 'السجل والتصحيحات' })).toBeVisible()
  await page.getByRole('searchbox', { name: 'ابحث عن طالب' }).fill('Historical Student')
  await expect(page.locator('li').filter({ hasText: 'Historical Student' })).toContainText(
    '2026-01-03',
  )
  await clickRecordAction(page.locator('li').filter({ hasText: 'Historical Student' }), 'تراجع')
  await expect(page.getByLabel('السبب', { exact: true })).toBeVisible()
  await selectCourse(page, 'Closed Course')
  await expect(page.getByLabel('السبب', { exact: true })).toHaveCount(0)
  await expect(page.locator('li').filter({ hasText: 'Historical Student' })).toContainText(
    '2026-01-02',
  )
  await expect(page.getByText('2026-01-03', { exact: false })).toHaveCount(0)
  for (const width of [320, 390, 430]) {
    await page.setViewportSize({ width, height: 844 })
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  }
  await page.screenshot({
    path: `.artifacts/verification/history-settings-${testInfo.project.name}-ar.png`,
  })
  await page.getByRole('button', { name: 'العودة إلى الإعدادات', exact: true }).click()
  await page.getByRole('link', { name: 'الطلاب', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'الطلاب', exact: true })).toBeVisible()
  await page.goto(`/?page=app&tab=history&course=${courseB}`)
  await expect(page.getByRole('heading', { name: 'السجل والتصحيحات' })).toBeVisible()
  await expect(page).toHaveURL(/view=history/)
  await expect(page).toHaveURL(new RegExp(`course=${courseB}`))
})

test('membership switch shows pending changes and retries safely', async ({ page }, testInfo) => {
  const { assignments, enrollments, failNextAssignment, holdNextNotebook } =
    await setupCourses(page)
  const mobile = testInfo.project.name === 'mobile'
  if (mobile)
    await page.addInitScript(() => localStorage.setItem('halaqa-language-preference', 'ar'))
  const captured = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  let writes = 0
  const assignmentEdits: { time: string | undefined; id: string | undefined }[] = []
  page.on('request', (request) => {
    if (new URL(request.url()).pathname === '/api/admin/enrollments/assignment') {
      const headers = request.headers()
      assignmentEdits.push({ time: headers['x-edit-time'], id: headers['x-edit-id'] })
    }
  })
  await page.route('**/api/admin/enrollments/membership', async (route) => {
    writes += 1
    captured.resolve()
    await release.promise
    await route.fallback()
  })
  await page.goto(`/?page=app&view=courses&courseView=students&course=${courseA}`)
  const membership = page.getByRole('switch', {
    name: `${mobile ? 'مسجل' : 'Enrolled'}: New Student`,
  })
  const activate = () => (mobile ? membership.tap() : membership.click())
  try {
    await activate()
    await captured.promise
    await expect(membership).toBeChecked()
    await expect(membership).toBeDisabled()
    const box = await membership.boundingBox()
    if (!box) throw new Error('Membership switch is not visible')
    const x = box.x + box.width / 2
    const y = box.y + box.height / 2
    if (mobile) await page.touchscreen.tap(x, y)
    else await page.mouse.click(x, y)
    expect(writes).toBe(1)
    const refresh = holdNextNotebook()
    try {
      release.resolve()
      await refresh.captured
      await expect(membership).toBeChecked()
      await expect(membership).toBeEnabled()
    } finally {
      refresh.release()
    }
  } finally {
    release.resolve()
  }
  await expect(membership).toBeEnabled()
  const id = enrollments.find(
    (entry) => entry.studentId === secondStudentId && entry.courseId === courseA,
  )?.id
  expect(id).toBeTruthy()
  await activate()
  await expect(membership).not.toBeChecked()
  await expect(membership).toBeEnabled()
  const releaseRetry = failNextAssignment()
  await activate()
  try {
    await expect(membership).toBeChecked()
    await expect(membership).toBeEnabled()
    await expect.poll(() => assignments.length).toBe(3)
    expect(enrollments.find((entry) => entry.id === id)?.active).toBe(false)
  } finally {
    releaseRetry()
  }
  await expect.poll(() => enrollments.find((entry) => entry.id === id)?.active).toBe(true)
  await expect(membership).toBeChecked()
  expect(writes).toBe(1)
  expect(assignments.map((item) => item.kind === 'edit' && [item.id, item.active])).toEqual([
    [id, false],
    [id, true],
    [id, true],
  ])
  expect(assignmentEdits).toHaveLength(3)
  expect(assignmentEdits[1].time).toMatch(/^\d{4}-\d{2}-\d{2}T.*Z$/)
  expect(assignmentEdits[1].id).toBeTruthy()
  expect(assignmentEdits[1].id).not.toBe(assignmentEdits[0].id)
  expect(assignmentEdits[2]).toEqual(assignmentEdits[1])
})

test('automatic enrollment settings and provisional membership', async ({ page }, testInfo) => {
  const { enrollments } = await setupCourses(page)
  const provisionalId = '40000000-0000-4000-8000-000000000099'
  enrollments.push({
    ...enrollments[0],
    id: provisionalId,
    studentId: secondStudentId,
    provisional: true,
  })
  if (testInfo.project.name === 'mobile') await page.setViewportSize({ width: 320, height: 844 })
  await page.goto(`/?page=app&view=courses&course=${courseA}&courseView=edit`)
  const mode = page.getByLabel('Enrollment mode')
  await expect(mode).toHaveValue('manual')
  await mode.selectOption('automatic')
  const retried = trackCourseWrites(page)
  await page.getByRole('button', { name: 'Save course' }).click()
  expect(await retried()).toMatchObject({ requiresEnrollment: false })
  await page.goto(`/?page=app&view=courses&course=${courseA}&courseView=students`)
  await expect(page.getByText('Available automatically; not yet enrolled')).toBeVisible()
  const membership = page.getByRole('switch', { name: 'Enrolled: New Student' })
  await expect(membership).toBeChecked()
  const request = page.waitForRequest(
    (request) => new URL(request.url()).pathname === '/api/admin/enrollments/membership',
  )
  await membership.uncheck()
  expect((await request).postDataJSON()).toMatchObject({
    id: provisionalId,
    active: false,
    studentId: secondStudentId,
  })
})

test('teacher attendance search ranks walk-ins after regulars and can mark them', async ({
  page,
}, testInfo) => {
  if (testInfo.project.name === 'mobile') await page.setViewportSize({ width: 320, height: 844 })
  const date = '2026-11-28'
  const attendanceUrl = `/?page=app&tab=attendance&course=${courseId}&date=${date}`
  const courses = [
    { id: courseId, name: 'Automatic course', open: true, requiresEnrollment: false },
  ]
  const { enrollments, events } = await mockSyntheticNotebook(page, {
    courses,
    names: ['Nour Daher', 'Nour Abed', 'Nour', 'Nour Khalil'],
    role: 'teacher',
  })
  events.shift()
  const [first, second, walkIn, withdrawn] = enrollments
  walkIn.provisional = true
  withdrawn.active = false
  await page.route('**/api/attendance/sync', (route) => {
    const body = offlineAttendanceSyncSchema.parse(route.request().postDataJSON())
    expect(body.records.map(({ event }) => event.payload)).toEqual([
      {
        kind: 'attendance',
        studentId: walkIn.studentId,
        enrollmentId: walkIn.id,
        date,
        status: 'present',
      },
    ])
    walkIn.provisional = false
    return route.fulfill({ json: acceptSyntheticSync('/api/attendance/sync', body, events) })
  })
  await page.goto(attendanceUrl)
  const search = page.getByRole('searchbox', { name: 'Find a student' })
  const names = page.getByRole('region', { name: 'Attendance list' }).locator('.student-name-link')
  const regularNames = ['Nour Abed', 'Nour Daher']
  await expect(names).toHaveText(regularNames)
  await search.fill('Nour')
  await expect(names).toHaveText([...regularNames, 'Nour'])
  await expect(page.getByRole('region', { name: 'Not enrolled' })).toHaveCount(0)
  if (testInfo.project.name === 'chromium') {
    await page.getByRole('button', { name: 'Sort by Student' }).click()
    await expect(names).toHaveText([...regularNames, 'Nour'])
  }
  await search.fill('')
  await expect(names).toHaveText(regularNames)

  first.provisional = true
  second.provisional = true
  await page.reload()
  await expect(search).toBeVisible()
  await expect(names).toHaveCount(0)
  await search.fill('Nour')
  await expect(names.first()).toHaveText('Nour')
  const present = page.getByLabel('Attendance for Nour', { exact: true }).getByRole('button', {
    name: 'present',
    exact: true,
  })
  const saved = page.waitForResponse('**/api/attendance/sync')
  await present.click()
  await page.getByRole('button', { name: 'Record for this date', exact: true }).click()
  expect((await saved).ok()).toBe(true)
  await expect(present).toHaveAttribute('aria-pressed', 'true')
  await search.fill('')
  await expect(names).toHaveText(['Nour'])
  await search.fill('Nour')
  await page.getByRole('button', { name: 'Filter options' }).click()
  await page.getByLabel('Add filter').selectOption({ label: 'Attendance' })
  const status = page.getByLabel('Filter Attendance', { exact: true })
  await status.selectOption({ label: 'absent' })
  await expect(names).toHaveCount(0)
  await status.selectOption({ label: 'Not marked' })
  await expect(names).toHaveText(regularNames)
})

test('a provisional material receipt creates membership', async ({ page }, testInfo) => {
  const { enrollments } = await setupCourses(page)
  const provisionalId = '40000000-0000-4000-8000-000000000099'
  const entry = {
    ...enrollments[0],
    id: provisionalId,
    studentId: secondStudentId,
    provisional: true,
  }
  enrollments.push(entry)
  await page.route('**/api/admin/enrollments/materials', async (route) => {
    expect(route.request().postDataJSON()).toEqual({
      id: provisionalId,
      studentId: secondStudentId,
      item: 'folder',
      received: true,
    })
    entry.provisional = false
    entry.folderReceivedOn = '2026-11-28'
    await route.fulfill({ json: { saved: true } })
  })
  if (testInfo.project.name === 'mobile') await page.setViewportSize({ width: 320, height: 844 })
  await page.goto(`/?page=app&view=courses&course=${courseA}&courseView=students`)
  await expect(page.getByText('Available automatically; not yet enrolled')).toBeVisible()
  await expandMembership(page, 'New Student')
  await page.getByRole('checkbox', { name: 'Folder received: New Student' }).click()
  await expect(page.getByText('Available automatically; not yet enrolled')).toHaveCount(0)
  await expect(page.getByRole('checkbox', { name: 'Folder received: New Student' })).toBeChecked()
})
