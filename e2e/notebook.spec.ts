import { expectQueued, offlineCheckpoint, reconnect, runningOffline } from './offlineCheckpoint'
import { courseId, mockSyntheticNotebook, openNotebookHistory } from './syntheticNotebook'
import { clickRecordAction } from './recordActions'
import { clickAccountAction } from './profileActions'
import { expect, test } from '@playwright/test'
import { mkdir } from 'node:fs/promises'

const browserErrors = new WeakMap<object, string[]>()
test.beforeEach(async ({ context, page }) => {
  const errors: string[] = []
  browserErrors.set(context, errors)
  const watch = (tab: typeof page) => {
    tab.on('pageerror', (error) => errors.push(error.message))
    tab.on('console', (message) => {
      if (message.type() === 'error') errors.push(message.text())
    })
  }
  watch(page)
  context.on('page', watch)
})
test.afterEach(async ({ context }, testInfo) => {
  const errors = browserErrors.get(context) ?? []
  // The synthetic lost-response test deliberately aborts one network request.
  const unexpected = errors.filter(
    (error) =>
      !(testInfo.title.includes('lost response') && error.includes('net::ERR_FAILED')) &&
      !(runningOffline() && error.includes('net::ERR_INTERNET_DISCONNECTED')),
  )
  expect(unexpected).toEqual([])
})

