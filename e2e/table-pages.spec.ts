import { offlineCheckpoint } from './offlineCheckpoint'
import { expect, test, type Locator, type Page } from '@playwright/test'
import { mkdir } from 'node:fs/promises'
import { makeEvent } from '../shared/ledger'
import { neonAdminBoardSchema, neonSnapshotSchema } from '../shared/neon'
import { clickAccountAction } from './profileActions'
import { verifyStudentAttendanceCalendar } from './studentAttendanceCalendarJourney'

test.use({ trace: 'off' })
const actorId = '10000000-0000-4000-8000-000000000001'
const courseId = '30000000-0000-4000-8000-000000000001'
const studentIds = [1, 2, 3, 4, 5, 6].map((n) => `20000000-0000-4000-8000-00000000000${n}`)
const scores: (number | null)[] = [2, 10, 100, 0, null]
const customStudentFlag = `متابعة-${'long-custom-flag-'.repeat(5)}2026`

for (const language of ['en', 'ar'] as const) {
  test(
    `student calendar edits selected attendance in ${language}`,
    { tag: '@offline' },
    ({ page }, info) => verifyStudentAttendanceCalendar(page, info, language),
  )
}

async function mockProfileFlags(page: Page, flags = ['card-printed', customStudentFlag]) {
  await page.route('**/api/admin/student-flags?*', (route) => {
    expect(route.request().method()).toBe('GET')
    const student = new URL(route.request().url()).searchParams.get('studentId')
    return route.fulfill({ json: { flags: student === studentIds[0] ? flags : [] } })
  })
}

async function syntheticTables(
  page: Page,
  role: 'administrator' | 'teacher' | 'student' = 'administrator',
  courseName = 'Alpha course',
  resultScenario = false,
) {
  const students = (
    resultScenario
      ? ['Zulu', 'Alpha', 'Charlie', 'Delta', 'Echo', 'Foxtrot']
      : ['Zulu', 'Alpha', 'Charlie', 'Delta', 'Echo']
  ).map((firstName, index) => ({
    kind: 'student',
    studentId: studentIds[index],
    name: `${firstName} Family`,
    firstName,
    lastName: index === 4 ? 'Alpha Family' : 'Family',
    group: index === 0 ? '1.0' : String(index + 1),
    groupName: 'Legacy roster group',
    active: true,
    teacherId: actorId,
    whatsapp: index === 4 ? null : `00123${index}`,
    location: 'Synthetic location',
    birthYear: index === 4 ? null : 2000 + index,
  }))
  const enrollments = students.map((student, index) => ({
    id: `40000000-0000-4000-8000-00000000000${index + 1}`,
    courseId,
    studentId: student.studentId,
    groupId: index === 4 ? null : crypto.randomUUID(),
    groupName: index === 4 ? '' : index === 0 ? 'Assigned A' : `Assigned ${index + 1}`,
    level: index === 4 ? '' : index === 0 ? '2.00' : String(index + 1),
    teacherId: index === 0 ? actorId : null,
    teacherName: index === 0 ? 'Synthetic teacher' : '',
    practical: resultScenario
      ? ([90.5, 85, 100, 0, null, 0][index] ?? null)
      : (scores[index] ?? null),
    theory: resultScenario ? [90, 85, 100, 0, 100, 0][index] : 100,
    active: index !== 4,
    handbookReceived: index % 2 === 0,
  }))
  students.push({
    kind: 'student',
    studentId: '20000000-0000-4000-8000-000000000007',
    name: 'Historical Family',
    firstName: 'Historical',
    lastName: 'Family',
    group: '',
    groupName: '',
    active: false,
    teacherId: actorId,
    whatsapp: null,
    location: '',
    birthYear: null,
  })
  const teacher = {
    role: role === 'teacher' ? 'teacher' : 'administrator',
    id: actorId,
    name: 'Synthetic Admin',
    canRead: true,
    canWrite: true,
    expiresAt: null,
  }
  const board = neonAdminBoardSchema.parse({
    accounts: [],
    teachers: [{ teacherId: actorId, name: 'Synthetic teacher', active: true }],
    students,
  })
  const snapshot = neonSnapshotSchema.parse({
    teacher,
    students,
    enrollments,
    courses: [
      { id: '30000000-0000-4000-8000-000000000002', name: 'Zebra course', open: false },
      { id: courseId, name: courseName, open: true },
    ],
    events: enrollments.flatMap((entry) =>
      resultScenario && entry.studentId === studentIds[5]
        ? []
        : ['2026-11-12', '2026-11-13', '2026-11-14'].map((date, index) =>
            makeEvent('synthetic-table-check', {
              kind: 'attendance',
              studentId: entry.studentId,
              enrollmentId: entry.id,
              date,
              status: resultScenario
                ? entry.studentId === studentIds[2]
                  ? 'absent'
                  : 'present'
                : index === 2
                  ? 'absent'
                  : 'present',
            }),
          ),
    ),
  })
  const writes: string[] = []
  await page.route('**/api/**', async (route) => {
    const req = route.request()
    const path = new URL(req.url()).pathname
    if (req.method() !== 'GET') writes.push(path)
    if (path.startsWith('/api/auth/')) {
      const now = new Date().toISOString()
      return route.fulfill({
        json: {
          user: {
            id: actorId,
            name: 'Synthetic user',
            email: 'tables@example.test',
            emailVerified: true,
            createdAt: now,
            updatedAt: now,
          },
          session: {
            id: 'synthetic-session',
            userId: actorId,
            token: 'synthetic',
            expiresAt: new Date(Date.now() + 3600000).toISOString(),
            createdAt: now,
            updatedAt: now,
          },
        },
      })
    }
    if (path === '/api/me')
      return route.fulfill({
        json: {
          account:
            role !== 'student'
              ? teacher
              : {
                  role,
                  id: studentIds[0],
                  name: 'Synthetic student',
                  canRead: true,
                  canWrite: false,
                  expiresAt: null,
                },
        },
      })
    if (path === '/api/notebook') return route.fulfill({ json: snapshot })
    if (path === '/api/admin/courses/points')
      return route.fulfill({
        json: {
          students: enrollments.map((entry, index) => ({
            studentId: entry.studentId,
            firstName: students[index].firstName,
            lastName: students[index].lastName,
            level: entry.level,
            groupName: entry.groupName,
            pages: enrollments.length - index,
            manualPoints: 0,
            assessments: 0,
          })),
        },
      })
    if (path === '/api/admin') return route.fulfill({ json: board })
    if (path === '/api/student/attendance')
      return route.fulfill({
        json: {
          courses: [{ id: courseId, name: 'Alpha course', open: true, pointsEnabled: false }],
          student: {
            studentId: studentIds[0],
            name: 'Synthetic student',
            group: '1.0',
            groupName: 'Assigned A',
          },
          attendance: [
            { courseId, date: '2026-11-14', status: 'absent', course: 'Alpha course' },
            { courseId, date: '2026-11-12', status: 'present', course: 'Alpha course' },
            { courseId, date: '2026-10-13', status: 'excused', course: 'Alpha course' },
          ],
        },
      })
    return route.fulfill({ status: 501, json: { error: 'Unexpected synthetic request' } })
  })
  return { writes, snapshot }
}

