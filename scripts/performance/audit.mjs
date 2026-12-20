import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { performance } from 'node:perf_hooks'
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { chromium, devices, expect } from '@playwright/test'
import { startMeter } from './meter.mjs'
import { sampleResources } from './resources.mjs'

const [label, proxyArg, appArg, ...extra] = process.argv.slice(2)
const proxyPort = Number(proxyArg)
const appPort = Number(appArg)
if (
  !/^[a-z0-9-]+$/.test(label ?? '') ||
  extra.length ||
  !Number.isInteger(proxyPort) ||
  !Number.isInteger(appPort) ||
  proxyPort < 1 ||
  proxyPort > 65535 ||
  appPort < 1 ||
  appPort > 65535 ||
  proxyPort === appPort
)
  throw new Error('Usage: node scripts/performance/audit.mjs LABEL PROXY_PORT APP_PORT')
if (
  !/^ashbal-perf-[a-z0-9-]+$/.test(process.env.ASHBAL_PERF_WEB ?? '') ||
  !/^ashbal-perf-[a-z0-9-]+$/.test(process.env.ASHBAL_PERF_DB ?? '')
)
  throw new Error('Audit requires the isolated synthetic performance containers')
const binding = execFileSync('docker', ['port', process.env.ASHBAL_PERF_WEB, '3000/tcp'], {
  encoding: 'utf8',
}).trim()
if (binding !== `127.0.0.1:${appPort}`)
  throw new Error('Audit app port must match the isolated performance web container')

const output = '.artifacts/performance/'
await mkdir(output, { recursive: true })
const password =
  process.env.ASHBAL_PERF_PASSWORD ??
  (await readFile(output + 'fixture-password.local', 'utf8')).trim()
