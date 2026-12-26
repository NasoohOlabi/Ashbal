import { readFile } from 'node:fs/promises'
import { inflateSync } from 'node:zlib'
import { expect, test, type Page } from '@playwright/test'
import jsQR from 'jsqr'
import { makeEvent, type LedgerEvent } from '../shared/ledger'
import { courseId, mockSyntheticNotebook } from './syntheticNotebook'

const otherCourseId = '40000000-0000-4000-8000-000000000002'
const qrSettings = '/?page=app&view=settings&settingsSection=qr-cards'
const date = '2026-11-26'

function firstPdfPage(pdf: string) {
  const stream = /\/Length (\d+)\s*\/Filter \/FlateDecode\s*>>\s*stream\r?\n/.exec(pdf)
  if (!stream) throw new Error('Missing PDF page content')
  const start = stream.index + stream[0].length
  return inflateSync(Buffer.from(pdf.slice(start, start + Number(stream[1])), 'latin1')).toString()
}

function printedQrSquares(content: string) {
  return [...content.matchAll(/\n1\. g\n(\S+) (\S+) (\S+) -(\S+) re\nf\n0\. g/g)].map((square) =>
    square.slice(1).map((points) => (Number(points) * 25.4) / 72),
  )
}

function syntheticQr(studentId: string) {
  return `ABQ1.${Buffer.from(studentId.replaceAll('-', ''), 'hex').toString('base64url')}`
}

async function qrRoster(page: Page, count: number) {
  const { students, enrollments, teacher } = await mockSyntheticNotebook(page, {
    names: Array.from({ length: count }, (_, index) =>
      index % 2 ? `Synthetic Student ${index + 1}` : `طالب تجريبي ${index + 1}`,
    ),
  })
  await page.route('**/api/admin', (route) =>
    route.fulfill({
      json: {
        accounts: [],
        teachers: [],
        students: students.map((student, index) => ({
          ...student,
          firstName: 'Synthetic',
          lastName: `Student ${index + 1}`,
          teacherId: null,
        })),
      },
    }),
  )
  const requests: string[][] = []
  await page.route('**/api/admin/qr-cards/status', (route) =>
    route.fulfill({ json: { students: [] } }),
  )
  await page.route('**/api/admin/qr-cards/export', (route) => {
    const { studentIds } = route.request().postDataJSON()
    requests.push(studentIds)
    return route.fulfill({
      json: {
        cards: students
          .filter((student) => studentIds.includes(student.studentId))
          .map(({ studentId, name }) => ({
            studentId,
            name,
            qr: syntheticQr(studentId),
            revision: '1',
          })),
      },
    })
  })
  return { students, enrollments, teacher, requests }
}