async function everyColumn(table: Locator, count: number, actions = false, filters = true) {
  await expect(table).toBeVisible()
  const page = table.page()
  const toolbar = page.locator('.table-toolbar, .workspace-page-actions')
  const sort = toolbar.getByRole('button', { name: 'Sort options' })
  const filter = toolbar.getByRole('button', { name: 'Filter options' })
  const headers = table.locator('thead th[aria-sort]')
  await expect(headers).toHaveCount(count)
  await expect(table.locator('caption')).toHaveCount(0)
  await expect(filter).toHaveCount(filters ? 1 : 0)
  for (const trigger of await toolbar.locator('.table-control-trigger').all()) {
    const bounds = await trigger.boundingBox()
    expect(bounds?.width).toBeGreaterThanOrEqual(44)
    expect(bounds?.height).toBeGreaterThanOrEqual(44)
  }
  if ((page.viewportSize()?.width ?? 0) <= 1024) {
    for (const width of [320, 390, 430]) {
      await page.setViewportSize({ width, height: 844 })
      const geometry = await table.evaluate((element) => {
        const bounds = element.getBoundingClientRect()
        return {
          scroll: element.scrollWidth,
          client: element.clientWidth,
          overflow: [...element.querySelectorAll('*')].flatMap((child) => {
            const rect = child.getBoundingClientRect()
            return rect.width > 0 &&
              rect.height > 0 &&
              (rect.right > bounds.right + 1 || rect.left < bounds.left - 1)
              ? [
                  {
                    tag: child.tagName,
                    className: child.className,
                    left: rect.left,
                    right: rect.right,
                  },
                ]
              : []
          }),
        }
      })
      expect(geometry.scroll, JSON.stringify(geometry)).toBeLessThanOrEqual(geometry.client + 1)
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1),
      ).toBe(true)
    }
    const hasSharedHeader = await table.evaluate((element) =>
      element.matches(
        '.compact-record-table, .summary-table, .course-points-table, .course-students-table',
      ),
    )
    const isMobileRecord = await table.evaluate((element) =>
      element.matches('.mobile-record-table, .compact-record-table'),
    )
    if (isMobileRecord) {
      if (hasSharedHeader) await expect(table.locator('thead')).toBeVisible()
      else await expect(table.locator('thead')).toBeHidden()
      const repeatedLabels = await table.locator('tbody td').evaluateAll(
        (cells) =>
          cells.filter((cell) => {
            const content = getComputedStyle(cell, '::before').content
            return content !== 'none' && content !== 'normal' && content !== '""'
          }).length,
      )
      expect(repeatedLabels).toBe(0)
      await sort.click()
      const labels = await headers.evaluateAll((items) =>
        items.map((item) => item.getAttribute('aria-label')),
      )
      await expect(page.getByLabel('Add column').locator('option:not([disabled])')).toHaveText(
        labels.map((label) => label ?? ''),
      )
      await page.keyboard.press('Escape')
      if (filters) {
        await filter.click()
        await expect(page.getByLabel('Add filter').locator('option:not([disabled])')).toHaveCount(
          count,
        )
        await page.keyboard.press('Escape')
      }
      return
    }
  }
  for (const header of await headers.all()) {
    const button = header.locator('.table-sort')
    const bounds = await button.boundingBox()
    expect(bounds?.width).toBeGreaterThanOrEqual(44)
    expect(bounds?.height).toBeGreaterThanOrEqual(44)
    await button.click()
    await expect(header).toHaveAttribute('aria-sort', 'ascending')
    await button.click()
    await expect(header).toHaveAttribute('aria-sort', 'descending')
    await button.click()
    await expect(header).toHaveAttribute('aria-sort', 'none')
  }
  if (actions) await expect(table.locator('thead th').last().getByRole('button')).toHaveCount(0)
}

async function sortFromToolbar(
  page: Page,
  {
    column,
    descending = false,
    ar = false,
  }: { column: string; descending?: boolean; ar?: boolean },
) {
  await page.getByRole('button', { name: ar ? 'خيارات الفرز' : 'Sort options' }).click()
  if (descending) {
    await page
      .getByRole('button', { name: ar ? 'اتجاه الفرز 1: تصاعدي' : 'Sort direction 1: Ascending' })
      .click()
  } else {
    await page.getByLabel(ar ? 'إضافة عمود' : 'Add column').selectOption(column)
  }
  await page.keyboard.press('Escape')
}

test('course roster ignores old birth-year sorting and filters', async ({ page }) => {
  const { writes } = await syntheticTables(page)
  const query = new URLSearchParams({
    page: 'app',
    tab: 'roster',
    course: courseId,
    tables: JSON.stringify({
      roster: {
        sorting: [{ id: 'birthYear', desc: true }],
        filters: [{ id: 'birthYear', value: '2010' }],
      },
    }),
  })
  await page.goto(`/?${query}`)
  const table = page.locator('.roster-students-table')
  const rows = table.locator('tbody tr')
  for (const ar of [false, true]) {
    if (ar) await clickAccountAction(page, 'العربية')
    const yearLabel = ar ? 'سنة الميلاد' : 'Birth year'
    await expect(rows).toHaveCount(4)
    await expect(rows.first()).toContainText('Zulu')
    await expect(table.locator('th').getByText(yearLabel, { exact: true })).toHaveCount(0)
    await expect(rows.locator(`td[data-label="${yearLabel}"]`)).toHaveCount(0)
    for (const [button, select] of [
      [ar ? 'خيارات الفرز' : 'Sort options', ar ? 'إضافة عمود' : 'Add column'],
      [ar ? 'خيارات التصفية' : 'Filter options', ar ? 'إضافة تصفية' : 'Add filter'],
    ]) {
      await page.getByRole('button', { name: button, exact: true }).click()
      const options = page.getByLabel(select, { exact: true })
      await expect(options).toBeVisible()
      await expect(options.locator('option[value="birthYear"]')).toHaveCount(0)
      await page.keyboard.press('Escape')
    }
  }
  expect(writes).toEqual([])
})

test('assigned group displays consistently across student and course views', async ({ page }) => {
  const { writes } = await syntheticTables(page)
  await page.goto('/?page=app&tab=roster')
  await expect(
    page.locator('tbody tr').filter({ hasText: 'Zulu' }).locator('td').nth(4),
  ).toHaveText('—')
  await page.goto(`/?page=app&view=student&student=${studentIds[0]}`)
  const groupBadge = page.locator('.student-detail-profile .student-detail-group')
  await expect(groupBadge).toHaveCount(0)
  await page.goto(`/?page=app&view=student&student=${studentIds[0]}&course=${courseId}`)
  await expect(groupBadge).toHaveCount(0)
  await page.goto(`/?page=app&view=student&student=${studentIds[4]}&course=none`)
  await expect(page.getByRole('heading', { name: 'Student information' })).toBeVisible()
  await expect(groupBadge).toHaveCount(0)
  await page.goto(`/?page=app&view=courses&course=${courseId}&courseView=students`)
  const row = page.locator('tbody tr').filter({ hasText: 'Zulu' })
  await expect(row.locator('.course-student-group')).toContainText('Assigned A')
  await expect(row).not.toContainText('Legacy roster group')
  await page.goto(`/?page=app&view=courses&course=${courseId}&courseView=points`)
  await expect(
    page.locator('tbody tr').filter({ hasText: 'Zulu' }).locator('td').nth(2),
  ).toHaveText('Assigned A')
  await expect(page.getByRole('button', { name: 'Sort by Enrolled' })).toHaveCount(0)
  await expect(page.locator('tbody tr')).toHaveCount(5)
  expect(writes).toEqual([])
})

test('every staff table column sorts and filters without writes', async ({ page }, testInfo) => {
  const { writes } = await syntheticTables(page)
  for (const [query, columns, actions] of [
    ['view=courses', 2, true],
    [`view=courses&course=${courseId}&courseView=students`, 6, false],
    [`view=courses&course=${courseId}&courseView=points`, 8, false],
    ['tab=roster', 6, true],
    ['tab=roster&rosterStudentStatus=all', 7, true],
    [`tab=attendance&course=${courseId}`, 4, false],
    [`tab=attendance&course=${courseId}&q=Alpha`, 4, false],
    [`tab=summary&course=${courseId}`, 5, false],
  ] satisfies [string, number, boolean][]) {
    await page.goto(`/?page=app&${query}`)
    await everyColumn(
      page.locator('table').first(),
      columns,
      actions,
      !query.includes('courseView=points'),
    )
  }
  for (const raw of [
    '{broken',
    JSON.stringify({
      courses: {
        sorting: [{ id: 'removed-column', desc: true }],
        filters: [{ id: 'removed-column', value: 'hidden' }],
      },
    }),
  ]) {
    await page.goto(`/?page=app&view=courses&tables=${encodeURIComponent(raw)}`)
    await expect(page.locator('table tbody tr')).toHaveCount(2)
    await expect(page.locator('thead th[aria-sort="none"]')).toHaveCount(2)
  }
  await page.goto('/?page=app&view=settings&settingsSection=students')
  const table = page.locator('table')
  await everyColumn(table, 4, true)
  await page.getByRole('combobox', { name: 'Student status' }).selectOption('all')
  await everyColumn(table, 5, true)
  await page.getByRole('button', { name: 'Filter options' }).click()
  await expect(page.getByRole('dialog', { name: 'Filter options' })).toBeVisible()
  await page.getByLabel('Add filter').selectOption({ label: 'Status' })
  await page.getByLabel('Filter Status', { exact: true }).selectOption({ label: 'Active' })
  await expect(table.locator('tbody tr')).toHaveCount(5)
  await clickAccountAction(page, 'العربية')
  await expect(table.locator('tbody tr')).toHaveCount(5)
  await page.getByRole('button', { name: 'خيارات التصفية' }).click()
  await expect(page.getByLabel('تصفية الحالة', { exact: true })).toHaveValue('1')
  await mkdir('.artifacts/verification', { recursive: true })
  await page.screenshot({
    path: `.artifacts/verification/filter-popup-ar-${testInfo.project.name}.png`,
  })
  for (const width of [320, 390]) {
    await page.setViewportSize({ width, height: 844 })
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(
      true,
    )
  }
  expect(writes).toEqual([])
})

