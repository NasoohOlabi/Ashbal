import { expectQueued, offlineCheckpoint } from './offlineCheckpoint'
import { expect, test, type Locator, type Page } from '@playwright/test'
import { makeEvent } from '../shared/ledger'
import { attendanceToday } from '../src/queryState'
import { courseId, mockSyntheticNotebook } from './syntheticNotebook'

const attendanceUrl = `/?page=app&tab=attendance&course=${courseId}`
const rosterUrl = `/?page=app&tab=roster&course=${courseId}`

async function useSearchLanguage(page: Page, mobile: boolean) {
  if (mobile) await page.setViewportSize({ width: 320, height: 720 })
  await page.addInitScript(
    (language) => localStorage.setItem('halaqa-language-preference', language),
    mobile ? 'ar' : 'en',
  )
  return (en: string, ar: string) => (mobile ? ar : en)
}

function studentRows(page: Page, regionName: string) {
  return page.getByRole('region', { name: regionName }).locator('tbody tr[data-student-id]')
}

function rowOrder(rows: Locator) {
  return rows.evaluateAll((elements) => elements.map((row) => row.getAttribute('data-student-id')))
}

test('Add pages uses attendance ranking for ambiguous student names', async ({
  page,
}, testInfo) => {
  const label = await useSearchLanguage(page, testInfo.project.name === 'mobile')
  const names = [label('Nora Amine', 'نور أمينة'), label('Nora Amin', 'نور أمين')]
  const { students, enrollments, events, teacher } = await mockSyntheticNotebook(page, { names })
  const previous = new Date(`${attendanceToday()}T12:00:00Z`)
  previous.setUTCDate(previous.getUTCDate() - 1)
  events.push(
    makeEvent(teacher.name, {
      kind: 'attendance',
      studentId: students[0].studentId,
      enrollmentId: enrollments[0].id,
      date: previous.toISOString().slice(0, 10),
      status: 'present',
    }),
  )
  await page.route('**/api/points/options', (route) =>
    route.fulfill({
      json: {
        students: students
          .map(({ studentId, name }) => ({ id: studentId, name, teacherId: null }))
          .reverse(),
        teachers: [],
        enrollments: enrollments.map((entry) => ({ ...entry, courseName: 'Synthetic course' })),
      },
    }),
  )
  await page.goto(`/?page=app&view=points&pointsAction=add&studentScope=all&course=${courseId}`)
  await page.locator('#points-student').fill(label('Nora', 'نور'))
  await expect(page.getByRole('option')).toHaveText(names)
})

test(
  'attendance uses prior presence in similar-name results and keeps rows still during marking',
  { tag: '@offline' },
  async ({ page }, testInfo) => {
    const label = await useSearchLanguage(page, testInfo.project.name === 'mobile')
    const attended = label('Nora Amine', 'نور أمينة')
    const other = label('Nora Amin', 'نور أمين')
    const { students, enrollments, events, teacher } = await mockSyntheticNotebook(page, {
      names: [attended, other],
    })
    events.push(
      makeEvent(teacher.name, {
        kind: 'attendance',
        studentId: students[1].studentId,
        enrollmentId: enrollments[1].id,
        date: attendanceToday(),
        status: 'absent',
      }),
    )
    // Open the following session so the fixture's Present and Absent marks are prior attendance.
    const nextSession = new Date(`${attendanceToday()}T12:00:00Z`)
    nextSession.setUTCDate(nextSession.getUTCDate() + 1)
    await page.goto(`${attendanceUrl}&date=${nextSession.toISOString().slice(0, 10)}`)

    const offline = await offlineCheckpoint(page)
    const rows = studentRows(page, label('Attendance list', 'قائمة الحضور'))
    const search = page.getByRole('searchbox', { name: label('Find a student', 'ابحث عن طالب') })
    await expect(rows).toHaveCount(2)
    await expect(rows.first()).toHaveAttribute('data-student-id', students[0].studentId)

    await search.fill(label('Nora', 'نور'))
    await expect(rows).toHaveCount(2)
    await expect(rows.first()).toHaveAttribute('data-student-id', students[0].studentId)

    await search.fill(other)
    await expect(rows).toHaveCount(2)
    await expect(rows.first()).toHaveAttribute('data-student-id', students[1].studentId)
    await search.fill(label('Nora', 'نور'))
    await expect(rows.first()).toHaveAttribute('data-student-id', students[0].studentId)

    const attendedPresent = rows
      .filter({ has: page.getByRole('button', { name: attended, exact: true }) })
      .getByRole('button', { name: label('present', 'حاضر'), exact: true })
    await expect(attendedPresent).toHaveAttribute('aria-pressed', 'false')
    await attendedPresent.click()
    await page
      .getByRole('button', { name: label('Record for this date', 'التسجيل لهذا التاريخ') })
      .click()
    await expect(attendedPresent).toHaveAttribute('aria-pressed', 'true')

    const present = rows
      .filter({ has: page.getByRole('button', { name: other, exact: true }) })
      .getByRole('button', { name: label('present', 'حاضر'), exact: true })
    await expect(present).toHaveAttribute('aria-pressed', 'false')
    await present.click()
    await expect(present).toHaveAttribute('aria-pressed', 'true')
    if (offline) await expectQueued(page, 2)
    else
      await expect(
        page.locator('[data-workspace-toast][data-kind="success"]:visible'),
      ).toBeVisible()
    expect(await rowOrder(rows)).toEqual(students.map((student) => student.studentId))

    await search.fill('')
    await expect(rows.first()).toHaveAttribute('data-student-id', students[0].studentId)
  },
)