test('retries and reopens the student profile QR card with the same code', async ({
  page,
}, testInfo) => {
  const ar = testInfo.project.name === 'mobile'
  if (ar) {
    await page.setViewportSize({ width: 320, height: 800 })
    await page.addInitScript(() => localStorage.setItem('halaqa-language-preference', 'ar'))
  }
  const { students, requests } = await qrRoster(page, 2)
  const student = students[0]
  let first = true
  await page.route('**/api/admin/qr-cards/export', (route) => {
    if (!first) return route.fallback()
    first = false
    expect(route.request().method()).toBe('POST')
    expect(route.request().postDataJSON()).toEqual({ studentIds: [student.studentId] })
    return route.fulfill({ status: 503, json: {} })
  })

  await page.goto(
    `/?page=app&view=student&tab=roster&course=${courseId}&student=${student.studentId}`,
  )
  const label = ar ? 'بطاقة رمز الطالب' : 'Student QR card'
  const open = page.getByRole('button', { name: label, exact: true })
  const dialog = page.getByRole('dialog', { name: label, exact: true })
  const code = dialog.getByRole('img', { name: label, exact: true })
  await expect(open).toBeVisible()
  expect(first).toBe(true)
  await open.click()
  const alert = dialog.getByRole('alert')
  await expect(
    alert.getByText(ar ? 'تعذر تحميل البطاقة.' : 'Could not load the card.', { exact: true }),
  ).toBeVisible()
  await expect(code).toHaveCount(0)
  await alert.getByRole('button', { name: ar ? 'إعادة المحاولة' : 'Retry' }).click()
  await expect(dialog.getByText(student.name, { exact: true })).toBeVisible()
  await expect(dialog.getByText(students[1].name, { exact: true })).toHaveCount(0)

  const drawnCode = await code.screenshot({ scale: 'css' })
  const { pixels, width, height } = await page.evaluate(
    async (dataUrl) => {
      const image = new Image()
      image.src = dataUrl
      await image.decode()
      const canvas = document.createElement('canvas')
      canvas.width = image.naturalWidth
      canvas.height = image.naturalHeight
      const context = canvas.getContext('2d')
      if (!context) throw new Error('QR decoding requires a canvas context')
      context.drawImage(image, 0, 0)
      return {
        pixels: Array.from(context.getImageData(0, 0, canvas.width, canvas.height).data),
        width: canvas.width,
        height: canvas.height,
      }
    },
    `data:image/png;base64,${drawnCode.toString('base64')}`,
  )
  expect(jsQR(new Uint8ClampedArray(pixels), width, height)?.data).toBe(
    syntheticQr(student.studentId),
  )
  const modules = await code.innerHTML()

  await dialog.getByRole('button', { name: ar ? 'إغلاق' : 'Close', exact: true }).click()
  await expect(dialog).toHaveCount(0)
  await open.click()
  await expect(code).toHaveJSProperty('innerHTML', modules)
  expect(requests).toEqual([[student.studentId], [student.studentId]])
})

test('downloads all 514 attendance cards in one 29-page PDF', async ({ page }) => {
  test.setTimeout(120_000)
  const { students, enrollments, teacher, requests } = await qrRoster(page, 514)
  const events = students.map((student, index) =>
    makeEvent(teacher.name, {
      kind: 'attendance',
      studentId: student.studentId,
      enrollmentId: enrollments[index].id,
      date,
      status: 'present',
    }),
  )
  await page.route('**/api/notebook*', (route) =>
    route.fulfill({
      json: {
        students,
        enrollments,
        teacher,
        events,
        courses: [{ id: courseId, name: 'Synthetic course', open: true }],
        ...(new URL(route.request().url()).searchParams.get('focusView') === 'register'
          ? {
              events: [],
              focus: {
                kind: 'register',
                summary: {
                  dates: [date],
                  students: students.map((student) => student.studentId),
                  enrollments: enrollments.map((entry) => entry.id),
                  marks: students.map((_, index) => [index, index, [0]]),
                  notes: [],
                },
              },
            }
          : {}),
      },
    }),
  )
  await page.goto(qrSettings + '&qrScope=all')
  await expect(page.getByText('514 students', { exact: true })).toBeVisible()
  await expect(page.getByText(/^29 pages/)).toBeVisible()
  const button = page.getByRole('button', { name: 'Download PDF', exact: true })
  await expect(button).toHaveCount(1)
  const downloads: string[] = []
  page.on('download', (file) => downloads.push(file.suggestedFilename()))
  let batch = 0
  await page.route('**/api/admin/qr-cards/export', (route) =>
    ++batch === 2 ? route.fulfill({ status: 409, json: {} }) : route.fallback(),
  )
  await button.click()
  await expect(page.getByRole('alert')).toContainText('Could not export cards')
  expect(downloads).toEqual([])
  requests.length = 0
  const [file] = await Promise.all([
    page.waitForEvent('download', { timeout: 100_000 }),
    button.click(),
  ])
  const path = await file.path()
  const pdf = await readFile(path, 'latin1')
  expect(pdf).toMatch(/^%PDF-/)
  expect(pdf.match(/\/Type \/Page\b/g)).toHaveLength(29)
  const firstPage = firstPdfPage(pdf)
  const squares = printedQrSquares(firstPage)
  expect(squares).toHaveLength(18)
  const [x, y, width, height] = squares[0]
  expect(width).toBeCloseTo(30)
  expect(height).toBeCloseTo(30)
  expect(squares[1][0] - x).toBeCloseTo(60)
  expect(y - squares[3][1]).toBeCloseTo(40)
  const cutStrokes = [...firstPage.matchAll(/([\d.]+) ([\d.]+) m\n([\d.]+) ([\d.]+) l\nS/g)]
  const strokeLengths = cutStrokes.map(([, x1, y1, x2, y2]) =>
    Number(((Math.hypot(Number(x1) - Number(x2), Number(y1) - Number(y2)) * 25.4) / 72).toFixed(1)),
  )
  expect(strokeLengths).toEqual([...Array(22).fill(1.3), 240, 240, ...Array(5).fill(180)])
  expect(downloads).toEqual([file.suggestedFilename()])
  expect(requests.map((ids) => ids.length)).toEqual([250, 250, 14])
  expect(new Set(requests.flat())).toEqual(new Set(students.map((student) => student.studentId)))
})