test(
  'wide student details align profile fields, attendance and notes',
  { tag: '@offline' },
  async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== 'chromium')
    const { writes, snapshot } = await syntheticTables(page)
    const flags = ['card-printed']
    await mockProfileFlags(page, flags)
    const profileStudent = snapshot.students.find((student) => student.studentId === studentIds[0])
    if (!profileStudent) throw new Error('Synthetic profile student is missing')
    profileStudent.fatherName = 'Sample Parent'
    const [enrollment] = snapshot.enrollments
    snapshot.events = snapshot.events.filter(
      ({ payload }) =>
        payload.kind !== 'attendance' ||
        payload.studentId !== profileStudent.studentId ||
        payload.date !== '2026-11-14',
    )
    snapshot.events.push(
      makeEvent('synthetic-table-check', {
        kind: 'note',
        studentId: studentIds[0],
        date: '2026-11-14',
        tags: ['revision'],
        text: 'Review the next passage.',
      }),
      makeEvent('synthetic-table-check', {
        kind: 'attendance',
        studentId: profileStudent.studentId,
        enrollmentId: enrollment.id,
        date: '2026-09-30',
        status: 'excused',
      }),
      makeEvent('synthetic-table-check', {
        kind: 'attendance',
        studentId: profileStudent.studentId,
        enrollmentId: enrollment.id,
        date: '2026-11-01',
        status: 'present',
      }),
    )
    await page.setViewportSize({ width: 1920, height: 560 })
    await page.goto(`/?page=app&tab=roster&course=${courseId}`)
    const offline = await offlineCheckpoint(page)
    const student = page.locator('.roster-students-table tbody tr').filter({ hasText: 'Zulu' })
    await student.getByRole('button', { name: 'Open student', exact: true }).click()
    const details = page.locator('.student-details')
    await mkdir('.artifacts/verification', { recursive: true })
    for (const ar of [false, true]) {
      if (ar) await clickAccountAction(page, 'العربية')
      const overview = details.getByRole('heading', {
        name: ar ? 'معلومات الطالب' : 'Student information',
      })
      await expect(details.getByText(ar ? /^اسم الأب/ : /^Father’s name/)).toBeVisible()
      await expect(details.getByText('Sample Parent', { exact: true })).toBeVisible()
      const edit = details.getByRole('button', { name: ar ? 'تعديل الطالب' : 'Edit student' })
      const backLabel = ar ? 'العودة إلى الطلاب' : 'Back to students'
      const back = details.getByRole('button', { name: backLabel, exact: true })
      await expect(back).toHaveText('')
      await expect(back).toHaveAttribute('title', backLabel)
      const attendance = details.getByRole('button', {
        name: ar ? 'تسجيل الحضور' : 'Take attendance',
      })
      const excused = details.getByRole('button', { name: ar ? 'معذور' : 'excused', exact: true })
      const sessionDate = details.locator('input[type="date"]')
      const note = details.getByRole('button', { name: ar ? 'إضافة ملاحظة' : 'Add note' })
      const history = details.getByRole('region', {
        name: ar ? 'سجل الحضور' : 'Attendance history',
      })
      const calendar = history.getByRole('table')
      const recordedDates = calendar.locator('button time')
      const day = (date: string) =>
        calendar.getByRole('button').filter({ has: page.locator(`time[datetime="${date}"]`) })
      const previousMonth = history.getByRole('button', {
        name: ar ? 'الشهر السابق' : 'Previous month',
      })
      const nextMonth = history.getByRole('button', {
        name: ar ? 'الشهر التالي' : 'Next month',
      })
      const results = details.locator('.student-course-results')
      await expect(
        results.getByRole('heading', {
          name: ar ? 'الحضور في الدورات' : 'Course attendance',
        }),
      ).toBeVisible()
      await expect(results.locator('th').first()).toHaveText(
        ar ? '\u0627\u0644\u062f\u0648\u0631\u0629' : 'Course',
      )
      const profile = details.locator('.student-detail-profile')
      await expect(profile.locator('.student-detail-name')).toHaveText('Zulu Family')
      const followUp = profile.getByRole('link', {
        name: ar ? 'متابعة عبر واتساب' : 'Follow up in WhatsApp',
      })
      if (offline) await expect(followUp).toHaveCount(0)
      const flagsHeading = ar ? 'علامات الطالب' : 'Student flags'
      const flagsPanel = details.getByRole('region', { name: flagsHeading })
      const printedLabel = ar ? 'طُبعت البطاقة' : 'Card printed'
      await expect(profile.getByText(printedLabel, { exact: true })).toHaveCount(0)
      if (offline) await expect(flagsPanel).toHaveCount(0)
      else {
        await expect(
          flagsPanel.getByRole('heading', { name: flagsHeading, level: 2 }),
        ).toBeVisible()
        await expect(flagsPanel.getByText(printedLabel, { exact: true })).toBeVisible()
        if (!ar) {
          await expect(flagsPanel.getByText(customStudentFlag, { exact: true })).toHaveCount(0)
          flags.push(customStudentFlag)
          await details.getByRole('button', { name: 'Refresh', exact: true }).click()
        }
        await expect(flagsPanel.getByText(customStudentFlag, { exact: true })).toBeVisible()
      }
      await expect(profile.getByRole('link', { name: 'Alpha course' })).toBeVisible()
      const notes = details.getByRole('region', { name: ar ? 'ملاحظات الطالب' : 'Student notes' })
      await expect(notes.getByText('Review the next passage.')).toBeVisible()
      await expect(notes.locator('time')).toHaveAttribute('datetime', '2026-11-14')
      await expect(calendar.getByRole('columnheader')).toHaveCount(7)
      await expect(recordedDates).toHaveCount(4)
      expect(
        await recordedDates.evaluateAll((dates) =>
          dates.map((date) => date.getAttribute('datetime')),
        ),
      ).toEqual(['2026-11-01', '2026-11-12', '2026-11-13', '2026-11-14'])
      const latestDay = day('2026-11-14')
      await expect(latestDay).toHaveAccessibleName(ar ? /غائب/ : /absent/i)
      await expect(latestDay).toHaveAttribute('aria-pressed', 'true')
      await expect(history.getByText('Alpha course', { exact: true })).toBeVisible()
      const firstDay = day('2026-11-12')
      const [firstBox, secondBox] = await Promise.all([
        firstDay.boundingBox(),
        day('2026-11-13').boundingBox(),
      ])
      if (!firstBox || !secondBox) throw new Error('Recorded days are hidden')
      expect(ar ? firstBox.x > secondBox.x : firstBox.x < secondBox.x).toBe(true)
      await firstDay.press('Enter')
      await expect(firstDay).toHaveAttribute('aria-pressed', 'true')
      await expect(history.getByRole('region').locator('time')).toHaveAttribute(
        'datetime',
        '2026-11-12',
      )
      await latestDay.click()
      for (const width of [1624, 1920, 2560]) {
        await page.setViewportSize({ width, height: 560 })
        await page.evaluate(() => window.scrollTo(0, 0))
        await expect(excused).toBeInViewport({ ratio: 1 })
        if (!offline) await expect(followUp).toBeInViewport({ ratio: 1 })
        await expect(results.locator('tbody tr').first()).toBeVisible()
        const profileBounds = await details.locator('.student-details-overview').boundingBox()
        const memorization = details.locator('.student-details-memorization')
        const historyBounds = await history.boundingBox()
        const notesBounds = await notes.boundingBox()
        const attendanceBounds = await details.locator('.student-details-attendance').boundingBox()
        if (!profileBounds || !historyBounds || !notesBounds || !attendanceBounds)
          throw new Error('Student detail sections are hidden')
        if (offline) await expect(memorization).toHaveCount(0)
        else {
          const bounds = await memorization.boundingBox()
          if (!bounds) throw new Error('Student memorization is hidden')
          expect(bounds.y + bounds.height).toBeLessThanOrEqual(
            profileBounds.y + profileBounds.height,
          )
          await expect(details.locator(':scope > :last-child')).toHaveAccessibleName(flagsHeading)
        }
        expect(attendanceBounds.y).toBeGreaterThan(profileBounds.y + profileBounds.height)
        expect(notesBounds.y).toBe(attendanceBounds.y)
        expect(historyBounds.width).toBeGreaterThan(notesBounds.width)
        if (ar) expect(notesBounds.x + notesBounds.width).toBeLessThan(attendanceBounds.x)
        else expect(notesBounds.x).toBeGreaterThan(attendanceBounds.x + attendanceBounds.width)
      }
      await expect(nextMonth).toBeDisabled()
      await previousMonth.click()
      await expect(recordedDates).toHaveCount(0)
      await expect(
        history.getByText(
          ar ? 'لا توجد سجلات حضور في هذا الشهر' : 'No attendance records this month',
        ),
      ).toBeVisible()
      await previousMonth.click()
      await expect(day('2026-09-30')).toHaveAccessibleName(ar ? /معذور/ : /excused/i)
      await expect(previousMonth).toBeDisabled()
      await nextMonth.click()
      await nextMonth.click()
      await expect(latestDay).toHaveAttribute('aria-pressed', 'true')
      await page.setViewportSize({ width: 1624, height: 900 })
      await clickAccountAction(page, ar ? 'داكن' : 'Light')
      await overview.scrollIntoViewIfNeeded()
      await page.screenshot({
        path: `.artifacts/verification/student-detail-wide-${ar ? 'ar' : 'en'}.png`,
      })
      await testInfo.attach(`student-attendance-calendar-desktop-${ar ? 'ar' : 'en'}`, {
        body: await history.screenshot({ animations: 'disabled' }),
        contentType: 'image/png',
      })
      await page.setViewportSize({ width: 894, height: 759 })
      for (const button of [edit, back, attendance, note]) {
        await expect(button.locator('svg[aria-hidden="true"]')).toBeVisible()
        expect((await button.boundingBox())?.height).toBeGreaterThanOrEqual(44)
      }
      const titleBounds = await overview.boundingBox()
      const editBounds = await edit.boundingBox()
      if (!titleBounds || !editBounds) throw new Error('Student heading or edit button is hidden')
      expect(editBounds.y).toBeLessThan(titleBounds.y + titleBounds.height)
      expect(editBounds.y + editBounds.height).toBeGreaterThan(titleBounds.y)
      if (ar) expect(editBounds.x + editBounds.width).toBeLessThan(titleBounds.x)
      else expect(editBounds.x).toBeGreaterThan(titleBounds.x + titleBounds.width)
      await page.setViewportSize({ width: 320, height: 844 })
      for (const control of [previousMonth, nextMonth, latestDay]) {
        const bounds = await control.boundingBox()
        if (!bounds) throw new Error('Attendance calendar control is hidden')
        expect(bounds.width).toBeGreaterThanOrEqual(44)
        expect(bounds.height).toBeGreaterThanOrEqual(44)
        expect(bounds.x).toBeGreaterThanOrEqual(0)
        expect(bounds.x + bounds.width).toBeLessThanOrEqual(320)
      }
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
        320,
      )
      await testInfo.attach(`student-attendance-calendar-portrait-${ar ? 'ar' : 'en'}`, {
        body: await history.screenshot({ animations: 'disabled' }),
        contentType: 'image/png',
      })
      for (const control of [sessionDate, excused]) {
        const bounds = await control.boundingBox()
        if (!bounds) throw new Error('Student attendance control is hidden')
        expect(bounds.height).toBeGreaterThanOrEqual(44)
        expect(bounds.x).toBeGreaterThanOrEqual(0)
        expect(bounds.x + bounds.width).toBeLessThanOrEqual(320)
      }
      for (const [label, action] of [
        [ar ? 'الحضور' : 'Attendance', attendance],
        [ar ? 'ملاحظات الطالب' : 'Student notes', note],
      ] as const) {
        const heading = await details
          .getByRole('heading', { name: label, exact: true })
          .boundingBox()
        const button = await action.boundingBox()
        if (!heading || !button) throw new Error('Student activity heading or action is hidden')
        expect(button.y + button.height / 2).toBeCloseTo(heading.y + heading.height / 2, 0)
      }
      await page.setViewportSize({ width: 894, height: 759 })
      await note.click()
      await expect(
        notes.getByRole('textbox', { name: ar ? 'الملاحظة' : 'Note', exact: true }),
      ).toBeVisible()
      await notes.getByRole('button', { name: ar ? 'إلغاء' : 'Cancel', exact: true }).click()
    }
    await details
      .getByRole('button', {
        name: '\u0627\u0644\u0639\u0648\u062f\u0629 \u0625\u0644\u0649 \u0627\u0644\u0637\u0644\u0627\u0628',
        exact: true,
      })
      .click()
    await expect(student).toBeVisible()
    await page.setViewportSize({ width: 1624, height: 900 })
    await page.goto('/?page=app&view=student&student=20000000-0000-4000-8000-000000000007')
    await details.locator('.student-details-history summary').click()
    const emptyFlags = details.getByRole('region', { name: 'علامات الطالب' })
    if (offline) await expect(emptyFlags).toHaveCount(0)
    else await expect(emptyFlags.getByText('لا توجد علامات', { exact: true })).toBeVisible()
    await expect(details.getByText(customStudentFlag, { exact: true })).toHaveCount(0)
    await expect(details.getByText(/^اسم الأب/)).toHaveCount(0)
    await expect(details.getByText('لا توجد سجلات حضور')).toBeVisible()
    await expect(details.getByText('لا توجد ملاحظات')).toBeVisible()
    await page.screenshot({ path: '.artifacts/verification/student-detail-empty-ar.png' })
    expect(writes).toEqual([])
  },
)