const first = 'Audit ' + Date.now()
const name = first + ' Learner'
const courseName = 'Audit course ' + Date.now()
const renamedCourse = courseName + ' revised'
const date = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Damascus',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
}).format(new Date())
const steps = []
const errors = []
const screenshots = []
const landscapeViewport = { width: 800, height: 360 }
const meter = await startMeter(proxyPort, appPort)
let browser
let stopResources
let course
const check = expect.configure({ timeout: 15_000 })
try {
  stopResources = await sampleResources()
  browser = await chromium.launch()
  const context = await browser.newContext({
    baseURL: `http://127.0.0.1:${proxyPort}`,
    viewport: { width: 1440, height: 900 },
    locale: 'en-US',
    timezoneId: 'Asia/Damascus',
  })
  await context.addInitScript(() => localStorage.setItem('halaqa-language-preference', 'en'))
  const page = await context.newPage()
  page.setDefaultTimeout(15_000)
  page.on('response', (response) => {
    const url = new URL(response.url())
    if (url.pathname.startsWith('/api/') && response.status() >= 400)
      errors.push({
        path: url.pathname,
        method: response.request().method(),
        status: response.status(),
      })
  })
  async function step(stepName, action) {
    console.log(stepName)
    meter.phase(stepName)
    const started = performance.now()
    try {
      await action()
      if (errors.length) throw new Error('API failure: ' + JSON.stringify(errors))
      steps.push({ label: stepName, ms: Math.round(performance.now() - started), passed: true })
    } catch (error) {
      steps.push({
        label: stepName,
        ms: Math.round(performance.now() - started),
        passed: false,
        error: String(error).slice(0, 1200),
      })
      throw error
    }
  }
  async function write(action, path) {
    const paths = [path].flat()
    const [response] = await Promise.all([
      page.waitForResponse(
        (response) =>
          response.request().method() === 'POST' &&
          paths.includes(new URL(response.url()).pathname),
      ),
      action(),
    ])
    if (!response.ok()) throw new Error(`${path}: HTTP ${response.status()}`)
    return response
  }
  const reload = () => page.reload({ waitUntil: 'domcontentloaded' })
  async function captureLandscape(target, screen, control, { scroll = true } = {}) {
    await check(control).toBeVisible()
    if (scroll) await control.scrollIntoViewIfNeeded()
    await check(control).toBeInViewport({ ratio: 1 })
    const box = await control.boundingBox()
    if (!box || box.width < 44 || box.height < 44)
      throw new Error(`${screen}: primary control is smaller than 44 × 44 CSS pixels`)
    const geometry = await target.evaluate(() => ({
      width: innerWidth,
      height: innerHeight,
      pageWidth: document.documentElement.scrollWidth,
      touch: navigator.maxTouchPoints > 0,
    }))
    if (
      geometry.width !== landscapeViewport.width ||
      geometry.height !== landscapeViewport.height ||
      geometry.pageWidth > landscapeViewport.width + 1 ||
      !geometry.touch
    )
      throw new Error(`${screen}: unexpected landscape geometry ${JSON.stringify(geometry)}`)
    const file = `${label}-landscape-${screen}.png`
    await target.screenshot({ path: output + file, animations: 'disabled', scale: 'css' })
    screenshots.push(file)
  }
  async function switchToArabic(target) {
    await target.locator('.profile-trigger').click()
    const profilePanel = target.locator('.profile-panel')
    await profilePanel.getByRole('button', { name: 'العربية', exact: true }).click()
    await check(target.locator('html')).toHaveAttribute('dir', 'rtl')
    if (await profilePanel.isVisible()) await target.keyboard.press('Escape')
    await check(profilePanel).toBeHidden()
  }
  const courses = () => page.goto('/?page=app&view=courses', { waitUntil: 'domcontentloaded' })
  const courseRow = () => page.getByRole('row').filter({ hasText: renamedCourse })
  const studentRow = () =>
    page
      .getByRole('row')
      .filter({ has: page.getByRole('button', { name: first, exact: true }) })
      .filter({ has: page.getByRole('cell', { name: 'Learner', exact: true }) })
  const membership = () => page.getByRole('switch', { name: 'Enrolled: ' + name })
  const handbook = () => page.getByRole('checkbox', { name: 'Folder received: ' + name })
  const coursePage = (view) =>
    page.goto(`/?page=app&view=courses&courseView=${view}&course=${course}`, {
      waitUntil: 'domcontentloaded',
    })
  const findStudent = async () => page.getByRole('searchbox', { name: 'Find a student' }).fill(name)
  const form = () => page.locator('form.role-editor')
  async function saveStudent() {
    const submit = page.getByRole('button', { name: 'Save student', exact: true })
    await write(() => submit.click(), '/api/admin/students')
    // Wait for both the confirmed write and the local return to the roster.
    await check(submit).toHaveCount(0)
  }
  async function editStudent() {
    await page.goto('/?page=app&tab=roster&rosterStudentStatus=all', {
      waitUntil: 'domcontentloaded',
    })
    await findStudent()
    await studentRow()
      .getByRole('button', { name: /^Open student/ })
      .click()
    await page.getByRole('button', { name: 'Edit student', exact: true }).click()
  }
  await page.goto('/?page=app&view=courses', { waitUntil: 'domcontentloaded' })
  await page.getByLabel('Phone number', { exact: true }).fill('+12025551000')
  await page.getByLabel('Password', { exact: true }).fill(password)
  await page.getByRole('button', { name: 'Sign in', exact: true }).click()
  await check(page.getByRole('button', { name: 'Create course' })).toBeVisible()

  await step('android-landscape-teacher-attendance-and-student-visibility', auditLandscape)

  await step('01-create-course', async () => {
    await page.getByRole('button', { name: 'Create course' }).click()
    await page.getByLabel('Course name').fill(courseName)
    await write(
      () => page.getByRole('button', { name: 'Save course' }).click(),
      '/api/admin/courses',
    )
    await check(page.getByRole('row').filter({ hasText: courseName })).toBeVisible()
    await reload()
    await check(page.getByRole('row').filter({ hasText: courseName })).toBeVisible()
  })
  await step('02-edit-course', async () => {
    await page
      .getByRole('row')
      .filter({ hasText: courseName })
      .getByRole('button', { name: 'Edit', exact: true })
      .click()
    await page.getByLabel('Course name').fill(renamedCourse)
    await write(
      () => page.getByRole('button', { name: 'Save course' }).click(),
      '/api/admin/courses',
    )
    await check(courseRow()).toBeVisible()
    await reload()
    await check(courseRow()).toBeVisible()
    await courseRow().getByRole('button', { name: 'Manage students' }).click()
    course = new URL(page.url()).searchParams.get('course')
    if (!course) throw new Error('Course navigation did not contain an ID')
  })
  await step('03-create-roster-student', async () => {
    await page.goto('/?page=app', { waitUntil: 'domcontentloaded' })
    await page.getByRole('button', { name: 'Add student', exact: true }).click()
    await form().getByLabel('First name').fill(first)
    await form().getByLabel('Last name').fill('Learner')
    await check(form().getByRole('combobox', { name: /^Teacher/ })).toHaveCount(0)
    await saveStudent()
    await coursePage('students')
    await findStudent()
    await check(membership()).not.toBeChecked()
  })
  await step('04-search-and-edit-student-fields', async () => {
    await editStudent()
    await form().getByLabel('WhatsApp number').fill('+12025559999')
    await form().getByLabel('Location').fill('Synthetic district')
    await form().getByLabel('Birth year').fill('2001')
    await saveStudent()
    await editStudent()
    await check(form().getByLabel('Location')).toHaveValue('Synthetic district')
    await check(form().getByLabel('Birth year')).toHaveValue('2001')
    await check(form().getByLabel('WhatsApp number')).toHaveValue('+12025559999')
  })
  await step('05-enroll-student-separately', async () => {
    await coursePage('students')
    await findStudent()
    await write(() => membership().click(), '/api/admin/enrollments/membership')
    await check(membership()).toBeChecked()
    await reload()
    await findStudent()
    await check(membership()).toBeChecked()
  })
  await step('06-assign-course-group', async () => {
    await coursePage('groups')
    await page.getByRole('button', { name: 'Add group', exact: true }).click()
    await page.getByLabel('Group name').fill('Audit group')
    await write(
      () => page.getByRole('button', { name: 'Save', exact: true }).click(),
      '/api/groups/save',
    )
    await coursePage('students')
    await findStudent()
    const group = page.getByLabel('Course group: ' + name)
    await write(() => group.selectOption({ label: 'Audit group' }), '/api/groups/enrollments')
    await reload()
    await findStudent()
    await check(group.locator('option:checked')).toHaveText('Audit group')
  })
  await step('07-move-course-teacher-group', async () => {
    await coursePage('groups')
    await page.getByRole('link', { name: 'Course teacher assignments' }).click()
    const group = page
      .locator('details')
      .filter({ has: page.locator('summary').filter({ hasText: 'Unassigned' }) })
    await group.locator('summary').click()
    await group.getByRole('button', { name: `Move ${name} to group` }).click()
    await write(
      () =>
        page
          .getByRole('dialog')
          .getByRole('button', { name: 'Fixture teacher 2', exact: true })
          .click(),
      '/api/admin/enrollments/assignment',
    )
    await reload()
    const target = page
      .locator('details')
      .filter({ has: page.locator('summary').filter({ hasText: 'Fixture teacher 2' }) })
    await target.locator('summary').click()
    await check(target.getByRole('button', { name: `Move ${name} to group` })).toBeVisible()
    await coursePage('students')
    await findStudent()
    await check(page.getByLabel('Course group: ' + name).locator('option:checked')).toHaveText(
      'Audit group',
    )
  })
  await step('07b-record-course-pages', async () => {
    await page.goto(`/?page=app&view=points&course=${course}`, { waitUntil: 'domcontentloaded' })
    await page.getByRole('button', { name: 'Add pages', exact: true }).click()
    const student = page.getByRole('combobox', { name: 'Student' })
    await student.fill(name)
    await student.press('Enter')
    await check(page.getByLabel('Change course', { exact: true })).toHaveAttribute(
      'title',
      renamedCourse,
    )
    await check(page.getByRole('combobox', { name: 'Course credit' })).toHaveCount(0)
    await page.getByLabel('From page or surah').fill('5')
    await page.getByLabel('To page or surah').fill('6')
    await page.getByRole('button', { name: 'Save', exact: true }).click()
    await check(page.getByText('Saved.', { exact: true })).toBeVisible()
    await page.goto(`/?page=app&view=points&course=${course}`, { waitUntil: 'domcontentloaded' })
    await check(page.getByText('5 → 6', { exact: true })).toBeVisible()
    await reload()
    await check(page.getByText('5 → 6', { exact: true })).toBeVisible()
  })
  await step('07c-record-course-manual-points', async () => {
    await page.goto(`/?page=app&view=points&pointsView=manual&pointsAction=add&course=${course}`, {
      waitUntil: 'domcontentloaded',
    })
    const student = page.getByRole('combobox', { name: 'Student' })
    await student.fill(name)
    await student.press('Enter')
    const teacher = page.getByRole('combobox', { name: 'Teacher', exact: true })
    await teacher.fill('Fixture teacher 2')
    await teacher.press('Enter')
    await check(teacher).toHaveValue('Fixture teacher 2')
    await page
      .getByRole('combobox', { name: 'Course credit' })
      .selectOption({ label: renamedCourse })
    await page.getByLabel('Points', { exact: true }).fill('7')
    await page.getByLabel('Reason').fill('Synthetic audit points')
    await page.getByRole('button', { name: 'Save', exact: true }).click()
    await check(page.getByText('Saved.', { exact: true })).toBeVisible()
    await page.goto(`/?page=app&view=points&pointsView=manual&course=${course}`, {
      waitUntil: 'domcontentloaded',
    })
    await check(page.getByText('Synthetic audit points', { exact: true })).toBeVisible()
    await reload()
    await check(page.getByText('Synthetic audit points', { exact: true })).toBeVisible()
  })
  await step('08-mark-folder-received', async () => {
    await coursePage('students')
    await findStudent()
    await write(() => handbook().click(), '/api/admin/enrollments/materials')
    await check(handbook()).toBeChecked()
    await reload()
    await findStudent()
    await check(handbook()).toBeChecked()
  })
  await step('08b-export-course-qr-cards', async () => {
    await page.goto('/?page=app&view=settings&settingsSection=qr-cards', {
      waitUntil: 'domcontentloaded',
    })
    await page.getByRole('combobox', { name: 'Students', exact: true }).selectOption('course')
    await page.getByRole('combobox', { name: 'Course', exact: true }).selectOption(course)
    await page
      .getByRole('combobox', { name: 'Course students', exact: true })
      .selectOption('enrolled')
    const [pdf] = await Promise.all([
      page.waitForEvent('download'),
      write(
        () => page.getByRole('button', { name: 'Download PDF' }).click(),
        '/api/admin/qr-cards/export',
      ),
    ])
    if (!pdf.suggestedFilename().endsWith('.pdf') || (await pdf.failure()))
      throw new Error('QR card PDF download failed')
  })
  await step('09-mark-today-attendance', async () => {
    await page.goto(`/?page=app&tab=attendance&course=${course}&date=${date}`, {
      waitUntil: 'domcontentloaded',
    })
    const mark = page
      .getByLabel('Attendance for ' + name)
      .getByRole('button', { name: 'present', exact: true })
    const response = await write(() => mark.click(), '/api/attendance/sync')
    if ((await response.json()).outcomes[0]?.kind !== 'saved')
      throw new Error('Attendance was not saved')
    await reload()
    await check(mark).toHaveAttribute('aria-pressed', 'true')
  })
  await step('10-tally-and-export-course-points', async () => {
    await coursePage('points')
    const tally = page.getByRole('region', { name: 'Course points tally' })
    const row = tally
      .getByRole('row')
      .filter({ has: page.getByRole('button', { name: first, exact: true }) })
    await check(row.locator('[data-label="Total"]')).toHaveText('27')
    await tally.getByLabel('Points per page').fill('5')
    await check(row.locator('[data-label="Total"]')).toHaveText('17')
    const downloading = page.waitForEvent('download')
    await tally.getByRole('button', { name: 'Export Excel' }).click()
    const download = await downloading
    if (download.suggestedFilename() !== 'course-points.xlsx' || (await download.failure()))
      throw new Error('Course points workbook download failed')
  })
  await step('11-arabic-points-at-phone-width', async () => {
    await page.setViewportSize({ width: 320, height: 800 })
    await page.locator('.profile-trigger').click()
    await page
      .locator('.profile-panel')
      .getByRole('button', { name: 'العربية', exact: true })
      .click()
    await check(page.getByRole('region', { name: 'جدول نقاط الدورة' })).toBeVisible()
    await check(page.locator('html')).toHaveAttribute('dir', 'rtl')
    if (await page.evaluate(() => document.documentElement.scrollWidth > innerWidth))
      throw new Error('Course points page overflows at 320px')
    const language = page
      .locator('.profile-panel')
      .getByRole('button', { name: 'English', exact: true })
    if (!(await language.isVisible())) await page.locator('.profile-trigger').click()
    await language.click()
    await check(page.getByRole('region', { name: 'Course points tally' })).toBeVisible()
    await page.setViewportSize({ width: 1440, height: 900 })
  })
  await step('16-correct-attendance', async () => {
    await page.goto(`/?page=app&tab=attendance&course=${course}&date=${date}`, {
      waitUntil: 'domcontentloaded',
    })
    await page.getByRole('button', { name: `Correct this mark: ${name}` }).click()
    await page.getByLabel('Reason', { exact: true }).fill('Synthetic audit correction')
    await write(
      () => page.getByRole('button', { name: 'Append correction' }).click(),
      ['/api/events', '/api/events/correct'],
    )
    await check(page.getByRole('dialog')).not.toBeVisible()
    await reload()
    await check(
      page
        .getByLabel('Attendance for ' + name)
        .getByRole('button', { name: 'present', exact: true }),
    ).toHaveAttribute('aria-pressed', 'false')
  })
  await step('17-clear-folder-receipt', async () => {
    await coursePage('students')
    await findStudent()
    await write(() => handbook().click(), '/api/admin/enrollments/materials')
    await check(handbook()).not.toBeChecked()
    await reload()
    await findStudent()
    await check(handbook()).not.toBeChecked()
  })
  await step('18-withdraw-course-membership', async () => {
    await write(() => membership().click(), '/api/admin/enrollments/assignment')
    await reload()
    await findStudent()
    await check(membership()).not.toBeChecked()
  })
  for (const [number, field] of [
    ['19', 'WhatsApp number'],
    ['20', 'Location'],
    ['21', 'Birth year'],
  ]) {
    await step(`${number}-clear-student-${field.toLowerCase().replaceAll(' ', '-')}`, async () => {
      await editStudent()
      await form().getByLabel(field).fill('')
      await saveStudent()
      await editStudent()
      await check(form().getByLabel(field)).toHaveValue('')
    })
  }
  await step('22-deactivate-created-student', async () => {
    await editStudent()
    await form().getByLabel('Active', { exact: true }).uncheck()
    await saveStudent()
    await editStudent()
    await check(form().getByLabel('Active', { exact: true })).not.toBeChecked()
  })
  async function auditLandscape() {
    const hash = createHash('md5').update('course-1').digest('hex')
    const fixtureCourse = [
      hash.slice(0, 8),
      hash.slice(8, 12),
      '4' + hash.slice(13, 16),
      '8' + hash.slice(17, 20),
      hash.slice(20),
    ].join('-')
    const landscape = {
      ...devices['Pixel 7'],
      baseURL: `http://127.0.0.1:${proxyPort}`,
      screen: landscapeViewport,
      viewport: landscapeViewport,
      timezoneId: 'Asia/Damascus',
    }
    const teacherContext = await browser.newContext(landscape)
    const studentContext = await browser.newContext(landscape)
    try {
      for (const context of [teacherContext, studentContext])
        await context.addInitScript(() => localStorage.setItem('halaqa-language-preference', 'en'))
      const teacher = await teacherContext.newPage()
      const student = await studentContext.newPage()
      async function signIn(target, destination, phone) {
        await target.goto(destination, { waitUntil: 'domcontentloaded' })
        await target.getByLabel('Phone number', { exact: true }).fill(phone)
        await target.getByLabel('Password', { exact: true }).fill(password)
        await target.getByRole('button', { name: 'Sign in', exact: true }).click()
      }
      const fixtureName = 'Fixture learner 0001'
      await signIn(
        teacher,
        `/?page=app&tab=attendance&course=${fixtureCourse}&date=${date}`,
        '+12025551001',
      )
      const mark = teacher
        .getByLabel('Attendance for ' + fixtureName)
        .getByRole('button', { name: 'present', exact: true })
      await check(mark).toBeEnabled()
      await captureLandscape(teacher, 'attendance-en', mark)
      await signIn(student, '/?page=app', '+12025552001')
      await check(student.getByRole('heading', { name: 'My attendance' })).toBeVisible()
      const saved = teacher.waitForResponse(
        (response) =>
          response.request().method() === 'POST' &&
          new URL(response.url()).pathname === '/api/attendance/sync',
      )
      await mark.tap()
      const response = await saved
      if (!response.ok() || (await response.json()).outcomes[0]?.kind !== 'saved')
        throw new Error('Teacher attendance was not saved')
      await teacher.reload({ waitUntil: 'domcontentloaded' })
      await check(mark).toHaveAttribute('aria-pressed', 'true')
      await student.reload({ waitUntil: 'domcontentloaded' })
      const row = student.getByRole('row').filter({ has: student.getByText(date, { exact: true }) })
      await check(row.getByText('present', { exact: true })).toBeVisible()
      await captureLandscape(
        student,
        'student-en',
        student.getByRole('button', { name: 'Refresh', exact: true }),
      )
      await teacher.getByRole('button', { name: fixtureName, exact: true }).click()
      const notes = teacher.getByRole('region', { name: 'Student notes' })
      await notes.getByRole('button', { name: 'Add note', exact: true }).click()
      const note = 'Private synthetic audit note ' + Date.now()
      await notes.getByLabel('Note', { exact: true }).fill(note)
      await notes.getByLabel('Tags, separated by commas').fill('benchmark, follow-up')
      const saveNote = notes.getByRole('button', { name: 'Save note', exact: true })
      await captureLandscape(teacher, 'note-en', saveNote)
      const noteSaved = teacher.waitForResponse(
        (result) =>
          result.request().method() === 'POST' &&
          new URL(result.url()).pathname === '/api/student/sync',
      )
      await saveNote.tap()
      if (!(await noteSaved).ok()) throw new Error('Teacher note was not saved')
      await teacher.reload({ waitUntil: 'domcontentloaded' })
      await check(notes.getByText(note, { exact: true })).toBeVisible()
      await student.reload({ waitUntil: 'domcontentloaded' })
      await check(student.getByText(note, { exact: true })).toHaveCount(0)
      await student.goto('/?page=app&view=settings&settingsSection=qr-cards', {
        waitUntil: 'domcontentloaded',
      })
      await check(student.getByRole('heading', { name: 'My attendance' })).toBeVisible()
      await check(student.getByRole('heading', { name: 'Manage QR Codes' })).toHaveCount(0)
      await teacher.goto(`/?page=app&course=${fixtureCourse}&date=${date}`, {
        waitUntil: 'domcontentloaded',
      })
      const primary = teacher.locator('.dashboard-primary')
      const followup = teacher.locator('.dashboard-student').first()
      async function checkFollowupName() {
        await check(followup).toBeVisible()
        await check
          .poll(() =>
            followup.evaluate((button) => {
              const name = new Range()
              name.selectNodeContents(button)
              const { top, bottom } = name.getBoundingClientRect()
              return top >= 0 && bottom <= innerHeight
            }),
          )
          .toBe(true)
      }
      await checkFollowupName()
      await captureLandscape(teacher, 'dashboard-en', primary, { scroll: false })
      await switchToArabic(teacher)
      await teacher.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }))
      await checkFollowupName()
      await captureLandscape(teacher, 'dashboard-ar', primary, { scroll: false })
      await switchToArabic(student)
      await captureLandscape(
        student,
        'student-ar',
        student.getByRole('button', { name: 'تحديث', exact: true }),
      )
    } finally {
      await teacherContext.close()
      await studentContext.close()
    }
  }

  await step('23-close-created-course', async () => {
    await courses()
    await write(
      () => courseRow().getByRole('button', { name: 'Close course' }).click(),
      '/api/admin/courses/status',
    )
    await reload()
    await check(courseRow()).toContainText('Closed')
  })
} finally {
  if (browser) await browser.close()
  await meter.close()
  const resources = stopResources ? await stopResources() : []
  await writeFile(
    output + label + '-audit.json',
    JSON.stringify(
      { label, date, steps, screenshots, errors, requests: meter.samples, resources },
      null,
      2,
    ) + '\n',
  )
}