test(
  'authenticated notebook supports attendance, notes and corrections',
  { tag: '@offline' },
  async ({ hasTouch, page }, testInfo) => {
    const external: string[] = []
    page.on('request', (request) => {
      if (new URL(request.url()).hostname !== '127.0.0.1') external.push(request.url())
    })
    const { events } = await mockSyntheticNotebook(page, { names: ['أحمد', 'Omar', 'ليلى'] })
    await page.goto('/?page=app')
    const offline = await offlineCheckpoint(page)
    await page.getByRole('button', { name: 'Attendance', exact: true }).click()
    await expect(page.getByRole('button', { name: 'Notes', exact: true })).toHaveCount(0)
    const existingNote = 'Review the last two pages together next session.'
    const newNote = 'راجعت السورة اليوم'
    await expect(page.getByText(existingNote)).toHaveCount(0)
    const sessionDate = await page.getByLabel('Session date').inputValue()
    const marks = page.getByLabel('Attendance for ليلى')
    const present = marks.getByRole('button', { name: 'present', exact: true })
    const absent = marks.getByRole('button', { name: 'absent', exact: true })
    const selected = marks.getByRole('button', { pressed: true })
    let attendancePosts = 0
    page.on('request', (request) => {
      if (request.method() === 'POST' && new URL(request.url()).pathname === '/api/attendance/sync')
        attendancePosts++
    })
    const tileBackgrounds = new Set<string>()
    const iconColors = new Set<string>()
    await expect(selected).toHaveCount(0)
    await present.focus()
    await page.keyboard.press('ArrowRight')
    await expect(absent).toBeFocused()
    await expect(selected).toHaveCount(0)
    await expect(marks.getByRole('button')).toHaveCount(2)
    for (const mark of [present, absent]) {
      await mark.press('Space')
      await expect(mark).toHaveAttribute('aria-pressed', 'true')
      await expect
        .poll(async () => {
          const color = await mark.evaluate((button) => getComputedStyle(button).backgroundColor)
          if (color === 'rgba(0, 0, 0, 0)') return false
          tileBackgrounds.add(color)
          return true
        })
        .toBe(true)
      iconColors.add(await mark.locator('svg').evaluate((icon) => getComputedStyle(icon).color))
    }
    expect(tileBackgrounds.size).toBe(2)
    expect(iconColors.size).toBe(2)
    if (offline) await expectQueued(page, 2)
    else await expect.poll(() => attendancePosts).toBe(2)
    await expect(absent).toBeFocused()
    await expect(absent).toHaveCSS('outline-style', 'solid')
    for (let repeat = 0; repeat < 2; repeat++) {
      if (hasTouch) await absent.tap()
      else await absent.click()
      await expect(absent).toHaveAttribute('aria-pressed', repeat === 0 ? 'false' : 'true')
    }
    if (offline) await expectQueued(page, 4)
    else await expect.poll(() => attendancePosts).toBe(4)
    const addStudentNote = async (text: string, tags = '') => {
      await page.getByRole('button', { name: 'ليلى', exact: true }).click()
      await page.getByRole('button', { name: 'Add note', exact: true }).click()
      await page.getByLabel('Tags, separated by commas').fill(tags)
      await page.getByLabel('Note', { exact: true }).fill(text)
      await page.getByRole('button', { name: 'Save note' }).click()
      await expect(page.getByRole('list', { name: 'Student notes' }).getByText(text)).toBeVisible()
      await page.goBack()
    }
    await addStudentNote(newNote, 'مراجعة, قراءة')
    await expect(
      page.getByLabel('Attendance for ليلى').getByRole('button', { pressed: true }),
    ).toHaveAccessibleName('absent')
    await expect(page.getByText(newNote)).toHaveCount(0)
    if (offline) expect(events).toHaveLength(2)
    else expect(attendancePosts).toBe(4)
    await expect(page.getByRole('button', { name: /Save attendance/ })).toHaveCount(0)
    await page.getByRole('button', { name: 'Summary', exact: true }).click()
    const summaryRow = page.getByRole('row', { name: /ليلى/ })
    await expect(summaryRow.locator('td[data-label="absent"]')).toHaveText('1')
    await page.getByRole('button', { name: 'Attendance', exact: true }).click()
    await page.getByLabel('Session date').fill('2001-01-01')
    await addStudentNote('Earlier session note')
    await expect(page.getByText('Earlier session note')).toHaveCount(0)
    await page.getByRole('button', { name: 'Students', exact: true }).click()
    await expect(page.getByText(newNote)).toHaveCount(0)
    const openStudent = (name: string) =>
      page
        .getByRole('row')
        .filter({ hasText: name })
        .getByRole('button', { name: /^Open student/ })
    const notes = page.getByRole('list', { name: 'Student notes' })
    await openStudent('أحمد').click()
    await expect(notes.getByText(existingNote)).toBeVisible()
    await expect(page.getByText(newNote)).toHaveCount(0)
    await page.goBack()
    await openStudent('ليلى').click()
    const newRecord = notes.getByRole('listitem').filter({ hasText: newNote })
    await expect(newRecord.getByText('#مراجعة', { exact: true })).toBeVisible()
    await expect(newRecord.getByText('#قراءة', { exact: true })).toBeVisible()
    await expect(newRecord.locator('time')).toHaveAttribute('datetime', sessionDate)
    const earlierRecord = notes.getByRole('listitem').filter({ hasText: 'Earlier session note' })
    await expect(earlierRecord.locator('time')).toHaveAttribute('datetime', '2001-01-01')
    await expect(page.getByText(existingNote)).toHaveCount(0)
    if (testInfo.project.name === 'chromium') {
      await mkdir('.artifacts/verification', { recursive: true })
      await page.screenshot({ path: '.artifacts/verification/notebook.png', fullPage: true })
    }
    if (offline) {
      await expectQueued(page, 6)
      await page.reload()
      await expect(newRecord).toBeVisible()
      await expect(earlierRecord).toBeVisible()
      await reconnect(page)
      await page.reload()
      await expect.poll(() => events.length).toBe(8)
    }
    await openNotebookHistory(page)
    const note = page.locator('li').filter({ hasText: newNote })
    await clickRecordAction(note, 'Undo')
    await page.getByLabel('Reason').fill('تصحيح')
    await page.getByRole('button', { name: 'Append correction' }).click()
    await expect(note).toContainText('Undone')
    await expect(page.getByText('Correction: تصحيح')).toBeVisible()
    await page.getByRole('button', { name: 'Attendance', exact: true }).click()
    await page.getByLabel('Session date').fill(sessionDate)
    await expect(
      page.getByLabel('Attendance for ليلى').getByRole('button', { pressed: true }),
    ).toHaveAccessibleName('absent')
    await page.getByRole('button', { name: 'ليلى', exact: true }).click()
    await page.reload()
    await expect(earlierRecord).toBeVisible()
    await expect(page.getByText(newNote)).toHaveCount(0)
    expect(external).toEqual([])
  },
)