test(
  'compact roster opens by student name and sorts from its toolbar',
  { tag: '@offline' },
  async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== 'mobile')
    const courseName = 'أشبال 5'
    const { writes, snapshot } = await syntheticTables(page, 'administrator', courseName)
    await mockProfileFlags(page)
    const profileStudent = snapshot.students.find((student) => student.studentId === studentIds[0])
    if (!profileStudent) throw new Error('Synthetic profile student is missing')
    profileStudent.whatsapp = '0912345678'
    profileStudent.location = 'حمص'
    profileStudent.fatherName = 'والد تجريبي طويل للاختبار على شاشات الهواتف الصغيرة'
    await page.goto('/?page=app&tab=roster')
    const offline = await offlineCheckpoint(page)
    const table = page.locator('.roster-students-table')
    const rows = table.locator('tbody tr')
    for (const ar of [false, true]) {
      if (ar) await clickAccountAction(page, 'العربية')
      const title = page.getByRole('heading', { name: ar ? 'طلابك' : 'Your students' })
      const sort = page.getByRole('button', { name: ar ? 'خيارات الفرز' : 'Sort options' })
      const filter = page.getByRole('button', { name: ar ? 'خيارات التصفية' : 'Filter options' })
      await expect(table.locator('thead')).toBeHidden()
      await expect(table.locator('caption')).toHaveCount(0)
      const first = rows.first()
      const open = first.getByRole('button', {
        name: ar ? 'فتح الطالب: Zulu Family' : 'Open student: Zulu Family',
      })
      await expect(open).toHaveText('Zulu Family')
      for (const field of ar
        ? ['رقم الهاتف', 'الحضور', 'اسم المجموعة', 'الدورات']
        : ['Phone', 'Attendance', 'Group name', 'Courses']) {
        await expect(first.getByRole('img', { name: field, exact: true })).toBeVisible()
      }
      for (const width of [320, 390, 430]) {
        await page.setViewportSize({ width, height: 844 })
        const heading = await title.boundingBox()
        const name = await open.boundingBox()
        const attendance = await first.locator('td[data-label]').nth(3).boundingBox()
        const phone = await first.locator('td').nth(2).boundingBox()
        const group = await first.locator('td').nth(4).boundingBox()
        const courses = await first.locator('td').nth(5).boundingBox()
        if (!phone || !group || !courses) throw new Error('Roster fields are hidden')
        expect(phone.y).toBe(attendance?.y)
        expect(group.y).toBe(courses.y)
        const row = await first.boundingBox()
        expect(row?.height).toBeLessThanOrEqual(142)
        expect(
          await first
            .locator('.roster-field')
            .evaluateAll((fields) =>
              fields.every((field) =>
                ['none', 'normal', '""'].includes(getComputedStyle(field, '::before').content),
              ),
            ),
        ).toBe(true)
        await expect(
          first.locator('td[data-label="Birth year"],td[data-label="سنة الميلاد"]'),
        ).toHaveCount(0)
        if (!heading || !name || !attendance)
          throw new Error('Roster title or student fields are hidden')
        expect(name.height).toBeGreaterThanOrEqual(44)
        expect(name.y + name.height).toBeLessThanOrEqual(attendance.y)
        for (const control of [sort, filter]) {
          const button = await control.boundingBox()
          if (!button) throw new Error('Roster toolbar control is hidden')
          expect(button.height).toBeGreaterThanOrEqual(44)
          expect(button.width).toBeGreaterThanOrEqual(44)
          expect(button.y).toBeLessThan(heading.y + heading.height)
          if (ar) expect(button.x + button.width).toBeLessThanOrEqual(heading.x)
          else expect(button.x).toBeGreaterThanOrEqual(heading.x + heading.width)
        }
        expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
          width,
        )
      }
      if (ar) {
        await page.setViewportSize({ width: 390, height: 844 })
        await clickAccountAction(page, 'داكن')
        await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
        await title.evaluate((heading) => heading.closest('section')?.scrollIntoView())
        await mkdir('.artifacts/verification', { recursive: true })
        await page.screenshot({ path: '.artifacts/verification/compact-roster-ar.png' })
      }
      await open.click()
      const details = page.locator('.student-details')
      const profileTitle = details.getByRole('heading', {
        name: ar ? 'معلومات الطالب' : 'Student information',
      })
      await expect(profileTitle).toBeVisible()
      const profile = details.locator('.student-detail-profile')
      await expect(profile.getByText(ar ? /^اسم الأب/ : /^Father’s name/)).toBeVisible()
      const flagsPanel = details.getByRole('region', {
        name: ar ? 'علامات الطالب' : 'Student flags',
      })
      if (offline) await expect(flagsPanel).toHaveCount(0)
      else {
        await expect(
          flagsPanel.getByText(ar ? 'طُبعت البطاقة' : 'Card printed', { exact: true }),
        ).toBeVisible()
        await expect(flagsPanel.getByText(customStudentFlag, { exact: true })).toBeVisible()
      }
      await expect(profile.getByText(profileStudent.fatherName, { exact: true })).toBeVisible()
      const name = profile.locator('.student-detail-name')
      const level = profile.locator('.student-detail-group')
      const chat = profile.getByRole('link', { name: ar ? /محادثة واتساب/ : /WhatsApp chat/ })
      const followUp = profile.getByRole('link', {
        name: ar ? 'متابعة عبر واتساب' : 'Follow up in WhatsApp',
      })
      if (offline) await expect(followUp).toHaveCount(0)
      const dial = profile.getByRole('link', { name: '0912 345 678', exact: true })
      const location = profile.getByText('حمص', { exact: true })
      const birthYear = profile.getByText('2000', { exact: true })
      const course = profile.getByRole('link', { name: courseName })
      const edit = details.getByRole('button', { name: ar ? 'تعديل الطالب' : 'Edit student' })
      const refresh = details.getByRole('button', { name: ar ? 'تحديث' : 'Refresh' })
      await expect(edit).toHaveText('')
      await expect(edit).toHaveAttribute('title', ar ? 'تعديل الطالب' : 'Edit student')
      const backName = ar ? 'العودة إلى الطلاب' : 'Back to students'
      const back = page.getByRole('button', { name: backName, exact: true })
      const appBar = page.locator('.workspace-brand')
      const logo = appBar.locator('.ashbal-logo')
      await expect(appBar.getByRole('button', { name: backName, exact: true })).toBeVisible()
      await expect(back).toHaveCount(1)
      await expect(back).toHaveAttribute('title', backName)
      await expect(back.locator('svg')).toHaveCSS(
        'transform',
        ar ? 'matrix(-1, 0, 0, 1, 0, 0)' : 'none',
      )
      const history = details.getByRole('region', {
        name: ar ? 'سجل الحضور' : 'Attendance history',
      })
      const addNote = details.getByRole('button', { name: ar ? 'إضافة ملاحظة' : 'Add note' })
      await expect(name).toHaveText('Zulu Family')
      await expect(level).toHaveCount(0)
      await expect(chat).toHaveAttribute('href', 'https://wa.me/963912345678')
      await expect(dial).toHaveAttribute('href', 'tel:0912345678')
      await expect(dial).toHaveAttribute('dir', 'ltr')
      const historyDisclosure = details.locator('.student-details-history details')
      await expect(historyDisclosure).not.toHaveAttribute('open', '')
      await historyDisclosure.locator('summary').click()
      await back.scrollIntoViewIfNeeded()
      await expect(history.locator('table button time')).toHaveCount(3)
      await expect(history.locator('thead')).toBeVisible()
      for (const width of [320, 360, 390, 430]) {
        await page.setViewportSize({ width, height: 844 })
        const backBounds = await back.boundingBox()
        const logoBounds = await logo.boundingBox()
        if (!backBounds || !logoBounds) throw new Error('Top app bar controls are hidden')
        expect(backBounds.width).toBeGreaterThanOrEqual(48)
        expect(backBounds.height).toBeGreaterThanOrEqual(48)
        if (ar) expect(backBounds.x).toBeGreaterThanOrEqual(logoBounds.x + logoBounds.width)
        else expect(backBounds.x + backBounds.width).toBeLessThanOrEqual(logoBounds.x)
        await expect(back).toBeInViewport({ ratio: 1 })
        await expect(edit.locator('svg[aria-hidden="true"]')).toBeVisible()
        await expect(edit).toBeInViewport()
        const titleBounds = await profileTitle.boundingBox()
        if (!titleBounds) throw new Error('Student information heading is hidden')
        for (const control of [edit, refresh]) {
          const bounds = await control.boundingBox()
          if (!bounds) throw new Error('Student information action is hidden')
          expect(bounds.width).toBeGreaterThanOrEqual(44)
          expect(bounds.height).toBeGreaterThanOrEqual(44)
          expect(bounds.y + bounds.height / 2).toBeCloseTo(
            titleBounds.y + titleBounds.height / 2,
            0,
          )
          if (ar) expect(bounds.x + bounds.width).toBeLessThanOrEqual(titleBounds.x)
          else expect(bounds.x).toBeGreaterThanOrEqual(titleBounds.x + titleBounds.width)
        }
        expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
          width,
        )
        const [profileBounds, nameBounds, chatBounds, dialBounds] = await Promise.all(
          [profile, name, chat, dial].map((element) => element.boundingBox()),
        )
        const addNoteBounds = await addNote.boundingBox()
        const historyBounds = await history.boundingBox()
        if (
          !profileBounds ||
          !nameBounds ||
          !chatBounds ||
          !dialBounds ||
          !addNoteBounds ||
          !historyBounds
        )
          throw new Error('Student details are hidden')
        expect(chatBounds.width).toBeGreaterThanOrEqual(44)
        expect(chatBounds.height).toBeGreaterThanOrEqual(44)
        expect(dialBounds.height).toBeGreaterThanOrEqual(44)
        for (const bounds of [nameBounds]) {
          expect(bounds.y).toBeLessThan(chatBounds.y + chatBounds.height)
          expect(bounds.y + bounds.height).toBeGreaterThan(chatBounds.y)
        }
        if (ar) expect(chatBounds.x).toBeCloseTo(profileBounds.x, 0)
        else
          expect(chatBounds.x + chatBounds.width).toBeCloseTo(
            profileBounds.x + profileBounds.width,
            0,
          )
        expect(dialBounds.y).toBeGreaterThanOrEqual(chatBounds.y + chatBounds.height)
        if (!offline) {
          await expect(followUp).toBeInViewport({ ratio: 1 })
          const bounds = await followUp.boundingBox()
          const book = profile.locator('.student-details-memorization')
          await expect(book).toBeInViewport()
          await expect(followUp).toHaveAttribute('href', /waPage=contact/)
          await expect(details.locator('.student-details-attendance h2').first()).toBeInViewport()
          expect(bounds?.height).toBeGreaterThanOrEqual(44)
          expect(bounds?.y).toBeCloseTo(dialBounds.y, 0)
        }
        await expect(course).toBeInViewport()
        for (const item of [location, birthYear]) {
          const bounds = await item.boundingBox()
          if (!bounds) throw new Error('A profile detail is hidden')
          expect(bounds.y).toBeLessThan(dialBounds.y + dialBounds.height)
          expect(bounds.y + bounds.height).toBeGreaterThan(dialBounds.y)
        }
        expect(addNoteBounds.height).toBeGreaterThanOrEqual(44)
        expect(addNoteBounds.y).toBeGreaterThan(profileBounds.y + profileBounds.height)
        expect(historyBounds.y).toBeGreaterThan(addNoteBounds.y + addNoteBounds.height)
        expect(await history.evaluate((element) => element.scrollWidth)).toBeLessThanOrEqual(
          historyBounds.width + 1,
        )
        if (width === 390)
          await page.screenshot({
            path: `.artifacts/verification/student-profile-actions-phone-${ar ? 'ar' : 'en'}.png`,
            scale: 'css',
          })
      }
      await back.click()
      await expect(open).toBeFocused()
      await sort.click()
      const columns = page.getByLabel(ar ? 'إضافة عمود' : 'Add column', { exact: true })
      await expect(columns.locator('option:not([disabled])')).toHaveCount(6)
      await columns.selectOption('first')
      await page.keyboard.press('Escape')
      await expect(rows.first().locator('.roster-mobile-open')).toHaveText('Alpha Family')
      await page.reload()
      await expect(rows.first().locator('.roster-mobile-open')).toHaveText('Alpha Family')
      await filter.click()
      const filters = page.getByLabel(ar ? 'إضافة تصفية' : 'Add filter', { exact: true })
      await expect(filters.locator('option:not([disabled])')).toHaveCount(6)
      await filters.selectOption('first')
      await page
        .getByRole('searchbox', { name: ar ? 'تصفية الاسم الأول' : 'Filter First name' })
        .fill('Zlu')
      await page.getByRole('button', { name: ar ? 'إغلاق' : 'Close', exact: true }).click()
      await expect(rows).toHaveCount(1)
      await expect(rows.first().locator('.roster-mobile-open')).toHaveText('Zulu Family')
      if (ar) {
        await filter.click()
        const search = page.getByRole('dialog').getByRole('searchbox')
        const value = '"طالب"'
        const previousUrl = page.url()
        await search.fill(value)
        await expect(page).not.toHaveURL(previousUrl)
        await page.reload()
        await filter.click()
        await expect(search).toHaveValue(value)
        await page.keyboard.press('Escape')
      }
      await sort.click()
      await page
        .getByRole('button', { name: ar ? 'مسح الفرز والتصفية' : 'Clear sort and filters' })
        .click()
      await page.keyboard.press('Escape')
      await expect(rows).toHaveCount(5)
    }
    await page.setViewportSize({ width: 360, height: 800 })
    await clickAccountAction(page, 'فاتح')
    await page.goto(
      `/?page=app&view=student&tab=roster&course=${courseId}&student=${studentIds[0]}`,
    )
    const appBar = page.locator('.workspace-brand')
    const back = appBar.getByRole('button', { name: 'العودة إلى الطلاب', exact: true })
    const course = appBar.getByLabel('تغيير الدورة')
    await expect(course).toHaveText('5')
    await expect(course).toBeInViewport({ ratio: 1 })
    await expect(back).toBeInViewport({ ratio: 1 })
    const reloaded = offline
      ? undefined
      : page.waitForResponse((response) => new URL(response.url()).pathname === '/api/notebook')
    await page
      .locator('.student-details')
      .getByRole('button', { name: 'تحديث', exact: true })
      .click()
    if (reloaded) expect((await reloaded).ok()).toBe(true)
    else await expect(page.locator('.student-detail-profile')).toContainText(profileStudent.name)
    await expect(page).toHaveURL((url) => url.searchParams.get('student') === studentIds[0])
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(360)
    await page.screenshot({
      path: '.artifacts/verification/student-profile-numbered-course-ar.png',
      scale: 'css',
    })
    await back.click()
    await expect(page).toHaveURL(
      (url) =>
        url.searchParams.get('tab') === 'roster' &&
        url.searchParams.get('course') === courseId &&
        !url.searchParams.has('student'),
    )
    await expect(rows.first().locator('.roster-mobile-open')).toHaveText('Zulu Family')
    expect(writes).toEqual([])
  },
)

