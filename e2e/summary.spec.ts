import { disconnect, offlineCheckpoint } from './offlineCheckpoint'
import { courseId, mockSyntheticNotebook } from './syntheticNotebook'
import { makeEvent } from '../shared/ledger'
import { clickAccountAction } from './profileActions'
import { expect, test, type Locator, type Page, type TestInfo } from '@playwright/test'
import { mkdir, readFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { unzipSync } from 'fflate'

test.use({ trace: 'off' })

async function downloadSummaryPng(
  page: Page,
  testInfo: TestInfo,
  button: Locator,
  filename: string,
  evidence: string,
) {
  const [download] = await Promise.all([page.waitForEvent('download'), button.click()])
  expect(download.suggestedFilename()).toBe(filename)
  const path = testInfo.outputPath(evidence)
  await download.saveAs(path)
  const png = await readFile(path)
  expect(png.subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a')
  const dimensions = await page.evaluate(async (encoded) => {
    const image = new Image()
    image.src = `data:image/png;base64,${encoded}`
    await image.decode()
    return [image.naturalWidth, image.naturalHeight]
  }, png.toString('base64'))
  expect(dimensions[0]).toBeGreaterThan(320)
  expect(dimensions[1]).toBeGreaterThan(150)
  await testInfo.attach(evidence, { path, contentType: 'image/png' })
  return png
}

async function expectChartLabelsToFit(chart: Locator) {
  await expect
    .poll(() =>
      chart.evaluate((element) => {
        const { left, right } = element.getBoundingClientRect()
        return [...element.querySelectorAll('time')].every((label) => {
          const labelBox = label.getBoundingClientRect()
          return labelBox.left >= left - 1 && labelBox.right <= right + 1
        })
      }),
    )
    .toBe(true)
}

async function expectTrendRow(chart: Locator) {
  await expect(chart.getByRole('list')).toHaveCount(1, { timeout: 1_000 })
  expect(
    await chart.getByRole('listitem').evaluateAll((days) => {
      const bottoms = days.map(
        (day) => day.querySelector('.summary-trend-bar')?.getBoundingClientRect().bottom,
      )
      return (
        new Set(bottoms).size === 1 &&
        days.every((day) => {
          const label = day.querySelector('time')
          if (!label) return false
          const range = document.createRange()
          range.selectNodeContents(label.querySelector('[aria-hidden]') ?? label)
          const text = range.getBoundingClientRect()
          const slot = day.getBoundingClientRect()
          return text.left >= slot.left && text.right <= slot.right
        })
      )
    }),
  ).toBe(true)
}

async function expectSummaryLayout(page: Page, ar: boolean, wide: boolean) {
  const sessions = await page
    .getByRole('region', { name: ar ? 'الغياب حسب الجلسة' : 'Absences by session' })
    .boundingBox()
  const totals = await page
    .getByRole('region', { name: ar ? 'نظرة عامة على الحضور' : 'Attendance overview' })
    .boundingBox()
  if (!sessions || !totals) throw new Error('Expected visible attendance sessions and totals')

  if (wide) {
    expect(totals.y).toBeLessThanOrEqual(sessions.y)
    const gap = ar
      ? sessions.x - (totals.x + totals.width)
      : totals.x - (sessions.x + sessions.width)
    expect(gap).toBeGreaterThan(0)
  } else {
    expect(totals.y).toBeGreaterThanOrEqual(sessions.y + sessions.height)
  }
}

async function openSummary(
  page: Page,
  role: 'administrator' | 'teacher',
  courseName = 'Course A',
  recording?: 'full' | 'compact',
) {
  const teacherId = '10000000-0000-4000-8000-000000000001'
  const studentId = '20000000-0000-4000-8000-000000000001'
  const secondId = '20000000-0000-4000-8000-000000000002'
  const courseA = '30000000-0000-4000-8000-000000000001'
  const courseB = '30000000-0000-4000-8000-000000000002'
  const courseEmpty = '30000000-0000-4000-8000-000000000003'
  const enrollA = '40000000-0000-4000-8000-000000000001'
  const enrollB = '40000000-0000-4000-8000-000000000002'
  const enrollInactive = '40000000-0000-4000-8000-000000000003'
  const sessionDay = '2020-01-01'
  const sameDay = '2020-01-01T04:12:00Z'
  const laterDay = '2020-01-01T22:01:00Z'
  const secondSession = '2020-01-02T04:14:00Z'
  const now = new Date().toISOString()
  const teacher = {
    role,
    id: teacherId,
    name: 'Admin',
    canRead: true,
    canWrite: role === 'administrator',
    expiresAt: null,
  }
  const students = [
    { kind: 'student', studentId, name: 'Synthetic Student', group: 'A', active: true },
    { kind: 'student', studentId: secondId, name: 'Former Student', group: 'B', active: false },
  ]
  const courses = [
    { id: courseA, name: courseName, open: true },
    { id: courseB, name: 'Course B', open: true },
    { id: courseEmpty, name: 'Empty Course', open: true },
  ]
  const enrollments = [
    { id: enrollA, courseId: courseA, studentId, active: true },
    { id: enrollB, courseId: courseB, studentId, active: true },
    { id: enrollInactive, courseId: courseA, studentId: secondId, active: false },
  ].map((entry) => ({
    ...entry,
    level: '',
    practical: null,
    theory: null,
    handbookReceived: false,
  }))
  const event = (number: number, payload: object, receivedAt = '') => ({
    id: `50000000-0000-4000-8000-${String(number).padStart(12, '0')}`,
    actor: 'Admin',
    clientTime: now,
    receivedAt,
    payload,
  })
  const events = [
    event(
      1,
      {
        kind: 'attendance',
        studentId,
        enrollmentId: enrollA,
        date: sessionDay,
        status: 'late',
      },
      recording ? sameDay : '',
    ),
    event(
      2,
      {
        kind: 'attendance',
        studentId,
        enrollmentId: enrollA,
        date: sessionDay,
        status: 'absent',
      },
      recording ? '2020-01-01T04:13:00Z' : '',
    ),
    event(
      3,
      {
        kind: 'reversal',
        targetId: '50000000-0000-4000-8000-000000000002',
        reason: 'Correction',
      },
      recording ? '2020-01-02T10:00:00Z' : '',
    ),
    event(
      4,
      {
        kind: 'attendance',
        studentId: secondId,
        enrollmentId: enrollInactive,
        date: recording ? sessionDay : '2026-11-01',
        status: 'excused',
      },
      recording ? '2020-01-01T04:12:42Z' : '',
    ),
    event(5, {
      kind: 'attendance',
      studentId,
      enrollmentId: enrollB,
      date: '2020-01-01',
      status: 'absent',
    }),
    event(6, { kind: 'attendance', studentId, date: '2019-01-01', status: 'present' }),
    event(7, { kind: 'note', studentId, date: '2020-01-01', tags: ['old'], text: 'Old note' }),
    event(8, { kind: 'note', studentId, date: '2026-11-01', tags: ['new'], text: 'New note' }),
    event(
      9,
      {
        kind: 'attendance',
        studentId,
        enrollmentId: enrollA,
        date: '2020-01-02',
        status: 'present',
      },
      recording ? secondSession : '',
    ),
    ...Array.from({ length: 6 }, (_, index) =>
      event(10 + index, {
        kind: 'attendance',
        studentId,
        enrollmentId: enrollB,
        date: `2021-01-0${index + 1}`,
        status: 'present',
      }),
    ),
  ]
  const minute = (iso: string) => Date.parse(iso) / 60_000
  if (recording) {
    // Extend course B to 15 sessions without changing the latest recording day.
    for (let day = 23; day <= 31; day++) {
      events.push(
        event(500 + day, {
          kind: 'attendance',
          studentId,
          enrollmentId: enrollB,
          date: '2020-12-' + day,
          status: 'present',
        }),
      )
    }
    const mark = (studentId: string, enrollmentId: string, status: string | null) => ({
      kind: 'attendance',
      studentId,
      enrollmentId,
      date: sessionDay,
      status,
    })
    for (const [id, name] of [
      [3, 'Corrected Student'],
      [4, 'Cleared Student'],
    ] as const) {
      const suffix = String(id).padStart(12, '0')
      const studentId = `20000000-0000-4000-8000-${suffix}`
      const enrollmentId = `40000000-0000-4000-8000-00000000001${id}`
      students.push({ kind: 'student', studentId, name, group: 'A', active: true })
      enrollments.push({ ...enrollments[0], id: enrollmentId, studentId })
      events.push(
        event(id * 10, mark(studentId, enrollmentId, 'present'), '2020-01-01T04:15:00Z'),
        event(id * 10 + 1, mark(studentId, enrollmentId, id === 3 ? 'absent' : null), laterDay),
      )
    }
    for (const [id, name, receivedAt] of [
      [5, 'Later Student', '2020-01-01T04:19:00Z'],
      [6, 'Next Window Student', '2020-01-01T04:20:00Z'],
    ] as const) {
      const suffix = String(id).padStart(12, '0')
      const studentId = `20000000-0000-4000-8000-${suffix}`
      const enrollmentId = `40000000-0000-4000-8000-00000000001${id}`
      students.push({ kind: 'student', studentId, name, group: 'A', active: true })
      enrollments.push({ ...enrollments[0], id: enrollmentId, studentId })
      events.push(event(id * 10, mark(studentId, enrollmentId, 'present'), receivedAt))
    }
    for (let index = 0; index < 12; index++) {
      const suffix = String(100 + index).padStart(12, '0')
      const studentId = `20000000-0000-4000-8000-${suffix}`
      const enrollmentId = `40000000-0000-4000-8000-${suffix}`
      students.push({
        kind: 'student',
        studentId,
        name: `Synthetic peer ${index}`,
        group: 'A',
        active: true,
      })
      enrollments.push({ ...enrollments[1], id: enrollmentId, studentId })
      events.push(
        event(
          100 + index,
          { ...mark(studentId, enrollmentId, 'present'), date: '2021-01-06' },
          index === 11
            ? '2021-01-06T22:41:00Z'
            : new Date(Date.parse('2021-01-06T07:30:00Z') + index * 600_000).toISOString(),
        ),
      )
    }
  }
  if (role === 'teacher') {
    for (let i = 3; i <= 24; i++) {
      const suffix = String(i).padStart(12, '0')
      const studentId = `20000000-0000-4000-8000-${suffix}`
      students.push({
        kind: 'student',
        studentId,
        name: `Peer ${suffix.slice(-2)}`,
        group: 'A',
        active: true,
      })
      enrollments.push({ ...enrollments[0], id: `41000000-0000-4000-8000-${suffix}`, studentId })
      if (i <= 5) {
        for (let day = 1; day <= 4; day++) {
          events.push(
            event(i * 10 + day, {
              kind: 'attendance',
              studentId,
              enrollmentId: `41000000-0000-4000-8000-${suffix}`,
              date: `2026-02-0${day}`,
              status: day <= i - 2 ? 'present' : 'absent',
            }),
          )
        }
      }
    }
    students[1].active = true
  }
  await page.route('**/api/auth/**', (route) =>
    route.fulfill({
      json: {
        user: {
          id: teacherId,
          name: 'Admin',
          email: 'admin@example.test',
          emailVerified: true,
          createdAt: now,
          updatedAt: now,
        },
        session: {
          id: 'session',
          userId: teacherId,
          token: 'synthetic',
          expiresAt: new Date(Date.now() + 3600000).toISOString(),
          createdAt: now,
          updatedAt: now,
        },
      },
    }),
  )
  await page.route('**/api/**', (route) => {
    const url = new URL(route.request().url())
    if (url.pathname.startsWith('/api/auth/')) return route.fallback()
    if (url.pathname === '/api/me') return route.fulfill({ json: { account: teacher } })
    if (
      recording === 'compact' &&
      url.pathname === '/api/notebook' &&
      url.searchParams.get('focusView') === 'summary' &&
      url.searchParams.get('focusCourse') === courseA
    ) {
      return route.fulfill({
        json: {
          teacher,
          students,
          courses,
          enrollments,
          events: [],
          focus: {
            kind: 'summary',
            summary: {
              dates: [sessionDay, '2020-01-02'],
              students: students.map((student) => student.studentId),
              enrollments: [
                enrollA,
                enrollInactive,
                enrollments[3].id,
                enrollments[5].id,
                enrollments[6].id,
              ],
              marks: [
                [0, 0, [0, 3]],
                [1, 1, [2]],
                [2, 2, [1]],
                [4, 3, [0]],
                [5, 4, [0]],
              ],
              receivedMinutes: [
                [minute(sameDay), minute(secondSession)],
                [minute(sameDay)],
                [minute(laterDay)],
                [minute('2020-01-01T04:19:00Z')],
                [minute('2020-01-01T04:20:00Z')],
              ],
              notes: [],
            },
          },
        },
      })
    }
    return route.fulfill({ json: { teacher, students, courses, enrollments, events } })
  })
  await page.goto(
    `/?page=app&view=notebook&tab=summary&course=${courseA}&from=2026-12-01&to=2020-01-01&date=2026-11-01&q=missing&group=missing&student=${secondId}&all=0`,
  )
  return { courseA, courseB, courseEmpty }
}

for (const ar of [false, true]) {
  for (const recording of ['full', 'compact'] as const) {
    const title = `attendance recording minutes in ${ar ? 'Arabic' : 'English'} (${recording})`
    const tag = recording === 'full' ? '@offline' : []
    test(title, { tag }, async ({ page, hasTouch }, testInfo) => {
      if (testInfo.project.name === 'mobile')
        await page.setViewportSize({ width: 320, height: 800 })
      await page.addInitScript(
        ({ ar, recording }) => {
          if (ar) {
            localStorage.setItem('halaqa-language-preference', 'ar')
            localStorage.setItem('halaqa-theme', 'dark')
          }
          if (recording === 'compact')
            Object.defineProperty(navigator, 'connection', { value: { saveData: true } })
        },
        { ar, recording },
      )
      const { courseB } = await openSummary(page, 'administrator', 'Course A', recording)
      const histogram = page.getByRole('region', {
        name: ar ? 'الحضور حسب عدد الأيام' : 'Attendance by days present',
      })
      const bucket = (days: number, students: number) =>
        ar
          ? `أيام الحضور: ${days}، عدد الطلاب: ${students}`
          : `Days present: ${days}, students: ${students}`
      await expect(histogram.getByRole('listitem')).toHaveCount(2)
      await expect(histogram.getByRole('listitem').first()).toHaveAccessibleName(bucket(2, 1))
      await expect(histogram.getByRole('listitem').last()).toHaveAccessibleName(bucket(1, 2))
      const chart = page.getByRole('region', {
        name: ar ? 'الحضور حسب وقت التسجيل' : 'Attendance by recording time',
      })
      const picker = chart.getByLabel(ar ? 'يوم الجلسة' : 'Session day')
      await expect(picker).toHaveValue('2020-01-02')
      await expect(chart.getByText(ar ? 'الوسيط 06:14' : 'Median 06:14')).toBeVisible()
      await expect(chart.getByText('06:10–06:19', { exact: true })).toBeVisible()
      if (recording === 'full') await offlineCheckpoint(page)
      const trend = page.getByRole('region', {
        name: ar ? 'الحضور حسب التاريخ' : 'Attendance by date',
      })
      const histogramDownload = histogram.getByRole('button', {
        name: ar
          ? 'تنزيل الحضور حسب عدد الأيام كصورة PNG'
          : 'Download attendance by days present as PNG',
      })
      const histogramFilename = 'attendance-by-days-present.png'
      const originalHistogram =
        recording === 'full'
          ? await downloadSummaryPng(
              page,
              testInfo,
              histogramDownload,
              histogramFilename,
              'days-present-course-a.png',
            )
          : undefined
      if (recording === 'full') {
        const download = trend.getByRole('button', {
          name: ar ? 'تنزيل الحضور حسب التاريخ كصورة PNG' : 'Download attendance by date as PNG',
        })
        const trendFilename = 'attendance-by-date.png'
        const total = await downloadSummaryPng(page, testInfo, download, trendFilename, 'total.png')
        await trend.getByRole('button', { name: ar ? 'التفصيل' : 'Breakdown', exact: true }).click()
        const breakdown = await downloadSummaryPng(
          page,
          testInfo,
          trend.getByRole('button', {
            name: ar
              ? 'تنزيل تفصيل الحضور حسب التاريخ كصورة PNG'
              : 'Download attendance breakdown by date as PNG',
          }),
          'attendance-by-date-breakdown.png',
          'breakdown.png',
        )
        expect(breakdown.equals(total)).toBe(false)
        await trend.getByRole('button', { name: ar ? 'الكل' : 'Total', exact: true }).click()
      }
      const attendanceDate = page.getByLabel(ar ? 'تاريخ الحضور' : 'Attendance date', {
        exact: true,
      })
      await expect(attendanceDate).toHaveValue('2020-01-02')
      await attendanceDate.selectOption('2020-01-01')
      await expect(picker).toHaveValue('2020-01-01')
      await attendanceDate.selectOption('2020-01-02')
      await trend.getByRole('button', { name: /2020-01-01/ }).click()
      await expect(attendanceDate).toHaveValue('2020-01-01')
      await expect(picker).toHaveValue('2020-01-01')
      await expect(page).toHaveURL(/recordingDay=2020-01-01/)
      const recordingTable = chart.getByRole('table')
      const windowButtons = recordingTable.getByRole('button')
      await expect(windowButtons).toHaveCount(3)
      const firstWindow = windowButtons.filter({ hasText: '06:10–06:19' })
      const nextWindow = windowButtons.filter({ hasText: '06:20–06:29' })
      const laterDay = windowButtons.filter({ hasText: '00:00–00:09' })
      const count = recordingTable
        .getByRole('row')
        .filter({ hasText: '06:10–06:19' })
        .getByRole('cell', { name: '3', exact: true })
      await expect(count).toBeVisible()
      await expect(
        recordingTable.getByRole('row').filter({ hasText: '00:00–00:09' }).getByText('1', {
          exact: true,
        }),
      ).toBeVisible()
      await expect(
        recordingTable.getByRole('row').filter({ hasText: '00:00–00:09' }).getByText('2020-01-02', {
          exact: true,
        }),
      ).toBeVisible()
      await expect(chart.getByText('12:00–12:09', { exact: true })).toHaveCount(0)
      await expect(recordingTable.getByText('Synthetic Student', { exact: true })).toBeHidden()
      await expect(firstWindow).toHaveAttribute('aria-expanded', 'false')
      const target = await firstWindow.boundingBox()
      if (!target) throw new Error('Expected the recording window button')
      expect(target.width).toBeGreaterThanOrEqual(44)
      expect(target.height).toBeGreaterThanOrEqual(44)
      if (hasTouch) await count.tap()
      else await firstWindow.press('Enter')
      await expect(firstWindow).toHaveAttribute('aria-expanded', 'true')
      const exactTimes = recordingTable.getByRole('heading')
      await expect(exactTimes).toHaveText(['06:12', '06:19'])
      const groups = recordingTable.getByRole('list')
      const firstMinute = groups.first().getByRole('listitem')
      await expect(firstMinute).toHaveCount(2)
      await expect(firstMinute.filter({ hasText: 'Synthetic Student' })).toContainText(
        ar ? 'حاضر' : /present/i,
      )
      await expect(firstMinute.filter({ hasText: 'Former Student' })).toContainText(
        ar ? 'معذور' : /excused/i,
      )
      await expect(groups.nth(1).getByRole('listitem')).toHaveText(/Later Student/)
      await expect(recordingTable.getByText('Next Window Student', { exact: true })).toBeHidden()
      await expect(recordingTable.getByText('Corrected Student', { exact: true })).toBeHidden()
      await chart.screenshot({ path: testInfo.outputPath('attendance-recording-students.png') })
      if (hasTouch) await firstWindow.tap()
      else await firstWindow.press('Space')
      await expect(firstWindow).toHaveAttribute('aria-expanded', 'false')
      const members = recordingTable.getByRole('listitem')
      await nextWindow.click()
      await expect(exactTimes).toHaveText(['06:20'])
      await expect(members).toHaveText(/Next Window Student/)
      await laterDay.click()
      await expect(exactTimes).toHaveText(['00:01'])
      await expect(members).toHaveCount(1)
      await expect(members.filter({ hasText: 'Corrected Student' })).toContainText(
        ar ? 'غائب' : /absent/i,
      )
      await expect(recordingTable.getByText('Cleared Student', { exact: true })).toBeHidden()
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
        true,
      )
      await picker.selectOption('2020-01-02')
      await expect(recordingTable.getByText('Corrected Student', { exact: true })).toBeHidden()
      await picker.selectOption('2020-01-01')
      await expect(laterDay).toHaveAttribute('aria-expanded', 'false')
      await page.reload()
      await expect(picker).toHaveValue('2020-01-01')
      await expect(laterDay).toBeVisible()
      await picker.selectOption('2020-01-02')
      await page.getByLabel(ar ? 'تغيير الدورة' : 'Change course').click()
      await page.getByRole('button', { name: 'Course B', exact: true }).click()
      await expect(page).toHaveURL(new RegExp(`course=${courseB}`))
      const weekdays = page.getByRole('region', {
        name: ar ? 'الحضور حسب أيام الأسبوع' : 'Attendance by weekday',
      })
      const fullDay = ar ? 'السبت' : 'Saturday'
      const day = weekdays.getByRole('button', { name: new RegExp(`^${fullDay} ·`) })
      const dayDetails = page.getByRole('dialog', { name: fullDay, exact: true })
      await expect(weekdays.getByRole('button')).toHaveCount(7)
      await expect(day).toContainText(ar ? 'سبت' : 'Sat')
      if (hasTouch) await day.tap()
      else await day.hover()
      await expect(dayDetails).toBeInViewport()
      await expect(dayDetails.getByText(fullDay, { exact: true })).toBeVisible()
      await page.screenshot({ path: testInfo.outputPath('weekday-full-name.png') })
      if (hasTouch) await day.tap()
      else await weekdays.getByRole('heading').hover()
      await expect(dayDetails).toBeHidden()
      if (!hasTouch) {
        await day.press('Enter')
        await expect(dayDetails).toBeVisible()
        await page.keyboard.press('Escape')
        await expect(dayDetails).toBeHidden()
      }
      const buckets = histogram.getByRole('listitem')
      await expect(buckets).toHaveCount(15)
      await expect(buckets.first()).toHaveAccessibleName(bucket(15, 1))
      await expect(buckets.nth(1)).toHaveAccessibleName(bucket(14, 0))
      await expect(buckets.last()).toHaveAccessibleName(bucket(1, 12))
      if (originalHistogram) {
        const newHistogram = await downloadSummaryPng(
          page,
          testInfo,
          histogramDownload,
          histogramFilename,
          'days-present-course-b.png',
        )
        expect(newHistogram.equals(originalHistogram)).toBe(false)
        const download = trend.getByRole('button', { name: /PNG/ })
        const total = await downloadSummaryPng(
          page,
          testInfo,
          download,
          'attendance-by-date.png',
          'total-15.png',
        )
        await trend.getByRole('button', { name: ar ? 'التفصيل' : 'Breakdown', exact: true }).click()
        const detailed = await downloadSummaryPng(
          page,
          testInfo,
          download,
          'attendance-by-date-breakdown.png',
          'breakdown-15.png',
        )
        for (const png of [newHistogram, total, detailed]) {
          expect(png.readUInt32BE(16)).toBeGreaterThanOrEqual(15 * 90)
          expect(png.readUInt32BE(20)).toBeLessThan(450)
        }
        // Sample inside each bar, away from the legend and the trend line.
        const colors = await page.evaluate(
          async ({ encoded, ar }) => {
            const image = new Image()
            image.src = 'data:image/png;base64,' + encoded
            await image.decode()
            const canvas = document.createElement('canvas')
            canvas.width = image.width
            canvas.height = image.height
            const ctx = canvas.getContext('2d')!
            ctx.drawImage(image, 0, 0)
            return Array.from({ length: 15 }, (_, i) => {
              const x = 36 + ((i + 0.5) * (image.width - 72)) / 15
              return Array.from(ctx.getImageData(ar ? image.width - x : x, 283, 1, 1).data).slice(
                0,
                3,
              )
            })
          },
          { encoded: detailed.toString('base64'), ar },
        )
        expect(colors[0]).toEqual([161, 98, 7])
        expect(colors[1]).toEqual([33, 131, 108])
        expect(colors.slice(2)).toEqual(Array(13).fill([22, 101, 52]))
      }
      expect(
        await buckets.evaluateAll((items, ar) => {
          const first = items[0].getBoundingClientRect()
          const last = items[items.length - 1].getBoundingClientRect()
          return ar ? first.left > last.left : first.right < last.right
        }, ar),
      ).toBe(true)
      await histogram.evaluate((element) => element.scrollIntoView({ block: 'center' }))
      await histogram.screenshot({ path: testInfo.outputPath('attendance-histogram.png') })
      await expect(picker).toHaveValue('2021-01-06')
      await expect(chart.getByText('06:10–06:19', { exact: true })).toHaveCount(0)
      await expect(windowButtons).toHaveCount(6)
      await expect(windowButtons.first()).toContainText('09:30–09:39')
      const next = chart.getByRole('button', { name: ar ? /التالية/ : /Next/ })
      const previous = chart.getByRole('button', { name: ar ? /السابقة/ : /Previous/ })
      await expect(previous).toBeDisabled()
      await next.click()
      await expect(windowButtons).toHaveCount(6)
      await expect(windowButtons.first()).toContainText('10:30–10:39')
      await expect(recordingTable.getByText('2021-01-07', { exact: true })).toBeVisible()
      await expect(next).toBeDisabled()
      await windowButtons.last().click()
      await expect(exactTimes).toHaveText(['00:41'])
      await expect(members).toHaveCount(1)
      await expect(members.first()).toContainText('Synthetic peer 11')
      await expectChartLabelsToFit(chart)
      if (testInfo.project.name === 'mobile') {
        await page.setViewportSize({ width: 360, height: 800 })
        await expectChartLabelsToFit(chart)
      }
      await chart.screenshot({ path: testInfo.outputPath('attendance-recording-time-page.png') })
      await previous.click()
      await expect(windowButtons.first()).toContainText('09:30–09:39')
      await expect(members).toHaveCount(0)
    })
  }

  test(`dawn ranking filters and downloads PDF in ${ar ? 'Arabic' : 'English'}`, async ({
    page,
  }, testInfo) => {
    if (testInfo.project.name === 'mobile') await page.setViewportSize({ width: 320, height: 800 })
    if (ar) await page.addInitScript(() => localStorage.setItem('halaqa-language-preference', 'ar'))
    const { courseB } = await openSummary(page, 'teacher', 'رجال الفجر')
    const attendance = Array.from({ length: 26 }, (_, index) => ({
      rank: index + 1,
      name: `${ar ? 'طالب تجريبي' : 'Synthetic learner'} ${index + 1}`,
      presentDays: index < 16 ? 27 : 4,
    }))
    let failOnce = true
    await page.route('**/api/dawn-report', async (route) => {
      if (failOnce) {
        failOnce = false
        await route.fulfill({ status: 503, json: { error: 'Unavailable' } })
      } else {
        await route.fulfill({ json: { attendance } })
      }
    })
    const trigger = page.getByRole('button', {
      name: ar ? 'تصدير ترتيب الحضور PDF' : 'Export attendance ranking PDF',
    })
    const triggerBox = await trigger.boundingBox()
    const titleBox = await page
      .getByRole('heading', { name: ar ? 'نظرة عامة على الحضور' : 'Attendance overview' })
      .boundingBox()
    if (!triggerBox || !titleBox)
      throw new Error('Expected the ranking action in the summary toolbar')
    expect(triggerBox.width).toBeGreaterThanOrEqual(44)
    expect(triggerBox.height).toBeGreaterThanOrEqual(44)
    expect(triggerBox.y).toBeLessThan(titleBox.y + titleBox.height)
    expect(triggerBox.y + triggerBox.height).toBeGreaterThan(titleBox.y)
    await trigger.click()
    await page.getByRole('button', { name: ar ? 'إعادة المحاولة' : 'Retry' }).click()
    const count = page.getByRole('textbox', {
      name: ar ? 'عدد مرات الحضور' : 'Exact present count',
    })
    const downloadButton = page.getByRole('button', { name: ar ? 'تنزيل PDF' : 'Download PDF' })
    await expect(downloadButton).toBeEnabled()
    await count.fill(ar ? '٢٧' : '27')
    await expect(page.getByText(ar ? 'النتائج: ١٦' : 'Matching rows: 16')).toBeVisible()
    const [filtered] = await Promise.all([page.waitForEvent('download'), downloadButton.click()])
    const filteredPath = testInfo.outputPath('dawn-attendance-filtered.pdf')
    await filtered.saveAs(filteredPath)
    const filteredContent = (await readFile(filteredPath)).toString('latin1')
    // Sixteen rows fit below one 27-day chart, but overflow below two.
    expect(filteredContent.match(/\/Type \/Page\b/g)).toHaveLength(1)
    await count.fill('0')
    await expect(downloadButton).toBeDisabled()
    await expect(page.getByText(ar ? 'لا توجد نتائج مطابقة.' : 'No matching rows.')).toBeVisible()
    await count.fill('three')
    await expect(count).toHaveAttribute('aria-invalid', 'true')
    await expect(downloadButton).toBeDisabled()
    await count.clear()
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      await page.evaluate(() => innerWidth),
    )
    await page.clock.setFixedTime(new Date('2026-11-30T21:21:40.123Z'))
    const [pdf] = await Promise.all([page.waitForEvent('download'), downloadButton.click()])
    const filenameTitle = ar ? 'ترتيب حضور رجال الفجر' : 'Dawn attendance ranking'
    expect(pdf.suggestedFilename()).toBe(`${filenameTitle} - 2026-12-01 00-21-40.123.pdf`)
    const path = testInfo.outputPath('dawn-attendance.pdf')
    await pdf.saveAs(path)
    const content = (await readFile(path)).toString('latin1')
    expect(content.startsWith('%PDF-')).toBe(true)
    expect(content.match(/\/Type \/Page\b/g)).toHaveLength(2)
    await page.clock.setFixedTime(new Date('2026-11-30T21:21:40.124Z'))
    const [repeat] = await Promise.all([page.waitForEvent('download'), downloadButton.click()])
    expect(repeat.suggestedFilename()).toBe(`${filenameTitle} - 2026-12-01 00-21-40.124.pdf`)
    await page.keyboard.press('Escape')
    await expect(count).toBeHidden()
    await expect(trigger).toBeFocused()
    await page.goto(`/?page=app&view=notebook&tab=summary&course=${courseB}`)
    await expect(trigger).toHaveCount(0)
  })
}

