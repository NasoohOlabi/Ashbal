import { verifyWorkspaceBack } from './workspaceBackJourney'
import { expectQueued, offlineCheckpoint, reconnect } from './offlineCheckpoint'
import { mockSyntheticNotebook, openNotebookHistory } from './syntheticNotebook'
import { clickRecordAction } from './recordActions'
import { clickAccountAction } from './profileActions'
import { verifyTeacherHome } from './teacherHomeJourney'
import { missedDates, mockDashboardAbsences, sharedAbsenceNames } from './dashboardAbsencesFixture'
import { expect, test } from '@playwright/test'
import { mkdir } from 'node:fs/promises'

for (const language of ['en', 'ar'] as const) {
  test(`workspace Back follows parents in ${language}`, async ({ page }, info) =>
    verifyWorkspaceBack(page, info, language))
  test(
    `teachers use student quick actions on Home in ${language}`,
    { tag: '@offline' },
    async ({ page, isMobile }, testInfo) => {
      await page.setViewportSize({ width: isMobile ? 320 : 1280, height: isMobile ? 720 : 840 })
      await verifyTeacherHome(page, testInfo, language)
    },
  )
}

test('dashboard fits the session controls and add-student icon in both directions', async ({
  page,
}, testInfo) => {
  await mockSyntheticNotebook(page)
  await page.goto('/?page=app')
  await mkdir('.artifacts/verification', { recursive: true })
  for (const language of ['en', 'ar']) {
    const ar = language === 'ar'
    if (ar) await clickAccountAction(page, 'العربية')
    const controls = page.locator('.dashboard-actions')
    await expect(page.locator('.dashboard').getByRole('searchbox')).toHaveCount(0)
    const dateInput = controls.locator('input[type="date"]')
    const status = controls.locator('.dashboard-status')
    const attendance = controls.getByRole('button', {
      name: ar ? 'تسجيل الحضور' : 'Take attendance',
      exact: true,
    })
    const add = controls.getByRole('button', {
      name: ar ? 'إضافة طالب' : 'Add student',
      exact: true,
    })
    await expect(add).toHaveText('')
    await expect(add.locator('svg')).toBeVisible()
    for (const width of testInfo.project.name === 'mobile' ? [320, 360] : [1280]) {
      await page.setViewportSize({ width, height: 844 })
      const [dateBox, statusBox, attendanceBox, addBox] = await Promise.all(
        [dateInput, status, attendance, add].map((control) => control.boundingBox()),
      )
      if (!dateBox || !statusBox || !attendanceBox || !addBox) {
        throw new Error('Dashboard controls must be visible')
      }
      expect(statusBox.y).toBeLessThan(dateBox.y + dateBox.height)
      expect(statusBox.y + statusBox.height).toBeGreaterThan(dateBox.y)
      expect(ar ? statusBox.x < dateBox.x : statusBox.x > dateBox.x).toBe(true)
      expect(addBox.width).toBe(44)
      expect(addBox.height).toBe(44)
      expect(addBox.y).toBeLessThan(attendanceBox.y + attendanceBox.height)
      expect(addBox.y + addBox.height).toBeGreaterThan(attendanceBox.y)
      expect(attendanceBox.y < dateBox.y + dateBox.height).toBe(width === 1280)
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
        true,
      )
      await controls.screenshot({
        path: `.artifacts/verification/dashboard-${width}-${language}.png`,
      })
    }
    await add.click()
    await expect(page).toHaveURL(/view=add-student/)
    await page.goBack()
  }
})