test('attendance displays full student names with compact group and teacher details', async ({
  page,
}, testInfo) => {
  const { writes, snapshot } = await syntheticTables(page)
  const englishName = 'Alpha Family with a particularly long student name'
  const arabicName = 'عبد الرحمن محمد أمين الخطيب الطويل الاسم'
  const longGroup = 'حلقة القرآن الكريم في موعد الصباح الباكر'
  const teachers = ['Synthetic teacher', 'خالد منصور']
  for (const [index, name] of [englishName, arabicName].entries()) {
    snapshot.students[index].name = name
    snapshot.enrollments[index].groupName = longGroup
    snapshot.enrollments[index].teacherId = actorId
    snapshot.enrollments[index].teacherName = teachers[index]
  }
  snapshot.students[2].name = 'Eli'
  snapshot.enrollments[2].groupName = 'A'
  snapshot.enrollments[2].teacherId = actorId
  snapshot.enrollments[2].teacherName = 'Noor'
  const mediumName = 'طالب عينة طويل'
  snapshot.students[3].name = mediumName
  snapshot.enrollments[3].groupName = 'حلقة الفجر الأولى'
  snapshot.events = snapshot.events.filter(
    ({ payload }) => payload.kind !== 'attendance' || payload.studentId !== studentIds[3],
  )
  await page.goto(`/?page=app&tab=attendance&course=${courseId}&date=2026-11-12`)
  const table = page.getByRole('region', { name: /Attendance list|قائمة الحضور/ })
  const toolbar = page.locator('.table-toolbar')
  const mobile = testInfo.project.name === 'mobile'
  for (const ar of [false, true]) {
    if (ar) await clickAccountAction(page, 'العربية')
    const longName = ar ? arabicName : englishName
    const heading = toolbar.getByRole('heading')
    const row = table.locator(`tr[data-student-id="${studentIds[ar ? 1 : 0]}"]`)
    const name = row.getByRole('button', { name: longName, exact: true })
    const badge = row.locator(mobile ? '.attendance-group-mobile' : '.attendance-group-desktop bdi')
    const rowTeacher = row.locator(
      mobile ? '.attendance-teacher-mobile' : '.attendance-teacher-desktop',
    )
    const marks = row.getByRole('group').getByRole('button')
    const correct = row.getByRole('button', { name: ar ? /تصحيح العلامة/ : /Correct this mark/ })
    await expect(name).toBeVisible()
    await expect(badge).toHaveText(longGroup)
    await expect(rowTeacher).toContainText(teachers[ar ? 1 : 0])
    await expect(name).toHaveCSS('direction', ar ? 'rtl' : 'ltr')
    await expect(badge).toHaveCSS('direction', 'rtl')
    if (mobile) {
      await expect(row.locator('.attendance-group-desktop')).toBeHidden()
      await expect(row.locator('.attendance-teacher-desktop')).toBeHidden()
      await expect(table.locator('thead')).toBeHidden()
      await expect(rowTeacher).toHaveCSS('font-size', '13px')
    } else {
      await expect(
        table.getByRole('columnheader', { name: ar ? 'المعلم' : 'Teacher' }),
      ).toBeVisible()
      await expect(row.locator('.attendance-teacher-mobile')).toBeHidden()
    }
    for (const width of mobile ? [320, 390, 430] : [1280]) {
      await page.setViewportSize({ width, height: 844 })
      const titleBox = await heading.boundingBox()
      const nameBox = await name.boundingBox()
      const badgeBox = await badge.boundingBox()
      const teacherBox = await rowTeacher.boundingBox()
      if (!titleBox || !nameBox || !badgeBox || !teacherBox)
        throw new Error('Attendance heading, student, group or teacher is hidden')
      const textFits = await name.evaluate((element) => {
        const range = document.createRange()
        range.selectNodeContents(element)
        const box = element.getBoundingClientRect()
        return [...range.getClientRects()].every(
          (text) => text.left >= box.left - 1 && text.right <= box.right + 1,
        )
      })
      expect(textFits).toBe(true)
      if (mobile) {
        expect(badgeBox.y).toBeGreaterThanOrEqual(nameBox.y + nameBox.height)
        expect(teacherBox.y).toBeGreaterThanOrEqual(nameBox.y + nameBox.height)
        const mediumRow = table.locator(`tr[data-student-id="${studentIds[3]}"]`)
        const mediumNameBox = await mediumRow
          .getByRole('button', { name: mediumName, exact: true })
          .boundingBox()
        const mediumBadge = await mediumRow.locator('.attendance-group-mobile').boundingBox()
        if (!mediumNameBox || !mediumBadge) throw new Error('Medium row is hidden')
        expect(mediumBadge.y).toBeGreaterThanOrEqual(mediumNameBox.y)
        if (width >= 390) {
          const shortRow = table.locator(`tr[data-student-id="${studentIds[2]}"]`)
          const shortName = await shortRow
            .getByRole('button', { name: 'Eli', exact: true })
            .boundingBox()
          const shortBadge = await shortRow.locator('.attendance-group-mobile').boundingBox()
          const shortTeacher = await shortRow.locator('.attendance-teacher-mobile').boundingBox()
          const shortMarks = await shortRow.getByRole('group').boundingBox()
          if (!shortName || !shortBadge || !shortTeacher || !shortMarks)
            throw new Error('Short row is hidden')
          const nameCenter = shortName.y + shortName.height / 2
          expect(Math.abs(nameCenter - shortBadge.y - shortBadge.height / 2)).toBeLessThan(2)
          expect(Math.abs(nameCenter - shortTeacher.y - shortTeacher.height / 2)).toBeLessThan(2)
          expect(Math.abs(nameCenter - shortMarks.y - shortMarks.height / 2)).toBeLessThan(2)
        }
      }
      for (const trigger of await toolbar.locator('.table-control-trigger').all()) {
        const bounds = await trigger.boundingBox()
        if (!bounds) throw new Error('Attendance table control is hidden')
        expect(bounds.width).toBeGreaterThanOrEqual(44)
        expect(bounds.height).toBeGreaterThanOrEqual(44)
        expect(
          Math.abs(bounds.y + bounds.height / 2 - titleBox.y - titleBox.height / 2),
        ).toBeLessThan(2)
        if (ar) expect(bounds.x + bounds.width).toBeLessThanOrEqual(titleBox.x)
        else expect(bounds.x).toBeGreaterThanOrEqual(titleBox.x + titleBox.width)
      }
      await expect(marks).toHaveCount(1)
      for (const control of [marks, correct]) {
        const bounds = await control.boundingBox()
        if (!bounds) throw new Error('Attendance row control is hidden')
        expect(bounds.width).toBeGreaterThanOrEqual(44)
        expect(bounds.height).toBeGreaterThanOrEqual(44)
      }
      expect(await table.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(
        true,
      )
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
        width,
      )
    }
    const search = page.getByRole('searchbox')
    await search.fill(longName)
    await expect(table.locator('tbody tr')).toHaveCount(1)
    await expect(name).toBeVisible()
    await expect(rowTeacher).toBeVisible()
    await expect(marks).toHaveCount(1)
    await search.clear()
    await search.blur()
  }
  if (mobile) {
    await page.setViewportSize({ width: 390, height: 844 })
    await toolbar.evaluate((element) => element.closest('section')?.scrollIntoView())
    await mkdir('.artifacts/verification', { recursive: true })
    await page.screenshot({
      path: '.artifacts/verification/attendance-table-toolbar-ar.png',
      scale: 'css',
    })
  }
  expect(writes).toEqual([])
})