test(
  'summary counts all dates for the selected course and ignores saved filters',
  { tag: '@offline' },
  async ({ page }, testInfo) => {
    const wide = testInfo.project.name === 'chromium'
    await page.setViewportSize(wide ? { width: 1920, height: 1000 } : { width: 320, height: 800 })
    await page.addInitScript(() => {
      Object.defineProperty(navigator, 'canShare', { value: () => false })
    })
    await openSummary(page, 'administrator')
    await expect(page.getByRole('region', { name: 'Attendance by date' })).toBeVisible()
    await offlineCheckpoint(page)
    await expectSummaryLayout(page, false, wide)
    const trend = page.getByRole('region', { name: 'Attendance by date' })
    await expect(trend).toBeVisible()
    await expect(
      trend.locator('.summary-trend-direction').getByText('Later', { exact: true }),
    ).toBeVisible()
    await expect(trend.locator('svg.summary-trend-line line[marker-end]')).toHaveCount(1)
    await expect(trend.getByRole('listitem').getByText('1', { exact: true })).toHaveCount(2)
    await expect(page.locator('.summary-kpi-card')).toHaveCount(4)
    await trend.getByRole('button', { name: 'Breakdown', exact: true }).click()
    await expect(trend.locator('.summary-trend-legend')).toBeVisible()
    await trend.getByRole('button', { name: 'Total', exact: true }).click()
    await expect(page.getByRole('region', { name: 'Group comparison' })).toBeVisible()
    await expect(page.getByRole('region', { name: 'Threshold & materials' })).toBeVisible()
    const histogram = page.getByRole('region', { name: 'Attendance by days present' })
    await histogram.getByRole('button', { name: 'Days present: 2, students: 1' }).click()
    await expect(page.getByRole('row', { name: /Former Student/ })).toHaveCount(0)
    await page.getByRole('button', { name: 'Days present: 2', exact: true }).click()
    await expect(page.getByRole('row', { name: /Former Student/ })).toHaveCount(1)
    await page.getByRole('button', { name: 'Present only', exact: true }).click()
    await expect(page.getByRole('row', { name: /Former Student/ })).toHaveCount(0)
    await page.getByRole('button', { name: 'All', exact: true }).click()
    await expect(page.getByRole('row', { name: /Former Student/ })).toHaveCount(1)
    expect(
      await trend
        .locator('time')
        .evaluateAll((days) => days.map((day) => day.getAttribute('datetime'))),
    ).toEqual(['2020-01-01', '2020-01-02'])
    const row = page.getByRole('row', { name: /Synthetic Student/ })
    await expect(row).toContainText('Synthetic Student')
    await expect(row.locator('td')).toHaveText(['2', '1', '0', '2'])
    await expect(row.locator('td').first()).toHaveCSS('text-align', 'center')
    await expect(page.getByRole('row', { name: /Former Student/ }).locator('td')).toHaveText([
      '0',
      '0',
      '1',
      '0',
    ])
    const absence = page.getByText(/^2026-11-01 · Absent: 1, Excused: 1/)
    await absence.click()
    const absenceDetails = absence.locator('..')
    await expect(absenceDetails.getByText('Former Student', { exact: true })).toBeVisible()
    await expect(absenceDetails.getByText('Synthetic Student', { exact: true })).toBeVisible()
    await expect(page.getByLabel('Find a student')).toBeHidden()
    await expect(page.locator('label').filter({ hasText: 'All groups' })).toBeHidden()
    await expect(page.getByLabel('From', { exact: true })).toHaveCount(0)
    await expect(page.getByLabel('To', { exact: true })).toHaveCount(0)
    await expect(page.getByRole('alert')).toHaveCount(0)
    await page.reload()
    await expect(row.locator('td')).toHaveText(['2', '1', '0', '2'])
    await mkdir('.artifacts/verification', { recursive: true })
    await page.screenshot({
      path: `.artifacts/verification/summary-absences-${testInfo.project.name}-en.png`,
      fullPage: true,
    })
    await clickAccountAction(page, '\u0627\u0644\u0639\u0631\u0628\u064a\u0629')
    await expect(row.locator('td')).toHaveText(['2', '1', '0', '2'])
    const arabicTrend = page.getByRole('region', { name: 'الحضور حسب التاريخ' })
    await expect(arabicTrend).toBeVisible()
    const firstArabicDate = await arabicTrend.locator('time').first().boundingBox()
    const lastArabicDate = await arabicTrend.locator('time').last().boundingBox()
    if (!firstArabicDate || !lastArabicDate) throw new Error('Expected the Arabic trend dates')
    expect(firstArabicDate.x).toBeGreaterThan(lastArabicDate.x)
    await expectSummaryLayout(page, true, wide)
    await expect(
      page
        .getByText(
          '\u0627\u0644\u063a\u064a\u0627\u0628 \u062d\u0633\u0628 \u0627\u0644\u062c\u0644\u0633\u0629',
          { exact: true },
        )
        .first(),
    ).toBeVisible()
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
    await page.screenshot({
      path: `.artifacts/verification/summary-absences-${testInfo.project.name}-ar.png`,
      fullPage: true,
    })
    await page.getByRole('button', { name: 'تصدير مخطط الحضور' }).click()
    await expect(page.getByRole('img', { name: /مخطط الحضور/ })).toBeVisible()
    await expect(page.getByRole('button', { name: /مشاركة الصورة/ })).toHaveCount(0)
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
    const arabicDownload = page.waitForEvent('download')
    await page.getByRole('link', { name: /تنزيل.*PNG/ }).click()
    await (
      await arabicDownload
    ).saveAs(`.artifacts/verification/group-attendance-${testInfo.project.name}-ar.png`)
    await page.getByRole('button', { name: 'إغلاق', exact: true }).click()
    await clickAccountAction(page, 'English')
    await page.getByRole('button', { name: 'Attendance', exact: true }).click()
    await page.getByLabel('Change course').click()
    await page.getByRole('button', { name: 'Course B', exact: true }).click()
    await page.getByRole('button', { name: 'Summary', exact: true }).click()
    await expect(row.locator('td')).toHaveText(['6', '1', '0', '2'])
    await expect(trend.locator('time')).toHaveCount(6)
    await expect(trend.locator('time').first()).toHaveAttribute('datetime', '2021-01-01')
    await expect(trend.locator('time').last()).toHaveAttribute('datetime', '2021-01-06')
    await expectTrendRow(trend)
    await expect(page.getByRole('region', { name: 'Attendance by weekday' })).toBeVisible()
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
    await expect(page.getByRole('row', { name: /Former Student/ })).toHaveCount(0)
    await expect(
      page.getByText('2020-01-01 \u00b7 Absent: 1, Excused: 0, Recorded: 1'),
    ).toBeVisible()
    await page.getByText('Show remaining dates').click()
    await expect(
      page.getByText('2021-01-01 \u00b7 Absent: 0, Excused: 0, Recorded: 1'),
    ).toBeVisible()
    await page.getByRole('button', { name: 'Attendance', exact: true }).click()
    await page.getByLabel('Change course').click()
    await page.getByRole('button', { name: 'Empty Course', exact: true }).click()
    await page.getByRole('button', { name: 'Summary', exact: true }).click()
    await expect(page.getByText('No attendance records yet.')).toBeVisible()
    await expect(trend).toHaveCount(0)
    await expect(page.getByRole('region', { name: 'Attendance by days present' })).toHaveCount(0)
    await expect(page.getByRole('button', { name: 'Export attendance chart' })).toBeDisabled()
    await expect(page.getByRole('meter')).toHaveCount(0)
    await clickAccountAction(page, 'العربية')
    await expect(page.getByText('لا توجد سجلات حضور بعد.')).toBeVisible()
    await clickAccountAction(page, 'English')
    await page.getByRole('button', { name: 'Attendance', exact: true }).click()
    await page.getByLabel('Change course').click()
    await page.getByRole('button', { name: 'Previous / no course', exact: true }).click()
    await page.getByRole('button', { name: 'Summary', exact: true }).click()
    await expect(row.locator('td')).toHaveText(['1', '0', '0', '2'])
    await expect(trend.locator('time')).toHaveCount(1)
    await expect(trend.locator('time')).toHaveAttribute('datetime', '2019-01-01')
    await page.getByRole('button', { name: 'Attendance', exact: true }).click()
    await expect(page.getByLabel('Find a student')).toBeHidden()
    await expect(page.getByRole('combobox', { name: 'Group', exact: true })).toBeHidden()
    await expect(page.getByLabel('Session date')).toBeHidden()
    await expect(page.getByText('Choose an open course to take attendance.')).toBeVisible()
  },
)