test(
  'dashboard counts implied absences and opens the complete session',
  { tag: '@offline' },
  async ({ page }, testInfo) => {
    await mockSyntheticNotebook(page)
    await page.goto('/?page=app')
    const takeAttendance = page.getByRole('button', { name: 'Take attendance', exact: true })
    const status = page.locator('.dashboard-status')
    const dateInput = page.getByLabel('Session date')
    const today = await dateInput.inputValue()
    await expect(takeAttendance).toBeVisible()
    await expect(
      page.locator('.dashboard-followups > li').filter({ hasText: 'Omar' }).getByRole('list', {
        name: 'Missed dates',
      }),
    ).toBeVisible()
    await expect(status).toHaveText('1 present, 1 absent')
    await dateInput.fill('2001-01-01')
    await expect(status).toHaveText('No attendance recorded')
    await expect(takeAttendance).toBeVisible()
    await dateInput.fill(today)
    await clickAccountAction(page, 'العربية')
    await expect(page.getByRole('button', { name: 'تسجيل الحضور', exact: true })).toBeVisible()
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(
      true,
    )
    await clickAccountAction(page, 'English')
    await takeAttendance.click()
    await expect(page.locator('details.attendance-group')).toHaveCount(0)
    await expect(
      page.getByRole('region', { name: 'Attendance list' }).locator('.student-name-link'),
    ).toHaveText(['أحمد', 'Omar'])
    await expect(
      page
        .getByRole('region', { name: 'Attendance list' })
        .locator('thead th > button.table-sort, thead th:not(:has(button.table-sort))'),
    ).toHaveText(['Student', 'Group', 'Attendance'])
    const mark = page.getByRole('group', { name: 'Attendance for Omar' })
    const present = mark.getByRole('button', { name: 'present', exact: true })
    await expect(mark.getByRole('button')).toHaveCount(1)
    await expect(present).toBeVisible()
    await expect(mark.getByRole('button', { pressed: true })).toHaveCount(0)
    await expect(page.getByRole('button', { name: /Save attendance/ })).toHaveCount(0)
    if (testInfo.project.name === 'mobile') {
      await mkdir('.artifacts/verification', { recursive: true })
      for (const language of ['en', 'ar']) {
        if (language === 'ar') await clickAccountAction(page, 'العربية')
        for (const width of [320, 390, 430, 844]) {
          await page.setViewportSize({ width, height: width === 844 ? 390 : 844 })
          const table = page.getByRole('region', {
            name: language === 'en' ? 'Attendance list' : 'قائمة الحضور',
          })
          expect(
            await table.evaluate((element) => element.scrollWidth <= element.clientWidth),
          ).toBe(true)
          await expect(table.locator('td[data-label]').first()).toBeVisible()
          expect(
            await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
          ).toBe(true)
          await page.screenshot({
            path: `.artifacts/verification/attendance-${width}-${language}.png`,
            fullPage: true,
          })
        }
      }
      await clickAccountAction(page, 'English')
    }
    const offline = await offlineCheckpoint(page)
    if (offline)
      await expect(page.getByRole('status').filter({ hasText: /^Offline/ })).toBeVisible()
    await present.press('Space')
    await expect(present).toHaveAttribute('aria-pressed', 'true')
    if (offline) await expectQueued(page, 1)
    else await expect(page.getByText('Changes saved.', { exact: true })).toBeVisible()
    await page.getByRole('button', { name: 'Dashboard', exact: true }).click()
    await expect(page.getByRole('button', { name: 'Omar', exact: true })).toHaveCount(0)
    await expect(status).toHaveText('2 present, 0 absent')
    if (offline) {
      await reconnect(page)
      await expect(page.getByText('1 pending changes')).toHaveCount(0)
    }
    await openNotebookHistory(page)
    const record = page.locator('li').filter({ hasText: 'Omar' }).filter({ hasText: 'present' })
    await clickRecordAction(record, 'Record details')
    await expect(record.locator('pre')).toContainText('"enrollmentId"')
    for (const language of ['en', 'ar']) {
      if (language === 'ar') await clickAccountAction(page, 'العربية')
      for (const width of [320, 390]) {
        await page.setViewportSize({ width, height: 844 })
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
          true,
        )
      }
    }
    await clickAccountAction(page, 'English')
    await clickRecordAction(record, 'Undo')
    await page.getByLabel('Reason').fill('Correction')
    await page.getByRole('button', { name: 'Append correction' }).click()
    await page.getByRole('button', { name: 'Dashboard', exact: true }).click()
    await expect(
      page.locator('.dashboard-followups').getByRole('button', { name: 'Omar' }),
    ).toBeVisible()
    await expect(status).toHaveText('1 present, 1 absent')
    await takeAttendance.click()
    const lastPresent = page
      .getByRole('group', { name: 'Attendance for أحمد' })
      .getByRole('button', { name: 'present', exact: true })
    await expect(lastPresent).toHaveAttribute('aria-pressed', 'true')
    await lastPresent.click()
    await expect(lastPresent).toHaveAttribute('aria-pressed', 'false')
    await page.getByRole('button', { name: 'Dashboard', exact: true }).click()
    await expect(status).toHaveText('No attendance recorded')
  },
)