test(
  'course list controls share the heading row at the opposite edge',
  { tag: '@offline' },
  async ({ page }, testInfo) => {
    const { writes } = await syntheticTables(page)
    await page.goto('/?page=app&view=courses')
    const table = page.locator('.course-list-table')
    await expect(table).toBeVisible()
    await offlineCheckpoint(page)
    const widths = testInfo.project.name === 'mobile' ? [320, 390, 430] : [1280]
    for (const ar of [false, true]) {
      if (ar) await clickAccountAction(page, 'العربية')
      const title = page.getByRole('heading', { name: ar ? 'الدورات' : 'Courses', exact: true })
      const filter = page.getByRole('button', { name: ar ? 'خيارات التصفية' : 'Filter options' })
      const sort = page.getByRole('button', { name: ar ? 'خيارات الفرز' : 'Sort options' })
      const create = page.getByRole('button', { name: ar ? 'إنشاء دورة' : 'Create course' })
      await expect(title).toBeVisible()
      for (const width of widths) {
        await page.setViewportSize({ width, height: 844 })
        const heading = await title.boundingBox()
        const createButton = await create.boundingBox()
        if (!heading || !createButton) throw new Error('Courses heading or Create course is hidden')
        for (const trigger of [filter, sort]) {
          const button = await trigger.boundingBox()
          if (!button) throw new Error('Course table control is hidden')
          expect(button.width).toBeGreaterThanOrEqual(44)
          expect(button.height).toBeGreaterThanOrEqual(44)
          expect(button.y).toBeLessThan(heading.y + heading.height)
          expect(button.y + button.height).toBeLessThanOrEqual(createButton.y)
          if (ar) expect(button.x + button.width).toBeLessThanOrEqual(heading.x)
          else expect(button.x).toBeGreaterThanOrEqual(heading.x + heading.width)
        }
        expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
          width,
        )
      }
      await expect(table.locator('caption')).toHaveCount(0)
      await sort.click()
      await expect(
        page.getByRole('dialog', { name: ar ? 'خيارات الفرز' : 'Sort options' }),
      ).toBeVisible()
      await page.keyboard.press('Escape')
      await filter.click()
      await page.getByLabel(ar ? 'إضافة تصفية' : 'Add filter').selectOption('status')
      await page
        .getByLabel(ar ? 'تصفية الحالة' : 'Filter Status', { exact: true })
        .selectOption('2')
      await expect(table.locator('tbody tr')).toHaveText(/Zebra course/)
      await page.reload()
      await expect(table.locator('tbody tr')).toHaveCount(1)
      await expect(filter.locator('.table-control-count')).toHaveText('1')
      await filter.click()
      await page.getByRole('button', { name: ar ? 'مسح التصفية' : 'Clear filters' }).click()
      await expect(table.locator('tbody tr')).toHaveCount(2)
      await page.keyboard.press('Escape')
    }
    expect(writes).toEqual([])
  },
)