test(
  'individual marks persist across student navigation and can be corrected',
  { tag: '@offline' },
  async ({ page }) => {
    const { events } = await mockSyntheticNotebook(page, { names: ['أحمد', 'Omar', 'Lina'] })
    await page.goto('/?page=app')
    const offline = await offlineCheckpoint(page)
    const saved = (count: number) =>
      offline
        ? expectQueued(page, count)
        : expect(page.getByText('Changes saved.', { exact: true })).toBeVisible()
    await page.getByRole('button', { name: /Continue attendance.*2/i }).click()
    const roster = page.getByRole('region', { name: 'Attendance list' })
    const filter = page.getByRole('button', { name: 'Filter options' })
    await filter.click()
    await expect(page.getByRole('button', { name: 'Unmarked' })).toHaveAttribute(
      'aria-pressed',
      'true',
    )
    await expect(roster.getByLabel('Attendance for أحمد')).toHaveCount(0)
    await page.getByRole('button', { name: 'All', exact: true }).click()
    await page
      .getByRole('dialog', { name: 'Filter options' })
      .getByRole('button', { name: 'Close' })
      .click()
    const omar = roster.getByRole('button', { name: 'Omar', exact: true })
    const omarRow = roster
      .getByRole('row')
      .filter({ has: page.getByRole('button', { name: 'Omar', exact: true }) })
    const marks = omarRow.getByLabel('Attendance for Omar')
    const rosterExcused = omarRow.getByText('excused', { exact: true })
    const date = await page.getByLabel('Session date').inputValue()
    await expect(marks.getByRole('button', { name: 'excused', exact: true })).toHaveCount(0)
    await omar.click()
    await expect(page.getByRole('heading', { name: 'Student information' })).toBeVisible()
    await page.goBack()
    await expect(omar).toBeFocused()
    await omar.click()
    const attendance = page.getByRole('region', { name: 'Attendance', exact: true })
    const profileDate = attendance.getByLabel('Session date')
    const excused = attendance.getByRole('button', { name: 'excused', exact: true })
    await expect(profileDate).toHaveValue(date)
    await excused.click()
    await expect(excused).toHaveAttribute('aria-pressed', 'true')
    await saved(1)
    await page.reload()
    await expect(excused).toHaveAttribute('aria-pressed', 'true')
    await profileDate.fill('2001-01-01')
    await expect(excused).toHaveAttribute('aria-pressed', 'false')
    await profileDate.fill(date)
    await expect(excused).toHaveAttribute('aria-pressed', 'true')
    await excused.click()
    await expect(excused).toHaveAttribute('aria-pressed', 'false')
    await saved(2)
    await page.reload()
    await expect(excused).toHaveAttribute('aria-pressed', 'false')
    await excused.click()
    await expect(excused).toHaveAttribute('aria-pressed', 'true')
    await saved(3)
    await page.goBack()
    await expect(rosterExcused).toBeVisible()
    await expect(marks.getByRole('button', { pressed: true })).toHaveCount(0)
    await expect(page.getByRole('button', { name: /Mark .* unmarked present/i })).toHaveCount(0)
    const lina = roster.getByRole('row').filter({ has: page.getByLabel('Attendance for Lina') })
    await lina.getByRole('button', { name: 'present', exact: true }).click()
    await expect(
      page.getByLabel('Attendance for Lina').getByRole('button', { pressed: true }),
    ).toHaveAccessibleName('present')
    await expect(rosterExcused).toBeVisible()
    await expect(
      page.getByLabel('Attendance for أحمد').getByRole('button', { pressed: true }),
    ).toHaveAccessibleName('present')
    await expect(page.getByRole('button', { name: /Save attendance/ })).toHaveCount(0)
    await saved(4)
    const correction = lina.getByRole('button', { name: 'Correct this mark: Lina', exact: true })
    if (offline) {
      await expect(correction).toHaveCount(0)
      expect(events).toHaveLength(2)
      await reconnect(page)
      await page.reload()
      await expect.poll(() => events.length).toBe(6)
    }
    await correction.click()
    await page.getByLabel('Reason', { exact: true }).fill('Wrong student selected')
    await page.getByRole('button', { name: 'Append correction' }).click()
    await expect(lina.getByRole('group').getByRole('button', { pressed: true })).toHaveCount(0)
    await expect(rosterExcused).toBeVisible()
  },
)