test(
  'follow-up uses recorded absences through the selected date',
  { tag: '@offline' },
  async ({ page }, testInfo) => {
    await mockDashboardAbsences(page)
    await page.goto('/?page=app&date=2026-12-12')
    await offlineCheckpoint(page)
    const groups = page.locator('.dashboard-followups > li')
    const firstGroup = groups.first()
    const firstDates = firstGroup.locator('time')
    const groupDateValues = (group: ReturnType<typeof groups.nth>) =>
      group
        .locator('time')
        .evaluateAll((dates) => dates.map((date) => date.getAttribute('datetime')))

    await expect(groups).toHaveCount(5)
    await expect(firstGroup.getByText('6 absences', { exact: true })).toBeVisible()
    await expect(firstGroup.getByRole('button')).toHaveText(sharedAbsenceNames)
    expect(await groupDateValues(firstGroup)).toEqual(missedDates)
    await expect(groups.nth(1).getByRole('button')).toHaveText(['Bilal', 'Dana'])
    await expect(groups.nth(2).getByRole('button')).toHaveText(['Hala'])
    expect(await groupDateValues(groups.nth(1))).toEqual(missedDates.slice(1))
    expect(await groupDateValues(groups.nth(2))).toEqual(
      missedDates.filter((_, index) => index !== 1),
    )
    await expect(firstDates.first().locator('..')).toHaveCSS(
      'border-block-start-color',
      'rgb(220, 38, 38)',
    )

    const expand = page.getByRole('button', { name: 'Show all groups (6)', exact: true })
    await expand.click()
    await expect(groups).toHaveCount(6)
    await expect(groups.last().getByRole('button', { name: 'Tariq' })).toBeVisible()
    await page.getByRole('button', { name: 'Show less', exact: true }).click()
    await expect(groups).toHaveCount(5)

    for (const language of ['en', 'ar']) {
      const ar = language === 'ar'
      if (ar) await clickAccountAction(page, 'العربية')
      const strip = firstGroup.getByRole('list', { name: ar ? 'تواريخ الغياب' : 'Missed dates' })
      await expect(strip.locator('time').first()).toHaveText(
        ar ? /^الاثنين،/ : /^Monday,? 0?7\/12$/,
      )
      await page.evaluate(() => document.fonts.ready)
      for (const width of [320, 662, 1280]) {
        await page.setViewportSize({ width, height: 844 })
        const label = `${language} at ${width}px`
        const layout = await strip.locator('time').evaluateAll((dates) => {
          const range = document.createRange()
          return {
            rows: new Set(dates.map((date) => date.parentElement?.getBoundingClientRect().top))
              .size,
            dateLabelsFit: dates.every((date) => {
              const card = date.parentElement?.getBoundingClientRect()
              range.selectNodeContents(date)
              return (
                !!card &&
                Array.from(range.getClientRects()).every(
                  (rect) => rect.left >= card.left && rect.right <= card.right,
                )
              )
            }),
            studentsBelow: Array.from(
              dates[0].closest('.dashboard-followups > li')?.querySelectorAll('button') ?? [],
            ).every(
              (button) =>
                button.getBoundingClientRect().top >= dates.at(-1)!.getBoundingClientRect().bottom,
            ),
            viewportFits: document.documentElement.scrollWidth <= innerWidth,
          }
        })
        expect(layout.dateLabelsFit, label).toBe(true)
        expect(layout.studentsBelow, label).toBe(true)
        expect(layout.viewportFits, label).toBe(true)
        if (width === 320) expect(layout.rows, label).toBeGreaterThan(1)
        if (width === 1280 || (width === 662 && ar)) expect(layout.rows, label).toBe(1)
        if (width === 320 || width === 1280) {
          await testInfo.attach(`grouped-absences-${language}-${width}`, {
            body: await firstGroup.screenshot(),
            contentType: 'image/png',
          })
        }
      }
    }

    await clickAccountAction(page, 'English')
    await page.getByLabel('Session date').fill('2026-12-11')
    await expect(firstDates.first()).toHaveAttribute('datetime', '2026-12-06')
    await expect(firstDates.last()).toHaveAttribute('datetime', '2026-12-11')
    await page.getByLabel('Session date').fill('2026-12-12')
    const name = firstGroup.getByRole('button', { name: 'Omar', exact: true })
    await name.press('Enter')
    const actions = page.getByRole('dialog').filter({
      has: page.getByRole('button', { name: 'View full profile' }),
    })
    await expect(actions).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(name).toBeFocused()
    await name.click()
    await actions.getByRole('button', { name: 'View full profile' }).click()
    await expect(page.getByRole('heading', { name: 'Student information' })).toBeVisible()
  },
)