test('exports only explicitly selected attendance cards', async ({ page }, testInfo) => {
  if (testInfo.project.name === 'mobile') await page.setViewportSize({ width: 320, height: 800 })
  const { students, requests } = await qrRoster(page, 4)
  const statusStudents = students.map(({ studentId, name }, index) => ({
    studentId,
    displayName: index === 0 ? `${name} (Synthetic qualifier)` : name,
    active: index !== 3,
    presentDays: index === 3 ? 0 : 1,
    cardPrinted: index === 1,
    hasQrToken: index === 1,
    inactiveTwinHasCard: index === 0,
  }))
  let first = true
  await page.route('**/api/admin/qr-cards/status', (route) => {
    if (first) {
      first = false
      return route.fulfill({ status: 500, json: {} })
    }
    const filter = route.request().postDataJSON()
    expect(route.request().method()).toBe('POST')
    expect(filter.language).toBe('en')
    return route.fulfill({
      json: {
        students: statusStudents.filter(
          (student, index) =>
            (!filter.courseId || (filter.courseId === courseId && index !== 2)) &&
            (!filter.activeOnly || student.active) &&
            (!filter.missingCardOnly || !student.cardPrinted),
        ),
      },
    })
  })
  await page.goto(qrSettings)
  const scope = page.getByRole('combobox', { name: 'Students', exact: true })
  await expect(scope).toHaveValue('selection')
  const download = page.getByRole('button', { name: 'Download PDF', exact: true })
  await expect(page.getByRole('alert')).toHaveText('Could not load student card status.')
  await expect(download).toBeDisabled()
  await page.getByRole('button', { name: 'Retry', exact: true }).click()
  const student = (index: number) =>
    page.getByRole('checkbox', { name: statusStudents[index].displayName, exact: true })
  await expect(student(2)).toBeVisible()
  await expect(student(3)).toHaveCount(0)
  await expect(student(0)).not.toBeChecked()
  await expect(student(0)).toHaveAccessibleDescription(/inactive record with the same name/)
  await expect(student(1)).toHaveCount(0)
  await student(0).check()
  await expect(download).toBeEnabled()
  await expect(page.getByText('Selected students 1', { exact: true })).toBeVisible()

  const course = page.getByRole('combobox', { name: 'Course', exact: true })
  await course.selectOption(courseId)
  await expect(student(2)).toHaveCount(0)
  await expect(download).toBeDisabled()
  const missing = page.getByRole('button', { name: /^Unprinted/ })
  const active = page.getByRole('checkbox', { name: 'Active students only' })
  await expect(missing).toHaveAttribute('aria-pressed', 'true')
  await expect(student(0)).toBeVisible()
  await expect(student(1)).toHaveCount(0)
  await active.uncheck()
  await page.getByRole('checkbox', { name: 'Attended at least once' }).uncheck()
  await expect(student(3)).toBeDisabled()
  const selectAll = page.getByRole('button', { name: 'Select all filtered' })
  await selectAll.click()
  await expect(student(0)).toBeChecked()
  await expect(student(3)).not.toBeChecked()
  await page.getByRole('button', { name: 'Clear selection' }).click()
  await expect(download).toBeDisabled()

  await page.reload()
  await expect(scope).toHaveValue('selection')
  await expect(course).toHaveValue(courseId)
  await expect(missing).toHaveAttribute('aria-pressed', 'true')
  await expect(active).not.toBeChecked()
  await page.getByRole('button', { name: /^All \d/ }).click()
  await expect(student(1)).toHaveAccessibleDescription('Printed')
  await selectAll.click()
  await expect(student(0)).toBeChecked()
  await student(1).uncheck()
  await expect(student(3)).not.toBeChecked()
  await expect(page.getByText(/Printed cards exist for inactive records/)).toBeVisible()
  await expect(page.getByText('Selected students 1', { exact: true })).toBeVisible()
  expect(requests).toEqual([])
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
    page.viewportSize()?.width ?? 0,
  )
  await testInfo.attach('Explicit QR card selection', {
    body: await page.screenshot({ fullPage: true }),
    contentType: 'image/png',
  })
  const [file] = await Promise.all([page.waitForEvent('download'), download.click()])
  const pdf = await readFile(await file.path(), 'latin1')
  expect(printedQrSquares(firstPdfPage(pdf))).toHaveLength(1)
  expect(requests).toEqual([[students[0].studentId]])
})