test(
  'Session sorts by course Present count when recent marks are loaded separately',
  { tag: '@offline' },
  async ({ page }, testInfo) => {
    const label = await useSearchLanguage(page, testInfo.project.name === 'mobile')
    const names = [
      label('Amal Said', 'أمل سعيد'),
      label('Basma Said', 'بسمة سعيد'),
      label('Dina Said', 'دينا سعيد'),
      label('Hana Said', 'هناء سعيد'),
    ]
    const courses = [{ id: courseId, name: 'Synthetic course', open: true }]
    const { students, enrollments, events, teacher } = await mockSyntheticNotebook(page, {
      names,
      courses,
    })
    await page.addInitScript(() => {
      Object.defineProperty(navigator, 'connection', { value: { saveData: true } })
    })
    await page.route('**/api/notebook?focusView=session&**', (route) =>
      route.fulfill({
        json: {
          students,
          enrollments,
          events,
          teacher,
          courses,
          focus: {
            kind: 'session',
            recordedEnrollmentIds: enrollments.slice(0, 3).map(({ id }) => id),
            presentCountsByStudentId: {
              [students[0].studentId]: 2,
              [students[1].studentId]: 2,
              [students[2].studentId]: 10,
            },
          },
        },
      }),
    )
    await page.goto(attendanceUrl)
    const rows = studentRows(page, label('Attendance list', 'قائمة الحضور'))
    const order = [names[2], names[0], names[1], names[3]]
    await expect(rows.locator('.student-name-link')).toHaveText(order)
    if (await offlineCheckpoint(page, 'signed-in')) {
      await page.reload()
      await expect(page.getByText(label('Offline', 'غير متصل'), { exact: true })).toBeVisible()
      await expect(rows.locator('.student-name-link')).toHaveText(order)
    }
  },
)

