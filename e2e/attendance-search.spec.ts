import { expectQueued, offlineCheckpoint } from './offlineCheckpoint'
import { expect, test } from '@playwright/test'
import { mkdir } from 'node:fs/promises'
import { courseId, mockSyntheticNotebook } from './syntheticNotebook'

test(
  'linked Arabic attendance search shows only the assigned group name in a pill',
  { tag: '@offline' },
  async ({ page }, testInfo) => {
    await page.addInitScript(() => localStorage.setItem('halaqa-language-preference', 'ar'))
    await mockSyntheticNotebook(page, {
      names: ['طالب عينة', 'كريم تجريبي', 'غير منتسب'],
      role: 'teacher',
    })
    await page.goto(`/?page=app&view=notebook&tab=attendance&course=${courseId}&q=كريم`)

    await offlineCheckpoint(page)
    const list = page.getByRole('region', { name: 'قائمة الحضور' })
    const row = list.locator('tbody tr')
    await expect(row).toHaveCount(1)
    const pill = row.locator('.attendance-group-pill:visible')
    await expect(pill).toHaveText('الحلقة الأولى')
    await expect(pill).toHaveCSS('border-top-left-radius', '999px')
    if (testInfo.project.name === 'chromium') {
      await expect(list.getByRole('columnheader', { name: /Group/ })).toBeVisible()
    }
    await expect(list.getByText('اسم المجموعة', { exact: true })).toHaveCount(0)
    await expect(list.getByText('المستوى', { exact: true })).toHaveCount(0)
    await expect(list.getByText('Retired enrollment value', { exact: true })).toHaveCount(0)

    await page.getByRole('button', { name: 'مسح البحث', exact: true }).click()
    const unassigned = row.filter({
      has: page.getByRole('button', { name: 'غير منتسب', exact: true }),
    })
    await expect(unassigned).toBeVisible()
    await expect(unassigned.locator('.attendance-group-pill')).toHaveCount(0)
  },
)