for (const language of ['en', 'ar']) {
  test(`prints a limited batch with replacement copies and confirms only that PDF in ${language}`, async ({
    page,
  }, testInfo) => {
    const ar = language === 'ar'
    if (testInfo.project.name === 'mobile') await page.setViewportSize({ width: 320, height: 800 })
    await page.addInitScript(
      (locale) => localStorage.setItem('halaqa-language-preference', locale),
      language,
    )
    const { students, requests } = await qrRoster(page, 5)
    const roster = students.map(({ studentId, name }, i) => ({
      studentId,
      displayName: name,
      active: true,
      presentDays: i === 4 ? 0 : 3,
      cardPrinted: i === 1,
      inactiveTwinHasCard: false,
    }))
    await page.route('**/api/admin/qr-cards/status', (route) =>
      route.fulfill({ json: { students: roster } }),
    )
    let attempts = 0
    await page.route('**/api/admin/qr-cards/printed', (route) => {
      expect(route.request().method()).toBe('POST')
      expect(route.request().postDataJSON()).toEqual({
        cards: roster.slice(0, 3).map(({ studentId }) => ({ studentId, revision: '1' })),
      })
      if (++attempts === 1) return route.fulfill({ status: 503, json: {} })
      for (const row of roster.slice(0, 3)) row.cardPrinted = true
      return route.fulfill({ json: { changed: 2 } })
    })
    await page.goto(qrSettings)
    const button = (name: string | RegExp) => page.getByRole('button', { name })
    const row = (index: number) =>
      page.getByRole('checkbox', { name: roster[index].displayName, exact: true })
    await expect(button(ar ? /^غير مطبوعة 3/ : /^Unprinted 3/)).toHaveAttribute(
      'aria-pressed',
      'true',
    )
    await page.getByLabel(ar ? 'عدد الطلاب للإضافة' : 'Students to add').fill(ar ? '٢' : '2')
    await button(ar ? /^إضافة 2/ : /^Add 2/).click()
    await expect(row(3)).not.toBeChecked()
    await button(ar ? /^مطبوعة/ : /^Printed/).click()
    await page.getByRole('searchbox').fill('Synthetic')
    await row(1).check()
    await button(ar ? /زيادة النسخ/ : /More copies/).click()
    await button(ar ? /عرض المحددين/ : /Review selected/).click()
    await expect(row(0)).toBeChecked()
    await expect(row(2)).toBeChecked()
    await expect(page.getByText(ar ? 'البطاقات 4' : '4 cards', { exact: true })).toBeVisible()
    await expect(
      page.getByText(ar ? /أماكن فارغة في الورقة الأخيرة: 6/ : /6 empty spaces/),
    ).toBeVisible()
    await expect(page.locator('html')).toHaveJSProperty('scrollWidth', page.viewportSize()?.width)
    await testInfo.attach('Batch review', {
      body: await page.screenshot({ fullPage: true, scale: 'css' }),
      contentType: 'image/png',
    })
    const [download] = await Promise.all([
      page.waitForEvent('download'),
      button(ar ? 'تنزيل PDF' : 'Download PDF').click(),
    ])
    expect(
      printedQrSquares(firstPdfPage(await readFile(await download.path(), 'latin1'))),
    ).toHaveLength(4)
    expect(requests).toEqual([students.slice(0, 3).map((s) => s.studentId)])
    expect(attempts).toBe(0)
    const reminder = await page.evaluate(() =>
      Object.entries(localStorage).filter(([key]) => key.startsWith('ashbal:qr-print:')),
    )
    expect(reminder).toHaveLength(1)
    expect(reminder[0][1]).not.toMatch(/ABQ1|Synthetic|طالب/)
    await page.reload()
    await button(ar ? /^غير مطبوعة/ : /^Unprinted/).click()
    await expect(row(0)).toHaveAccessibleDescription(
      ar ? /بانتظار تأكيد الطباعة/ : /awaiting confirmation/,
    )
    await row(3).check()
    const confirm = button(ar ? 'تأكيد الطباعة' : 'Mark as printed')
    await confirm.click()
    await expect(page.getByRole('alert')).toContainText(
      ar ? 'تعذر تأكيد الطباعة' : 'Could not confirm printing',
    )
    await confirm.click()
    await expect(confirm).toHaveCount(0)
    await expect(row(3)).toBeChecked()
    await expect(row(0)).toHaveCount(0)
    await expect(button(ar ? /^مطبوعة 3/ : /^Printed 3/)).toBeVisible()
    await page.reload()
    await expect(row(3)).toBeVisible()
    await expect(confirm).toHaveCount(0)
    await row(3).check()
    await Promise.all([
      page.waitForEvent('download'),
      button(ar ? 'تنزيل PDF' : 'Download PDF').click(),
    ])
    await button(ar ? 'تجاهل بدون تأكيد' : 'Dismiss without marking').click()
    await expect(confirm).toHaveCount(0)
    await expect(row(3)).toBeChecked()
    expect(attempts).toBe(2)
  })

  test(`filters active course students and exports print-shop settings in ${language}`, async ({
    page,
  }, testInfo) => {
    const ar = language === 'ar'
    if (testInfo.project.name === 'mobile') await page.setViewportSize({ width: 320, height: 800 })
    await page.addInitScript(
      (locale) => localStorage.setItem('halaqa-language-preference', locale),
      language,
    )
    const { students, enrollments, teacher, requests } = await qrRoster(page, 7)
    const courses = [
      { id: courseId, name: 'Synthetic course', open: true },
      { id: otherCourseId, name: 'Second course', open: true },
    ]
    const otherEnrollment = {
      ...enrollments[3],
      courseId: otherCourseId,
      id: crypto.randomUUID(),
    }
    const mark = (index: number, status: 'present' | 'absent' | 'excused' | 'early') =>
      makeEvent(teacher.name, {
        kind: 'attendance',
        studentId: students[index].studentId,
        enrollmentId: enrollments[index].id,
        date,
        status,
      })
    const reversed = mark(4, 'present')
    const events: LedgerEvent[] = [
      mark(0, 'present'),
      mark(1, 'absent'),
      mark(2, 'excused'),
      reversed,
      makeEvent(teacher.name, {
        kind: 'reversal',
        targetId: reversed.id,
        reason: 'Synthetic undo',
      }),
      mark(5, 'early'),
      makeEvent(teacher.name, {
        kind: 'attendance',
        studentId: students[3].studentId,
        enrollmentId: otherEnrollment.id,
        date,
        status: 'present',
      }),
    ]
    await page.route('**/api/notebook*', (route) =>
      route.fulfill({
        json: {
          students,
          enrollments: [
            ...enrollments.map((entry, index) => ({
              ...entry,
              active: index !== 5,
              provisional: index === 6,
            })),
            otherEnrollment,
          ],
          teacher,
          courses,
          events,
        },
      }),
    )
    await page.goto(qrSettings)
    const select = (name: string) => page.getByRole('combobox', { name, exact: true })
    await select(ar ? 'الطلاب' : 'Students').selectOption('course')
    const course = select(ar ? 'الدورة' : 'Course')
    await course.selectOption(courseId)
    const count = (number: number) =>
      page.getByText(`${number} ${ar ? 'طالب' : number === 1 ? 'student' : 'students'}`, {
        exact: true,
      })
    await expect(count(2)).toBeVisible()
    const courseStudents = select(ar ? 'طلاب الدورة' : 'Course students')
    await courseStudents.selectOption('enrolled')
    await expect(count(5)).toBeVisible()
    await page.reload()
    await expect(courseStudents).toHaveValue('enrolled')
    await courseStudents.selectOption('active')
    await expect(count(2)).toBeVisible()
    await course.selectOption(otherCourseId)
    await expect(count(1)).toBeVisible()
    await course.selectOption(courseId)
    await expect(count(2)).toBeVisible()
    await select(ar ? 'مقاس البطاقة' : 'Card size').selectOption('wallet')
    const layout = select(ar ? 'تخطيط PDF' : 'PDF layout')
    const printOptions = page.getByText(ar ? 'خيارات المطبعة' : 'Print shop options', {
      exact: true,
    })
    const bleed = select(ar ? 'امتداد الخلفية للقص' : 'Bleed')
    await expect(layout).toHaveAccessibleDescription(ar ? /تتلاصق البطاقات/ : /edge to edge/)
    await printOptions.click()
    await expect(bleed).toHaveValue('0')
    const download = page.getByRole('button', {
      name: ar ? 'تنزيل PDF' : 'Download PDF',
      exact: true,
    })
    await courseStudents.selectOption('enrolled')
    await expect(count(5)).toBeVisible()
    const [sheet] = await Promise.all([page.waitForEvent('download'), download.click()])
    const sheetPdf = await readFile(await sheet.path(), 'latin1')
    expect(sheetPdf.match(/\/Type \/Page\b/g)).toHaveLength(1)
    const squares = printedQrSquares(firstPdfPage(sheetPdf))
    expect(squares).toHaveLength(5)
    expect(squares[1][0] - squares[0][0]).toBeCloseTo(85.6)
    expect(squares[0][1] - squares[2][1]).toBeCloseTo(53.98)
    await bleed.selectOption('3')
    await expect(layout).toHaveAccessibleDescription(
      ar ? /يفصل امتداد الخلفية/ : /Bleed adds space/,
    )
    await courseStudents.selectOption('active')
    await expect(count(2)).toBeVisible()
    await select(ar ? 'الخلفية' : 'Background').selectOption(ar ? 'dark' : 'custom')
    if (!ar) await page.getByLabel('Custom background color', { exact: true }).fill('#183951')
    await layout.selectOption('card')
    await expect(bleed).toHaveValue('3')
    await expect(
      page.getByLabel(ar ? 'إظهار علامات وخطوط القص' : 'Show cut marks and lines', { exact: true }),
    ).not.toBeChecked()
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      page.viewportSize()?.width ?? 0,
    )
    await testInfo.attach('Print settings', {
      body: await page.screenshot({ fullPage: true }),
      contentType: 'image/png',
    })
    const [file] = await Promise.all([page.waitForEvent('download'), download.click()])
    const path = await file.path()
    const pdf = await readFile(path, 'latin1')
    await testInfo.attach('Synthetic wallet proof with bleed', {
      path,
      contentType: 'application/pdf',
    })
    expect(pdf.match(/\/Type \/Page\b/g)).toHaveLength(2)
    expect(pdf.match(/\/TrimBox\b/g)).toHaveLength(2)
    expect(pdf.match(/\/BleedBox\b/g)).toHaveLength(2)
    const firstPage = firstPdfPage(pdf)
    expect(firstPage).not.toMatch(/\nS(?:\n|$)/)
    const [[, , width, height]] = printedQrSquares(firstPage)
    expect(width).toBeCloseTo(42.8)
    expect(height).toBeCloseTo(42.8)
    expect(requests).toHaveLength(2)
    expect(new Set(requests[0])).toEqual(new Set(students.slice(0, 5).map((s) => s.studentId)))
    expect(new Set(requests[1])).toEqual(new Set([students[0].studentId, students[5].studentId]))
  })
}