test(
  'student portal calendar shows read-only attendance by month and day',
  { tag: ['@offline', '@landscape'] },
  async ({ page }, info) => {
    const { writes } = await syntheticTables(page, 'student')
    await page.goto('/?page=app')
    await expect(page.locator('.student-welcome p')).toHaveCount(0)
    await offlineCheckpoint(page, 'signed-in')

    const viewport = page.viewportSize()!
    if (info.project.name === 'mobile') viewport.width = 320
    const table = page.locator('.student-calendar-grid')
    for (const ar of [false, true]) {
      await page.setViewportSize(viewport)
      if (ar) await clickAccountAction(page, 'العربية')
      const title = page.getByRole('heading', { name: ar ? 'حضوري' : 'My attendance' })
      const refresh = page.getByRole('button', { name: ar ? 'تحديث' : 'Refresh', exact: true })
      const details = page.locator('.student-calendar-details')
      const day = (date: string) =>
        table.getByRole('cell').filter({ has: page.locator(`time[datetime="${date}"]`) })
      await expect(day('2026-11-14')).toHaveAccessibleName(ar ? /غائب/ : /Absent/)
      await expect(day('2026-11-12')).toHaveAccessibleName(ar ? /حاضر/ : /Present/)
      await expect(day('2026-11-12').locator('[data-status="present"]')).toBeVisible()
      await expect(table.getByRole('button')).toHaveCount(0)
      await expect(details).toHaveCount(0)
      await expect(page.getByRole('radio')).toHaveCount(0)
      const months = page.locator('.student-calendar-month button')
      await months.first().click()
      await expect(day('2026-10-13')).toHaveAccessibleName(ar ? /غياب مبرر/ : /Excused/)
      await expect(details).toHaveCount(0)
      await expect(months.first()).toBeDisabled()
      await months.last().click()
      await expect(months.last()).toBeDisabled()
      const language = ar ? 'ar' : 'en'
      await title.evaluate((element) => element.scrollIntoView({ block: 'start' }))
      await info.attach(`student-calendar-${language}-top`, {
        body: await page.screenshot({ scale: 'css', animations: 'disabled' }),
        contentType: 'image/png',
      })
      await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight))
      await info.attach(`student-calendar-${language}-bottom`, {
        body: await page.screenshot({ scale: 'css', animations: 'disabled' }),
        contentType: 'image/png',
      })
      for (const width of [320, 360, 390, 1280]) {
        await page.setViewportSize({ width, height: 844 })
        await expect(title).toBeVisible()
        await expect(refresh).toHaveCount(0)
        await expect(title.locator('bdi')).toHaveText('Synthetic student')
        expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
          width,
        )
      }
    }
    expect(writes).toEqual([])
  },
)