for (const language of ['en', 'ar']) {
  test(
    `dawn lantern appears on the attendance session in ${language}`,
    { tag: '@offline' },
    async ({ page }, info) => {
      const ar = language === 'ar'
      const dawnName = 'رجال الفجر'
      const otherCourse = {
        id: '40000000-0000-4000-8000-000000000002',
        name: 'Another course',
        open: true,
      }
      const student = ar ? 'طالب تجريبي' : 'Sample student'
      await page.addInitScript((locale) => {
        localStorage.setItem('halaqa-language-preference', locale)
      }, language)
      await mockSyntheticNotebook(page, {
        courses: [{ id: courseId, name: dawnName, open: true }, otherCourse],
        names: ['First participant', student],
        role: ar ? 'teacher' : 'administrator',
      })
      await page.emulateMedia({ reducedMotion: 'no-preference' })
      if (info.project.name === 'mobile') await page.setViewportSize({ width: 320, height: 720 })
      await page.goto(`/?page=app&view=notebook&tab=attendance&course=${courseId}`)

      await offlineCheckpoint(page)
      const lantern = page.locator('.attendance-dawn-lantern')
      await expect(lantern).toBeInViewport({ ratio: 1 })
      await expect
        .poll(() =>
          lantern.evaluate((image) => image instanceof HTMLImageElement && image.naturalWidth > 0),
        )
        .toBe(true)
      await expect(lantern).toHaveAttribute('aria-hidden', 'true')
      await expect(lantern).toHaveCSS('pointer-events', 'none')
      await expect(lantern).toHaveCSS('animation-name', 'course-dawn-sway')
      await expect(lantern).toHaveCSS('animation-iteration-count', '1')
      await page.emulateMedia({ reducedMotion: 'reduce' })
      await expect(lantern).toHaveCSS('animation-name', 'none')

      const search = page.getByRole('searchbox', { name: ar ? 'ابحث عن طالب' : 'Find a student' })
      await search.fill(student)
      const present = page.getByRole('button', { name: ar ? 'حاضر' : 'present', exact: true })
      await expect(present).toHaveAttribute('aria-pressed', 'false')
      await present.click()
      await expect(present).toHaveAttribute('aria-pressed', 'true')
      await expect(lantern).toBeVisible()
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(
        page.viewportSize()?.width,
      )

      await page.getByRole('button', { name: ar ? 'الملخص' : 'Summary', exact: true }).click()
      await expect(lantern).toHaveCount(0)
      await page.getByRole('button', { name: ar ? 'الجلسة' : 'Session', exact: true }).click()
      await expect(lantern).toBeVisible()

      await page.locator('.workspace-course-switcher summary').click()
      await page
        .locator('.workspace-course-menu')
        .getByRole('button', { name: otherCourse.name, exact: true })
        .click()
      await expect(page.getByRole('heading', { level: 1 })).toContainText(otherCourse.name)
      await expect(lantern).toHaveCount(0)
    },
  )

  test(
    `attendance buttons stay in place when Edit appears and disappears in ${language}`,
    { tag: '@offline' },
    async ({ page }, testInfo) => {
      const ar = language === 'ar'
      const name = ar ? 'كريم تجريبي' : 'Mira Haddad'
      await page.addInitScript((locale) => {
        localStorage.setItem('halaqa-language-preference', locale)
      }, language)
      await mockSyntheticNotebook(page, { names: ['Sample Student', name] })
      if (testInfo.project.name === 'mobile')
        await page.setViewportSize({ width: 320, height: 720 })
      await page.goto(`/?page=app&tab=attendance&course=${courseId}&q=${encodeURIComponent(name)}`)

      const offline = await offlineCheckpoint(page)
      const row = page.locator('.attendance-table tbody tr')
      const marks = row.getByRole('group')
      const present = marks.getByRole('button', { name: ar ? 'حاضر' : 'present', exact: true })
      const edit = row.getByRole('button', { name: ar ? /تصحيح العلامة/ : /Correct this mark/ })
      await expect(present).toHaveAttribute('aria-pressed', 'false')
      await expect(edit).toBeHidden()
      const original = await marks.boundingBox()
      if (!original) throw new Error('Attendance buttons are hidden')

      await present.click()
      await expect(present).toHaveAttribute('aria-pressed', 'true')
      expect((await marks.boundingBox())?.x).toBe(original.x)
      if (offline) {
        await expectQueued(page, 1)
        await expect(edit).toHaveCount(0)
      } else {
        await expect(edit).toBeVisible()
        const pencil = await edit.boundingBox()
        if (!pencil) throw new Error('Attendance correction is hidden')
        if (testInfo.project.name === 'mobile' && !ar)
          expect(pencil.x + pencil.width).toBeLessThanOrEqual(original.x)
        else expect(pencil.x).toBeGreaterThanOrEqual(original.x + original.width)
        expect(pencil.width).toBeGreaterThanOrEqual(44)
        expect(pencil.height).toBeGreaterThanOrEqual(44)
      }

      await present.click()
      await expect(present).toHaveAttribute('aria-pressed', 'false')
      await expect(edit).toBeHidden()
      expect((await marks.boundingBox())?.x).toBe(original.x)
    },
  )

  test(
    `search and mark attendance directly in ${language}`,
    { tag: '@offline' },
    async ({ page }, testInfo) => {
      const ar = language === 'ar'
      const mobile = testInfo.project.name === 'mobile'
      const names = ar
        ? ['طالب تجريبي', 'أَيْمَن علي', 'هدى سالم', 'أيمن العلي']
        : ['Sample Student', 'Mira Haddad', 'Zayd Salem', 'Mira Hadad']
      const term = ar ? 'ايمن علي' : 'Mira Haddad'
      const groupLabel = ar ? 'الحضور للطالب' : 'Attendance for'
      const searchLabel = ar ? 'ابحث عن طالب' : 'Find a student'
      const attendance = (name: string) =>
        page.getByRole('group', {
          name: `${groupLabel} ${name}`,
          exact: true,
        })

      await page.addInitScript((locale) => {
        localStorage.setItem('halaqa-language-preference', locale)
      }, language)
      const arabicStudent = 'طالب جمعة'
      const roster = [
        ...names,
        arabicStudent,
        ...Array.from({ length: 30 }, (_, index) => `Participant ${index}`),
      ]
      await mockSyntheticNotebook(page, {
        names: roster,
        role: 'teacher',
        includeGroupNames: false,
      })
      if (mobile) await page.setViewportSize({ width: 320, height: 720 })
      await page.goto(`/?page=app&tab=attendance&course=${courseId}`)

      const offline = await offlineCheckpoint(page)
      const search = page.getByRole('searchbox', { name: searchLabel })
      const matches = page.getByRole('group', { name: groupLabel })
      const heading = page.getByRole('heading', { level: 1 })
      await expect(search).toBeVisible()
      await expect(heading).toHaveText('Synthetic course')
      await expect(page.locator('.workspace-count')).toHaveCount(0)
      await expect(search).toHaveCSS('direction', ar ? 'rtl' : 'ltr')
      await expect(attendance(names[0])).toBeVisible()
      const filter = page.getByRole('button', { name: ar ? 'خيارات التصفية' : 'Filter options' })
      const dateLabel = ar ? 'تاريخ الجلسة' : 'Session date'
      const date = page.getByLabel(dateLabel, { exact: true })
      await expect(date).toBeVisible()
      await expect(page.getByText(dateLabel, { exact: true })).toBeHidden()
      await page.evaluate(() => document.fonts.ready)
      const sort = page.getByRole('button', { name: ar ? 'خيارات الفرز' : 'Sort options' })
      for (const width of mobile ? [320, 390, 430] : [1280]) {
        await page.setViewportSize({ width, height: 720 })
        const [searchBox, dateBox, headingBox, sortBox, filterBox] = await Promise.all([
          search.boundingBox(),
          date.boundingBox(),
          heading.boundingBox(),
          sort.boundingBox(),
          filter.boundingBox(),
        ])
        if (!searchBox || !dateBox || !headingBox || !sortBox || !filterBox)
          throw new Error('Missing attendance session controls')
        if (mobile && width === 320 && dateBox.y > searchBox.y + 2) {
          expect(dateBox.y).toBeGreaterThanOrEqual(searchBox.y + searchBox.height)
        } else {
          expect(Math.abs(searchBox.y - dateBox.y)).toBeLessThan(2)
          expect(
            ar
              ? dateBox.x + dateBox.width <= searchBox.x
              : searchBox.x + searchBox.width <= dateBox.x,
          ).toBe(true)
        }
        if (mobile) {
          const nativeWidth = await date.evaluate((input) => {
            if (!(input instanceof HTMLInputElement)) throw new Error('Missing native date input')
            const probe = document.createElement('input')
            probe.type = 'date'
            probe.value = input.value
            probe.style.cssText = 'position: absolute; visibility: hidden; max-width: none;'
            input.after(probe)
            const width = probe.getBoundingClientRect().width
            probe.remove()
            return width
          })
          expect(dateBox.width).toBeGreaterThanOrEqual(nativeWidth)
          expect(searchBox.width).toBeGreaterThanOrEqual(96)
          expect(dateBox.height).toBeGreaterThanOrEqual(44)
        } else {
          expect(searchBox.width / dateBox.width).toBeGreaterThan(1.75)
          expect(searchBox.width / dateBox.width).toBeLessThanOrEqual(2.05)
        }
        for (const control of [headingBox, sortBox, filterBox]) {
          expect(control.y + control.height).toBeLessThanOrEqual(searchBox.y)
        }
        expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width)
      }
      const all = ar ? 'الكل' : 'All'
      const withRecords = ar ? 'تم التسجيل' : 'Marked'
      const withoutRecords = ar ? 'لم يُسجَّل' : 'Unmarked'
      await expect(filter).toBeVisible()
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(
        page.viewportSize()?.width,
      )
      const initialRow = page.locator('tbody tr').filter({ has: attendance(names[0]) })
      await expect(initialRow.locator('td')).toHaveCount(2)
      await expect(attendance(names[0]).getByRole('button')).toHaveCount(1)
      if (!mobile) await expect(page.getByRole('columnheader')).toHaveCount(2)
      await expect(heading).toBeInViewport()
      if (mobile) await search.tap()
      else await search.click()
      await expect(search).toBeFocused()
      await expect(search).toBeInViewport({ ratio: 1 })
      await expect(date).toBeInViewport({ ratio: 1 })
      for (const control of [heading, sort, filter]) {
        await expect(control).toBeVisible()
        await expect(control).not.toBeInViewport()
      }
      await page.evaluate(() => window.scrollTo(0, 0))
      await expect(heading).toBeInViewport()
      await expect(sort).toBeInViewport()
      await expect(filter).toBeInViewport()
      if (mobile) await search.tap()
      else await search.click()
      await expect(heading).not.toBeInViewport()
      if (mobile) await page.setViewportSize({ width: 320, height: 450 })
      const lastAttendanceRow = page.locator('.attendance-session tbody tr').last()
      await lastAttendanceRow.scrollIntoViewIfNeeded()
      await expect(attendance('Participant 0')).not.toBeInViewport()
      await page.keyboard.insertText('Participant')
      await expect(attendance('Participant 0')).toBeInViewport({ ratio: 1 })
      await expect(search).toBeFocused()

      await lastAttendanceRow.scrollIntoViewIfNeeded()
      await expect(attendance('Participant 0')).not.toBeInViewport()
      await page.keyboard.press('ControlOrMeta+a')
      await page.keyboard.press('Backspace')
      await expect(search).toBeEmpty()
      await expect(matches).toHaveCount(roster.length)
      await expect(matches.first()).toBeInViewport({ ratio: 1 })
      await expect(search).toBeFocused()

      await search.pressSequentially('[lum')
      await expect(search).toHaveValue('[lum')
      await expect(attendance(arabicStudent)).toBeInViewport({ ratio: 1 })
      await expect(matches).toHaveCount(1)
      await search.fill('')

      await search.pressSequentially(term)
      await expect(search).toBeFocused()
      await expect(search).toHaveCSS('direction', ar ? 'rtl' : 'ltr')
      await expect(attendance(names[0])).toHaveCount(0)
      await expect(attendance(names[2])).toHaveCount(0)
      await expect(matches).toHaveCount(2)
      await expect(matches.first()).toHaveAttribute('aria-label', `${groupLabel} ${names[1]}`)

      const present = attendance(names[1]).getByRole('button', {
        name: ar ? 'حاضر' : 'present',
        exact: true,
      })
      if (mobile) {
        const row = page.locator('tbody tr').filter({ has: attendance(names[1]) })
        const studentName = row.getByRole('button', { name: names[1], exact: true })
        for (const width of [320, 390, 430]) {
          await page.setViewportSize({ width, height: 450 })
          const searchBox = await search.boundingBox()
          const markBox = await present.boundingBox()
          if (!searchBox || !markBox) throw new Error('Missing search input or attendance mark')
          expect(searchBox.y).toBeGreaterThanOrEqual(0)
          expect(searchBox.y).toBeLessThan(180)
          expect(markBox.y).toBeGreaterThan(searchBox.y + searchBox.height)
          expect(markBox.y + markBox.height).toBeLessThanOrEqual(380)
          expect(markBox.height).toBeGreaterThanOrEqual(44)
          const nameBox = await studentName.boundingBox()
          if (!nameBox) throw new Error('Missing student name')
          expect(
            Math.abs(nameBox.y + nameBox.height / 2 - markBox.y - markBox.height / 2),
          ).toBeLessThan(2)
          expect(await row.evaluate((element) => element.clientHeight)).toBeLessThan(80)
          expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width)
          if (width === 390) {
            await mkdir('.artifacts/verification', { recursive: true })
            await page.screenshot({
              path: `.artifacts/verification/compact-attendance-${language}.png`,
              scale: 'css',
            })
          }
        }
        await present.tap()
      } else {
        await present.click()
      }
      await expect(present).toHaveAttribute('aria-pressed', 'true')
      if (offline) {
        await expectQueued(page, 1)
      } else {
        const message = ar ? 'تم حفظ التغييرات.' : 'Changes saved.'
        const toast = page.locator('[data-workspace-toast][data-kind="success"]:visible')
        await expect(toast).toHaveText(message)
        await expect(toast).toBeInViewport({ ratio: 1 })
        await expect(page.locator('main').getByText(message, { exact: true })).toHaveCount(0)
        await toast.getByTitle(ar ? 'إغلاق الإشعار' : 'Close notification').click()
        await expect(toast).toHaveCount(0)
      }

      await search.fill('zzzzzz')
      await expect(search).toHaveCSS('direction', 'ltr')
      await expect(
        page.getByText(ar ? 'لا يوجد طلاب مطابقون.' : 'No matching students.', { exact: true }),
      ).toBeVisible()
      await expect(attendance(names[1])).toHaveCount(0)

      await search.fill(term)
      await page.reload()
      await expect(search).toHaveValue(term)
      await expect(present).toHaveAttribute('aria-pressed', 'true')

      await page
        .getByRole('button', { name: ar ? 'مسح البحث' : 'Clear search', exact: true })
        .click()
      await expect(search).toBeFocused()
      await expect(search).toBeEmpty()
      await expect(search).toHaveCSS('direction', ar ? 'rtl' : 'ltr')
      await expect(attendance(names[0])).toBeVisible()
      await expect(attendance(names[2])).toBeVisible()
      if (mobile) {
        await search.blur()
        await page.evaluate(() => window.scrollTo(0, 480))
        await expect.poll(async () => (await search.boundingBox())?.y).toBeLessThan(48)
        await page.setViewportSize({ width: 320, height: 450 })
      }

      await filter.click()
      const popup = page.getByRole('dialog', { name: ar ? 'خيارات التصفية' : 'Filter options' })
      const clearFilters = popup.getByRole('button', { name: ar ? 'مسح التصفية' : 'Clear filters' })
      const choices = popup.getByRole('group', {
        name: ar ? 'حالة التسجيل' : 'Recording status',
      })
      await expect(choices.getByRole('button')).toHaveCount(3)
      await expect(choices.getByRole('button', { name: all, exact: true })).toHaveAttribute(
        'aria-pressed',
        'true',
      )
      if (mobile && ar) {
        await mkdir('.artifacts/verification', { recursive: true })
        await page.screenshot({
          path: '.artifacts/verification/attendance-filters-ar-320.png',
          scale: 'css',
        })
      }
      const popupBox = await popup.boundingBox()
      if (!popupBox) throw new Error('Missing attendance filter choices')
      expect(popupBox.x).toBeGreaterThanOrEqual(0)
      expect(popupBox.x + popupBox.width).toBeLessThanOrEqual(page.viewportSize()?.width ?? 0)
      const addBox = await popup.locator('.sort-add').boundingBox()
      const clearBox = await clearFilters.boundingBox()
      if (!addBox || !clearBox) throw new Error('Missing attendance filter actions')
      expect(
        Math.abs(addBox.y + addBox.height / 2 - clearBox.y - clearBox.height / 2),
      ).toBeLessThan(2)
      for (const choice of await choices.getByRole('button').all()) {
        expect((await choice.boundingBox())?.height).toBeGreaterThanOrEqual(44)
      }
      await choices.getByRole('button', { name: withoutRecords }).click()
      await expect(popup).toBeVisible()
      await expect(filter.locator('.table-control-count')).toHaveText('1')
      await popup
        .getByLabel(ar ? 'إضافة تصفية' : 'Add filter')
        .selectOption({ label: ar ? 'الطالب' : 'Student' })
      await popup
        .getByRole('searchbox', { name: ar ? 'تصفية الطالب' : 'Filter Student' })
        .fill(names[3])
      await expect(filter.locator('.table-control-count')).toHaveText('2')
      await expect(attendance(names[3])).toBeVisible()
      await expect(page.getByRole('group', { name: groupLabel })).toHaveCount(1)
      await clearFilters.click()
      await expect(filter.locator('.table-control-count')).toHaveCount(0)
      await expect(choices.getByRole('button', { name: all, exact: true })).toHaveAttribute(
        'aria-pressed',
        'true',
      )
      await choices.getByRole('button', { name: withoutRecords }).click()
      await popup.getByRole('button', { name: ar ? 'إغلاق' : 'Close' }).click()
      await search.fill(term)
      await expect(attendance(names[1])).toHaveCount(0)
      await expect(attendance(names[3])).toBeVisible()

      await filter.click()
      await choices.getByRole('button', { name: withRecords, exact: true }).click()
      await page.keyboard.press('Escape')
      await expect(popup).toBeHidden()
      await expect(attendance(names[1])).toBeVisible()
      await expect(attendance(names[3])).toHaveCount(0)
      await page.reload()
      await filter.click()
      await expect(choices.getByRole('button', { name: withRecords, exact: true })).toHaveAttribute(
        'aria-pressed',
        'true',
      )
      await popup.getByRole('button', { name: ar ? 'إغلاق' : 'Close' }).click()
      await expect(attendance(names[1])).toBeVisible()
      await expect(attendance(names[3])).toHaveCount(0)

      const savedDate = await date.inputValue()
      await date.fill('2000-12-29')
      await expect(attendance(names[1])).toHaveCount(0)
      await date.fill(savedDate)
      await expect(attendance(names[1])).toBeVisible()
      await present.click()
      await expect(attendance(names[1])).toHaveCount(0)

      await filter.click()
      await choices.getByRole('button', { name: all, exact: true }).click()
      await popup.getByRole('button', { name: ar ? 'إغلاق' : 'Close' }).click()
      await expect(attendance(names[1])).toBeVisible()
      await expect(attendance(names[3])).toBeVisible()
      await expect(present).toHaveAttribute('aria-pressed', 'false')

      await search.fill(names[2])
      await filter.click()
      await choices.getByRole('button', { name: withoutRecords }).click()
      await page.keyboard.press('Escape')
      const lastMark = attendance(names[2]).getByRole('button', {
        name: ar ? 'حاضر' : 'present',
        exact: true,
      })
      await expect(page.getByRole('group', { name: groupLabel })).toHaveCount(1)
      await lastMark.press('Space')
      await expect(lastMark).toHaveCount(0)
      await expect(filter).toBeFocused()

      await page.getByRole('button', { name: ar ? 'الملخص' : 'Summary', exact: true }).click()
      await expect(page.getByRole('heading', { level: 1 })).toHaveText(
        ar ? 'نظرة عامة على الحضور' : 'Attendance overview',
      )
      await expect(page.locator('.workspace-count')).toHaveCount(0)
    },
  )
}