test('read-only teacher previews, downloads and shares the selected attendance chart', async ({
  page,
}, testInfo) => {
  await page.addInitScript(() => {
    localStorage.setItem('halaqa-theme', 'dark')
    Object.defineProperty(navigator, 'canShare', {
      value: (data: ShareData) => data.files?.[0]?.type === 'image/png',
    })
    Object.defineProperty(navigator, 'share', {
      value: async (data: ShareData) => {
        if (document.body.dataset.cancelShare) throw new DOMException('Cancelled', 'AbortError')
        const file = data.files?.[0]
        if (!file || !navigator.userActivation.isActive)
          throw new Error('Expected an image and a user gesture')
        const bytes = new Uint8Array(
          await crypto.subtle.digest('SHA-256', await file.arrayBuffer()),
        )
        document.body.dataset.sharedImage = Array.from(bytes, (b) =>
          b.toString(16).padStart(2, '0'),
        ).join('')
      },
    })
  })
  await openSummary(page, 'teacher')
  if (testInfo.project.name === 'mobile') await page.setViewportSize({ width: 320, height: 800 })
  const trend = page.getByRole('region', { name: 'Attendance by date' })
  const trendDays = trend.getByRole('listitem')
  await expect(trendDays).toHaveCount(5)
  await expectTrendRow(trend)
  await expect(
    trendDays
      .filter({ has: page.locator('time[datetime="2026-02-01"]') })
      .getByText('3', { exact: true }),
  ).toBeVisible()
  await expect(
    trendDays
      .filter({ has: page.locator('time[datetime="2026-02-02"]') })
      .getByText('2', { exact: true }),
  ).toBeVisible()
  await expect(
    trendDays
      .filter({ has: page.locator('time[datetime="2026-02-03"]') })
      .getByText('1', { exact: true }),
  ).toBeVisible()
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
  const barHeights = await trend
    .locator('.summary-trend-bar')
    .evaluateAll((bars) => bars.map((bar) => bar.getBoundingClientRect().height))
  const tallestBar = Math.max(...barHeights)
  expect(tallestBar).toBeGreaterThan(0)
  expect(barHeights.map((height) => Math.round((3 * height) / tallestBar))).toEqual([1, 1, 3, 2, 1])
  await trend.screenshot({ path: testInfo.outputPath('attendance-trend-dark.png') })
  const open = page.getByRole('button', { name: 'Export attendance chart' })
  await open.click()
  const chart = page.getByRole('img', { name: /Attendance chart/i })
  const data = page.getByRole('list', { name: 'Chart data' })
  await expect(data).toContainText('42.9%')
  await expect(data).toContainText('2/7')
  await expect(data).toContainText('0/1')
  await expect(data).toContainText('0/7')
  await expect(data).not.toContainText('Former Student')
  await expect(data).not.toContainText('Synthetic Student')
  await expect(chart).toBeVisible()
  const highlight = page.getByLabel('Highlight one student by name')
  await highlight.selectOption({ label: 'Peer 24' })
  await expect(data).toContainText('Peer 24')
  await expect(data).not.toContainText('Peer 23')
  await expect(data).not.toContainText('Peer 22')
  await page.getByRole('checkbox', { name: 'Show all names' }).check()
  await expect(data).toContainText('Peer 23')
  await page.getByRole('button', { name: 'Close', exact: true }).click()
  await open.click()
  await expect(page.getByRole('checkbox', { name: 'Show all names' })).not.toBeChecked()
  await expect(highlight).toHaveValue('')
  await highlight.selectOption({ label: 'Former Student' })
  await expect(data).toContainText('Former Student')
  await expect(data).not.toContainText('Synthetic Student')
  const downloadEvent = page.waitForEvent('download')
  await page.getByRole('link', { name: /Download.*PNG/i }).click()
  const download = await downloadEvent
  expect(download.suggestedFilename()).toMatch(/\.png$/)
  const path = `.artifacts/verification/group-attendance-${testInfo.project.name}.png`
  await mkdir('.artifacts/verification', { recursive: true })
  await download.saveAs(path)
  const png = await readFile(path)
  expect(png.subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a')
  expect(png.readUInt32BE(16)).toBeGreaterThanOrEqual(800)
  await expect(chart).toHaveAttribute('src', `data:image/png;base64,${png.toString('base64')}`)
  const allPagesEvent = page.waitForEvent('download')
  await page.getByRole('button', { name: 'Download all images (ZIP)' }).click()
  const archive = await allPagesEvent
  const archivePath = await archive.path()
  if (!archivePath) throw new Error('Missing ZIP download')
  const images = Object.values(unzipSync(await readFile(archivePath)))
  expect(images).toHaveLength(4)
  expect(Buffer.from(images[0]).equals(png)).toBe(true)
  for (const image of images)
    expect(Buffer.from(image.subarray(0, 8)).toString('hex')).toBe('89504e470d0a1a0a')
  const share = page.getByRole('button', { name: /Share.*image/i })
  await share.click()
  await expect(page.locator('body')).toHaveAttribute(
    'data-shared-image',
    createHash('sha256').update(png).digest('hex'),
  )
  await page.evaluate(() => {
    document.body.dataset.cancelShare = 'true'
  })
  await share.click()
  await expect(page.getByRole('alert')).toHaveCount(0)
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  await clickAccountAction(page, 'العربية')
  const arabicTrend = page.getByRole('region', { name: 'الحضور حسب التاريخ' })
  await expect(arabicTrend.getByRole('listitem')).toHaveCount(5)
  await expectTrendRow(arabicTrend)
  await arabicTrend.screenshot({ path: testInfo.outputPath('attendance-trend-dark-ar.png') })
})

for (const language of ['en', 'ar']) {
  test(`station competition in course summary in ${language}`, async ({ page }, testInfo) => {
    const ar = language === 'ar'
    await page.setViewportSize({ width: 320, height: 800 })
    await page.addInitScript((value) => {
      localStorage.setItem('halaqa-language-preference', value)
      localStorage.setItem('halaqa-theme', 'dark')
    }, language)
    const { courseB } = await openSummary(page, 'administrator')
    await page.route('**/api/attendance/qr/competition?*', (route) =>
      route.fulfill({
        json:
          new URL(route.request().url()).searchParams.get('courseId') === courseB
            ? { today: '2026-12-08', yesterday: '2026-12-07', stations: [] }
            : {
                today: '2026-12-08',
                yesterday: '2026-12-07',
                stations: [
                  {
                    sessionId: 'one',
                    name: 'Alpha',
                    active: true,
                    today: 2,
                    yesterday: 1,
                    total: 3,
                    todayRank: 1,
                    yesterdayRank: 1,
                    totalRank: 1,
                  },
                  {
                    sessionId: 'two',
                    name: 'Beta',
                    active: true,
                    today: 2,
                    yesterday: 0,
                    total: 2,
                    todayRank: 1,
                    yesterdayRank: null,
                    totalRank: 2,
                  },
                  {
                    sessionId: 'old',
                    name: 'Old',
                    active: false,
                    today: 0,
                    yesterday: 1,
                    total: 1,
                    todayRank: null,
                    yesterdayRank: 1,
                    totalRank: 3,
                  },
                ],
              },
      }),
    )
    await page.reload()
    const chart = page.getByRole('region', { name: ar ? 'منافسة المحطات' : 'Station competition' })
    await expect(chart).toBeVisible()
    await expect(chart.getByRole('button', { name: ar ? 'اليوم' : 'Today' })).toHaveAttribute(
      'aria-pressed',
      'true',
    )
    await expect(chart.locator('[data-leader="true"]')).toHaveCount(2)
    await expect(chart.locator('svg')).toHaveCount(2)
    await chart.getByRole('button', { name: ar ? 'أمس' : 'Yesterday' }).click()
    await expect(chart.getByText(ar ? 'محذوفة' : 'Archived')).toBeVisible()
    await chart.getByRole('button', { name: ar ? 'الكل' : 'All', exact: true }).click()
    await expect(chart.getByText(ar ? 'محذوفة' : 'Archived')).toBeVisible()
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
    await testInfo.attach(`station-competition-summary-dark-${language}`, {
      body: await chart.screenshot({ scale: 'css', animations: 'disabled' }),
      contentType: 'image/png',
    })
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= document.documentElement.clientWidth,
      ),
    ).toBe(true)
    await page.goto(`/?page=app&view=notebook&tab=summary&course=${courseB}`)
    await expect(chart).toHaveCount(0)
  })
}