test('multi-sort priority, URL state, and reset', async ({ page }, testInfo) => {
  const { writes } = await syntheticTables(page)
  await page.goto(`/?page=app&view=courses&course=${courseId}&courseView=points`)
  const table = page.locator('table')
  const names = table.locator('tbody tr td:first-child')
  const last = table.getByRole('button', { name: 'Sort by Last name', exact: true })
  const first = table.getByRole('button', { name: 'Sort by First name', exact: true })
  const desktop = testInfo.project.name === 'chromium'
  const startMultiSort = async () => {
    if (desktop) {
      await last.click()
      await expect(last).toHaveCSS('outline-style', 'none')
      await page.keyboard.press('Tab')
      await page.keyboard.press('Shift+Tab')
      await expect(last).not.toHaveCSS('outline-style', 'none')
      await first.click({ modifiers: ['Shift'] })
    } else {
      await sortFromToolbar(page, { column: 'last' })
      await sortFromToolbar(page, { column: 'first' })
    }
  }
  await startMultiSort()
  await expect(page.locator('.sort-pill').first()).toBeHidden()
  await page.getByRole('button', { name: 'Sort options' }).click()
  await expect(
    page.getByRole('button', { name: 'Reorder First name' }),
  ).toHaveAccessibleDescription(/Press Space/)
  await page.getByRole('button', { name: 'Sort help' }).click()
  await expect(page.getByText('Keyboard: Space to grab and drop', { exact: false })).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(page.getByText('Keyboard: Space to grab and drop', { exact: false })).toBeHidden()
  await expect(names).toHaveText(['Echo', 'Alpha', 'Charlie', 'Delta', 'Zulu'])
  if (desktop) {
    await expect(last.locator('.table-sort-priority')).toHaveText('1')
    await expect(first.locator('.table-sort-priority')).toHaveText('2')
    await expect(first.locator('..')).not.toHaveAttribute('aria-sort')
  }
  await page.reload()
  await expect(names).toHaveText(['Echo', 'Alpha', 'Charlie', 'Delta', 'Zulu'])
  await page.getByRole('button', { name: 'Sort options' }).click()
  await page
    .locator('.sort-toolbar')
    .evaluate((element) => element.scrollIntoView({ block: 'center' }))
  const source = await page.getByRole('button', { name: 'Reorder First name' }).boundingBox()
  const target = await page.locator('.sort-pill').first().boundingBox()
  if (!source || !target) throw new Error('Missing sort pills')
  await page.mouse.move(source.x + source.width / 2, source.y + source.height / 2)
  await page.mouse.down()
  await page.mouse.move(target.x + target.width / 2, target.y + target.height / 2, { steps: 12 })
  await expect(page.locator('.sort-pill').first()).toContainText('First name')
  await page.screenshot({
    path: `.artifacts/verification/sort-pills-drag-${testInfo.project.name}.png`,
  })
  const feedback = await page.locator('[data-dnd-dragging]').boundingBox()
  if (!feedback) throw new Error('Missing drag preview')
  expect(Math.abs(feedback.y - target.y)).toBeLessThan(4)
  expect(Math.abs(feedback.x - (target.x + target.width / 2 - source.width / 2))).toBeLessThan(4)
  await page.mouse.up()
  await expect(page.locator('.sort-pill').first()).toContainText('First name')
  await expect(names).toHaveText(['Alpha', 'Charlie', 'Delta', 'Echo', 'Zulu'])
  await page.reload()
  await page.getByRole('button', { name: 'Sort options' }).click()
  await expect(page.locator('.sort-pill').first()).toContainText('First name')
  await page.getByRole('button', { name: 'Reset sort' }).click()
  await page.getByRole('button', { name: 'Close', exact: true }).click()
  await startMultiSort()
  await page.getByRole('button', { name: 'Sort options' }).click()
  await mkdir('.artifacts/verification', { recursive: true })
  await page.screenshot({
    path: `.artifacts/verification/multi-sort-${testInfo.project.name}.png`,
    fullPage: true,
  })
  await page.getByRole('button', { name: 'Sort direction 2: Ascending' }).click()
  await expect(names).toHaveText(['Echo', 'Zulu', 'Delta', 'Charlie', 'Alpha'])
  const grip = page.getByRole('button', { name: 'Reorder First name' })
  await grip.focus()
  const currentPill = await grip.locator('..').boundingBox()
  const precedingPill = await page.locator('.sort-pill').first().boundingBox()
  if (!currentPill || !precedingPill) throw new Error('Missing keyboard sort targets')
  await page.keyboard.press('Space')
  await expect(grip.locator('..')).toHaveClass(/is-dragging/)
  await page.keyboard.press(
    Math.abs(currentPill.y - precedingPill.y) > currentPill.height / 2
      ? 'ArrowUp'
      : currentPill.x > precedingPill.x
        ? 'ArrowLeft'
        : 'ArrowRight',
  )
  await expect(page.locator('.sort-pill').first()).toContainText('First name')
  await page.keyboard.press('Space')
  await expect(page.locator('.sort-pill').first()).toContainText('First name')
  await expect(names).toHaveText(['Zulu', 'Echo', 'Delta', 'Charlie', 'Alpha'])
  await page.getByRole('button', { name: 'Remove sort 2' }).click()
  await page.getByLabel('Add column').selectOption('last')
  await page.getByRole('button', { name: 'Close', exact: true }).click()
  if (desktop) await first.click()
  await page.getByRole('button', { name: 'Sort options' }).click()
  if (!desktop) await page.getByRole('button', { name: 'Reset sort', exact: true }).click()
  await expect(page.locator('.sort-pill')).toHaveCount(0)
  await page.getByRole('button', { name: 'Reset sort', exact: true }).click()
  await expect(table.locator('.table-filter')).toHaveCount(0)
  await expect(names).toHaveText(['Zulu', 'Alpha', 'Charlie', 'Delta', 'Echo'])
  await page.reload()
  await expect(names).toHaveText(['Zulu', 'Alpha', 'Charlie', 'Delta', 'Echo'])
  const state = {
    coursePoints: {
      filters: [{ id: 'first', value: 'missing' }],
      sorting: [
        { id: 'first', desc: false },
        { id: 'first', desc: true },
        { id: 'enrolled', desc: false },
        { id: 'unknown', desc: false },
      ],
    },
  }
  const url = new URL(page.url())
  url.searchParams.set('tables', JSON.stringify(state))
  await page.goto(url.toString())
  await expect(names).toHaveText(['Alpha', 'Charlie', 'Delta', 'Echo', 'Zulu'])
  await page.getByRole('button', { name: 'Sort options' }).click()
  await expect(page.locator('.sort-pill')).toHaveCount(1)
  await expect(page.locator('.sort-pill').first()).toContainText('First name')
  await page.getByLabel('Add column').selectOption('last')
  await page.getByRole('button', { name: 'Close', exact: true }).click()
  await clickAccountAction(page, '\u0627\u0644\u0639\u0631\u0628\u064a\u0629')
  await page.getByRole('button', { name: 'خيارات الفرز' }).click()
  for (const width of [320, 390]) {
    await page.setViewportSize({ width, height: 844 })
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(
      true,
    )
    await page.screenshot({
      path: `.artifacts/verification/sort-popup-open-ar-${testInfo.project.name}-${width}.png`,
      fullPage: true,
    })
    await page.keyboard.press('Escape')
    await page.screenshot({
      path: `.artifacts/verification/sort-popup-closed-ar-${testInfo.project.name}-${width}.png`,
      fullPage: true,
    })
    await page.getByRole('button', { name: 'خيارات الفرز' }).click()
  }
  const rtlGrip = page.getByRole('button', { name: 'ترتيب اسم العائلة' })
  await expect(rtlGrip).toHaveAccessibleDescription(/اضغط مسافة/)
  await rtlGrip.focus()
  await page.keyboard.press('Space')
  await expect(rtlGrip.locator('..')).toHaveClass(/is-dragging/)
  await page.keyboard.press('ArrowUp')
  await expect(page.locator('.sort-pill').first()).not.toContainText('الاسم الأول')
  await page.keyboard.press('Escape')
  await expect(rtlGrip).toBeFocused()
  await expect(page.locator('.sort-pill').first()).toContainText('الاسم الأول')
  await page.keyboard.press('Space')
  await expect(rtlGrip.locator('..')).toHaveClass(/is-dragging/)
  await page.keyboard.press('ArrowUp')
  await expect(page.locator('.sort-pill').first()).not.toContainText('الاسم الأول')
  await page.keyboard.press('Space')
  await expect(rtlGrip).toBeFocused()
  await page.reload()
  await page.getByRole('button', { name: 'خيارات الفرز' }).click()
  await expect(page.locator('.sort-pill').first()).not.toContainText('الاسم الأول')
  await page
    .locator('.sort-toolbar')
    .evaluate((element) => element.scrollIntoView({ block: 'center' }))
  const firstGrip = page.locator('.sort-pill').first().locator('.sort-grip')
  const touchSource = await firstGrip.boundingBox()
  const touchTarget = await page.locator('.sort-pill').last().boundingBox()
  if (!touchSource || !touchTarget) throw new Error('Missing touch targets')
  const cdp = await page.context().newCDPSession(page)
  await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true })
  await cdp.send('Input.dispatchTouchEvent', {
    type: 'touchStart',
    touchPoints: [
      { x: touchSource.x + touchSource.width / 2, y: touchSource.y + touchSource.height / 2 },
    ],
  })
  await expect(firstGrip.locator('..')).toHaveClass(/is-dragging/)
  await cdp.send('Input.dispatchTouchEvent', {
    type: 'touchMove',
    touchPoints: [
      { x: touchTarget.x + touchTarget.width / 2, y: touchTarget.y + touchTarget.height / 2 },
    ],
  })
  await expect(page.locator('.sort-pill').first()).toContainText('الاسم الأول')
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
  await expect(page.locator('.sort-pill').first()).toContainText('الاسم الأول')
  await page.reload()
  await page.getByRole('button', { name: 'خيارات الفرز' }).click()
  await expect(page.locator('.sort-pill').first()).toContainText('الاسم الأول')
  await cdp.detach()
  expect(writes).toEqual([])
})

test(
  'teacher roster separates search matches by assignment',
  { tag: '@offline' },
  async ({ page }) => {
    const { snapshot } = await syntheticTables(page, 'teacher')
    snapshot.enrollments[1].teacherId = studentIds[4]
    snapshot.students[1].teacherId = studentIds[4]
    await page.goto('/?page=app&tab=roster&course=' + courseId)
    await offlineCheckpoint(page)
    for (const ar of [false, true]) {
      if (ar) await clickAccountAction(page, 'العربية')
      const search = page.getByRole('searchbox').first()
      await search.fill('Family')
      const rows = page.locator('.roster-students-table tbody tr')
      await expect(rows).toHaveCount(4)
      const other = page.getByRole('region', { name: ar ? 'طلاب آخرون' : 'Other students' })
      await expect(other.locator('tbody tr')).toHaveCount(1)
      await expect(other).toContainText('Alpha')
      await search.fill('Alpha')
      await expect(other).toBeVisible()
      await expect(rows).toHaveCount(1)
      await search.clear()
      await expect(other).toHaveCount(0)
      await expect(rows).toHaveCount(3)
    }
  },
)