test(
  'student search finds a normalized Arabic family name',
  { tag: '@offline' },
  async ({ page }) => {
    await mockSyntheticNotebook(page, { names: ['أحمد', 'Omar', 'سلمى إبراهيم'] })
    await page.goto('/?page=app')
    await offlineCheckpoint(page)
    await page.getByRole('button', { name: 'Students', exact: true }).click()
    await clickAccountAction(page, 'العربية')
    const search = page.getByRole('searchbox', { name: 'ابحث عن طالب' })
    const rows = page.locator('.roster-students-table tbody tr')
    const matchingStudent = rows.filter({ hasText: 'سلمى إبراهيم' })
    const group = page.getByRole('combobox', { name: 'المجموعة', exact: true })
    for (const term of ['ابرا', 'ابراهم']) {
      await search.fill(term)
      await expect(matchingStudent).toBeVisible()
    }
    await group.selectOption('الحلقة الأولى')
    await expect(rows).toHaveCount(0)
    await group.selectOption('')
    await expect(matchingStudent).toBeVisible()
    await search.fill('unrelated')
    await expect(rows).toHaveCount(0)
    await search.clear()
    await expect(rows).toHaveCount(3)
  },
)

test(
  'a signed-in view copies its own address without stray parameters',
  { tag: '@offline' },
  async ({ page, context }) => {
    await context.grantPermissions(['clipboard-read', 'clipboard-write'])
    await page.goto('/?page=app&token=secret')
    await expect(page.getByRole('button', { name: 'Copy link', exact: true })).toHaveCount(0)
    await mockSyntheticNotebook(page)
    const view = `/?page=app&view=notebook&tab=attendance&course=${courseId}`
    await page.goto(`${view}&token=secret`)
    const offline = await offlineCheckpoint(page)
    const expected = new URL(view, page.url()).href
    const copy = page.locator('.copy-view-link > button')
    const manual = page.locator('.copy-view-fallback input')
    await expect(copy).toHaveAccessibleName('Copy link')
    await copy.click()
    await expect(copy).toHaveAccessibleName('Link copied')
    await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(expected)

    await page.evaluate(() => {
      Object.defineProperty(navigator.clipboard, 'writeText', {
        value: () => Promise.reject(new DOMException('Clipboard denied', 'NotAllowedError')),
      })
    })
    await copy.click()
    await expect(manual).toHaveValue(expected)
    await expect(manual).toBeFocused()
    if (offline) await reconnect(page)
    await page.route('**/api/admin/dawn-attendance-journey', (route) =>
      route.fulfill({ json: { dates: [], students: [] } }),
    )
    await page.goto('/')
    await expect(page.locator('.ashbal-home')).toBeVisible()
    await expect(page.getByRole('button', { name: 'Copy link', exact: true })).toHaveCount(0)
  },
)