test(
  'opening the fourth attendance search result promotes it for the same query after returning and reloading',
  { tag: '@offline' },
  async ({ page }, testInfo) => {
    const label = await useSearchLanguage(page, testInfo.project.name === 'mobile')
    const [unrelated, first, second, third, fourth] =
      testInfo.project.name === 'mobile'
        ? ['طالب تجريبي', 'ميرا أمل', 'ميرا بدر', 'ميرا جاد', 'ميرا دال']
        : ['Sample Student', 'Mira Abel', 'Mira Bell', 'Mira Cole', 'Mira Dale']
    const { students } = await mockSyntheticNotebook(page, {
      names: [unrelated, first, second, third, fourth],
    })
    await page.goto(attendanceUrl)

    await offlineCheckpoint(page)
    const rows = studentRows(page, label('Attendance list', 'قائمة الحضور'))
    const search = page.getByRole('searchbox', { name: label('Find a student', 'ابحث عن طالب') })
    await expect(rows).toHaveCount(5)
    const defaultOrder = await rowOrder(rows)
    const term = label('Mira', 'ميرا')
    await search.fill(term)
    await expect(rows).toHaveCount(4)
    await expect(rows.nth(3)).toHaveAttribute('data-student-id', students[4].studentId)
    await rows.nth(3).getByRole('button', { name: fourth, exact: true }).click()
    await expect(page.locator('.student-detail-name')).toHaveText(fourth)
    await page.clock.install()
    await page.clock.pauseAt(new Date(Date.now() + 1_000))
    await page
      .getByRole('button', { name: label('Back to attendance', 'العودة إلى الحضور'), exact: true })
      .filter({ visible: true })
      .click()

    await search.focus()
    await page.clock.runFor(20)
    await expect(search).toBeFocused()
    await page.clock.resume()
    await search.fill('')
    await expect(rows).toHaveCount(5)
    expect(await rowOrder(rows)).toEqual(defaultOrder)
    await search.fill(term)
    await expect(rows).toHaveCount(4)
    await expect(rows.first()).toHaveAttribute('data-student-id', students[4].studentId)
    await page.reload()
    await expect(search).toHaveValue(term)
    await expect(rows.first()).toHaveAttribute('data-student-id', students[4].studentId)
  },
)

test(
  'the Students list learns its own result choice and keeps it through an offline reload',
  { tag: '@offline' },
  async ({ context, page }, testInfo) => {
    const mobile = testInfo.project.name === 'mobile'
    const label = await useSearchLanguage(page, mobile)
    const unrelated = label('Sample Student', 'طالب تجريبي')
    const first = label('Mira Abel', 'ميرا أمل')
    const other = label('Mira Bell', 'ميرا بدر')
    const { students } = await mockSyntheticNotebook(page, { names: [unrelated, first, other] })
    await page.goto(rosterUrl)
    await page.evaluate(() => navigator.serviceWorker.ready)
    await page.reload()
    await expect
      .poll(() => page.evaluate(() => Boolean(navigator.serviceWorker.controller)))
      .toBe(true)
    await expect
      .poll(() => page.evaluate(() => Boolean(localStorage.getItem('halaqa-offline-access'))))
      .toBe(true)

    const rows = studentRows(page, label('Student list', 'قائمة الطلاب'))
    const search = page.getByRole('searchbox', { name: label('Find a student', 'ابحث عن طالب') })
    const term = label('Mira', 'ميرا')
    await expect(rows).toHaveCount(3)
    const defaultOrder = await rowOrder(rows)
    await search.fill(term)
    await expect(rows).toHaveCount(2)
    await expect(rows.nth(1)).toHaveAttribute('data-student-id', students[2].studentId)
    const openStudent = label('Open student', 'فتح الطالب')
    await rows
      .nth(1)
      .getByRole('button', {
        name: mobile ? `${openStudent}: ${other}` : openStudent,
        exact: true,
      })
      .click()
    await expect(page.locator('.student-detail-name')).toHaveText(other)
    await page
      .getByRole('button', { name: label('Back to students', 'العودة إلى الطلاب'), exact: true })
      .filter({ visible: true })
      .click()
    await search.fill('')
    await expect(rows).toHaveCount(3)
    expect(await rowOrder(rows)).toEqual(defaultOrder)

    await page.route('**/api/**', (route) => route.abort('internetdisconnected'))
    await context.setOffline(true)
    const offline = page.getByText(label('Offline', 'غير متصل'), { exact: true })
    await expect(offline).toBeVisible()
    await search.fill(term)
    await expect(rows.first()).toHaveAttribute('data-student-id', students[2].studentId)
    await page.reload()
    await expect(offline).toBeVisible()
    await expect(search).toHaveValue(term)
    await expect(rows.first()).toHaveAttribute('data-student-id', students[2].studentId)

    await page.goto(`${attendanceUrl}&q=${encodeURIComponent(term)}`)
    const attendance = studentRows(page, label('Attendance list', 'قائمة الحضور'))
    await expect(attendance).toHaveCount(2)
    await expect(attendance.first()).toHaveAttribute('data-student-id', students[1].studentId)
  },
)