for (const language of ['en', 'ar']) {
  test(
    `a 120-day chart keeps every date and exports a PNG after offline reload in ${language}`,
    { tag: ['@offline', '@landscape'] },
    async ({ page }, info) => {
      const ar = language === 'ar'
      await page.addInitScript((locale) => {
        localStorage.setItem('halaqa-language-preference', locale)
        Object.defineProperty(navigator, 'share', { value: async () => {} })
        Object.defineProperty(navigator, 'canShare', {
          value: () => {
            throw new DOMException('Unavailable', 'NotAllowedError')
          },
        })
      }, language)
      const { teacher, events, enrollments } = await mockSyntheticNotebook(page, {
        role: 'teacher',
      })
      const dates = Array.from({ length: 120 }, (_, index) =>
        new Date(Date.UTC(2026, 0, index + 1)).toISOString().slice(0, 10),
      )
      const enrollment = enrollments[0]
      events.length = 0
      for (const date of dates) {
        events.push({
          ...makeEvent(teacher.name, {
            kind: 'attendance',
            enrollmentId: enrollment.id,
            studentId: enrollment.studentId,
            date,
            status: 'present',
          }),
          receivedAt: date + 'T09:00:00Z',
        })
      }
      await page.goto('/?page=app&tab=summary&course=' + courseId)
      const trend = page.getByRole('region', {
        name: ar ? 'الحضور حسب التاريخ' : 'Attendance by date',
      })
      const days = trend.getByRole('listitem')
      await expect(days).toHaveCount(dates.length)
      await disconnect(page)
      await page.reload()
      const trigger = page.getByRole('button', {
        name: ar ? 'تصدير مخطط الحضور' : 'Export attendance chart',
      })
      await trigger.click()
      const png = page.getByRole('link', { name: ar ? 'تنزيل PNG' : 'Download PNG' })
      const preview = page.getByRole('img', { name: ar ? /مخطط الحضور/ : /Attendance chart,/ })
      await expect(preview).toBeVisible()
      await expect(
        page.getByRole('button', { name: ar ? 'مشاركة الصورة' : 'Share image' }),
      ).toHaveCount(0)
      expect
        .soft(await png.evaluate((link) => link.getBoundingClientRect().bottom))
        .toBeLessThanOrEqual(await preview.evaluate((img) => img.getBoundingClientRect().top))
      await downloadSummaryPng(
        page,
        info,
        png,
        'attendance-1-of-1.png',
        'saved-attendance-' + language + '.png',
      )
      await page.getByRole('button', { name: ar ? 'إغلاق' : 'Close', exact: true }).click()
      await expect(days).toHaveCount(dates.length)
      const controls = days.getByRole('button')
      expect(
        await controls.evaluateAll((items) =>
          items.map((button) => button.getAttribute('aria-label')?.slice(0, 10)),
        ),
      ).toEqual(dates)
      const middle = controls.nth(59)
      await middle.focus()
      await middle.press('Enter')
      await expect(middle).toHaveAttribute('aria-pressed', 'true')
      const picker = page.getByRole('combobox', { name: ar ? 'يوم الجلسة' : 'Session day' })
      await expect(picker).toHaveValue(dates[59])
      await page.reload()
      await expect(middle).toHaveAttribute('aria-pressed', 'true')
      await expect(picker).toHaveValue(dates[59])
      await expect(trend.locator('time.summary-trend-label').last()).toHaveAttribute(
        'datetime',
        dates[119],
      )
      await expectChartLabelsToFit(trend)
      expect(
        await trend.evaluate((element) => {
          const { left, right } = element.getBoundingClientRect()
          return [...element.querySelectorAll('time.summary-trend-label')].every((label) => {
            const range = document.createRange()
            range.selectNodeContents(label.querySelector('[aria-hidden]') ?? label)
            const box = range.getBoundingClientRect()
            return box.left >= left - 1 && box.right <= right + 1
          })
        }),
      ).toBe(true)
      await trend.evaluate((element) => element.scrollIntoView({ block: 'center' }))
      await info.attach('offline-trend-' + language, {
        body: await trend.screenshot({ scale: 'css' }),
        contentType: 'image/png',
      })
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
        true,
      )
    },
  )
}
