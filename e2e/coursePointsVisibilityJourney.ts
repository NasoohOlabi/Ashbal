import { expect, type Page, type TestInfo } from '@playwright/test'
import { openCourseSettings } from './courseSettings'
import { clickRecordAction, recordActions } from './recordActions'
import { courseId, mockSyntheticNotebook } from './syntheticNotebook'

const otherCourse = {
  id: '40000000-0000-4000-8000-000000000022',
  name: 'Evening course',
  open: true,
}
const dayCourse = { id: courseId, name: 'Dawn course', open: true }

export async function verifyCoursePointsVisibility(
  page: Page,
  info: TestInfo,
  language: 'en' | 'ar',
) {
  const ar = language === 'ar'
  await page.addInitScript(
    (value) => localStorage.setItem('halaqa-language-preference', value),
    language,
  )
  const { courses } = await mockSyntheticNotebook(page, { courses: [dayCourse, otherCourse] })
  const writes: boolean[] = []
  await page.route('**/api/admin/courses', async (route) => {
    const body = route.request().postDataJSON()
    expect(body).toMatchObject({ id: courseId, name: dayCourse.name, requiresEnrollment: true })
    expect(typeof body.pointsEnabled).toBe('boolean')
    const savedCourse = courses.find(({ id }) => id === courseId)
    if (!savedCourse) throw new Error('Missing course fixture')
    savedCourse.pointsEnabled = body.pointsEnabled
    expect(body.visibleToParents).toBe(writes.length > 0)
    savedCourse.visibleToParents = body.visibleToParents
    writes.push(body.pointsEnabled)
    await route.fulfill({ json: { ok: true } })
  })
  await page.route('**/api/points/records?*', (route) =>
    route.fulfill({ json: { records: [], nextBefore: null } }),
  )

  const nav = page.getByRole('navigation', { name: ar ? 'التنقل الرئيسي' : 'Main navigation' })
  const points = nav.getByRole('button', { name: ar ? 'نقاط' : 'Points', exact: true })
  const attendance = nav.getByRole('button', { name: ar ? 'الحضور' : 'Attendance', exact: true })
  const courseMenu = page.locator('.workspace-course-menu')
  const changeCourse = page.getByLabel(ar ? 'تغيير الدورة' : 'Change course')
  const settingsLink = `/?page=app&view=courses&course=${courseId}`
  const list = page.getByRole('heading', { name: ar ? 'الدورات' : 'Courses', exact: true })
  const courseRow = page.getByRole('row').filter({ hasText: dayCourse.name })
  const edit = () => clickRecordAction(courseRow, ar ? 'تعديل' : 'Edit')
  const toggle = page.getByRole('switch', {
    name: ar ? 'إظهار النقاط والواجبات' : 'Show points and homework',
    exact: true,
  })
  const save = page.getByRole('button', { name: ar ? 'حفظ الدورة' : 'Save course', exact: true })

  async function capture(name: string) {
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      (page.viewportSize()?.width ?? 0) + 1,
    )
    await info.attach(`${name}-${language}`, {
      body: await page.screenshot({ scale: 'css', animations: 'disabled' }),
      contentType: 'image/png',
    })
  }

  await page.goto(`/?page=app&course=${courseId}`)
  await expect(points).toBeVisible()
  const targets = () =>
    nav.locator(':scope > :is(button,a)').evaluateAll((items) =>
      items.map((item) => {
        const { x, y, width, height } = item.getBoundingClientRect()
        return [x, y, width, height]
      }),
    )
  const initialTargets = await targets()
  for (const [, , width, height] of initialTargets) {
    expect(width).toBeGreaterThanOrEqual(44)
    expect(height).toBeGreaterThanOrEqual(44)
  }
  expect(
    await nav
      .locator(':scope > :is(button,a) > span:visible')
      .evaluateAll((labels) =>
        labels
          .filter(
            (label) =>
              label.getBoundingClientRect().height >
              parseFloat(getComputedStyle(label).lineHeight) + 1,
          )
          .map((label) => label.textContent),
      ),
  ).toEqual([])
  await openCourseSettings(page, ar)
  await edit()
  const internalCourse = page.getByRole('switch', {
    name: ar ? 'دورة داخلية (للكادر فقط)' : 'Internal course (staff only)',
  })
  await expect(internalCourse).not.toBeChecked()
  await internalCourse.click()
  await expect(toggle).toBeChecked()
  await toggle.click()
  await expect(toggle).not.toBeChecked()
  if (info.project.name === 'mobile-landscape') {
    await expect(toggle).toBeInViewport({ ratio: 0.99 })
    await expect(save).toBeInViewport({ ratio: 0.99 })
  }
  await capture('course-points-setting')
  await save.click()
  await expect(list).toBeVisible()
  expect(writes).toEqual([false])

  // Inspect the row actions at both compact and wide widths.
  const trigger = recordActions(courseRow)
  if (await trigger.isVisible()) await trigger.click()
  await expect(
    page
      .getByRole('button', { name: ar ? 'النقاط' : 'Points', exact: true })
      .and(courseRow.getByRole('button')),
  ).toHaveCount(0)
  await page.keyboard.press('Escape')

  await page.goto(`/?page=app&view=points&pointsAction=add&course=${courseId}`)
  await expect(attendance).toHaveAttribute('aria-current', 'page')
  await expect(page).toHaveURL(new RegExp(`course=${courseId}`))
  expect.soft(await targets()).toEqual(initialTargets)
  await expect(points).toBeDisabled()
  await expect(points).toHaveAttribute(
    'title',
    ar ? 'النقاط غير مفعّلة لهذه الدورة' : 'Points are off for this course',
  )
  await expect(page.locator('.homework-bell')).toHaveCount(0)
  await capture('course-without-points')
  await page.goto(`/?page=app&view=homework&homeworkView=summary&course=${courseId}`)
  await expect(attendance).toHaveAttribute('aria-current', 'page')
  await expect(points).toBeDisabled()
  const messages = nav.getByRole('link', { name: ar ? 'الرسائل' : 'Messages', exact: true })
  const students = nav.getByRole('button', { name: ar ? 'الطلاب' : 'Students', exact: true })
  await page.route('**/api/messages/direct/rooms', (route) =>
    route.fulfill({ json: { rooms: [] } }),
  )
  await page.route('**/api/assistant/chats', (route) => route.fulfill({ json: { chats: [] } }))
  await messages.click()
  await expect(messages).toHaveAttribute('aria-current', 'page')
  await expect(points).toBeDisabled()
  expect(await targets()).toEqual(initialTargets)
  await students.click()
  await expect(students).toHaveAttribute('aria-current', 'page')
  await expect(points).toBeDisabled()
  expect(await targets()).toEqual(initialTargets)

  for (const section of ['points', 'memorization']) {
    await page.goto(`${settingsLink}&courseView=${section}`)
    await expect(page).toHaveURL(/courseView=students/)
    const sections = page.getByRole('navigation', { name: ar ? 'أقسام الدورة' : 'Course sections' })
    await expect(
      sections.getByRole('link', { name: ar ? 'نقاط الدورة' : 'Course points' }),
    ).toHaveCount(0)
    await expect(
      sections.getByRole('link', { name: ar ? 'واجبات الدورة' : 'Course homework' }),
    ).toHaveCount(0)
    await expect(
      sections.getByRole('link', { name: ar ? 'حفظ الدورة' : 'Course memorization' }),
    ).toHaveCount(0)
  }

  await attendance.click()
  await changeCourse.click()
  await courseMenu.getByRole('button', { name: otherCourse.name, exact: true }).click()
  await expect(points).toBeEnabled()
  expect(await targets()).toEqual(initialTargets)
  await messages.click()
  await expect(messages).toHaveAttribute('aria-current', 'page')
  await expect(points).toBeEnabled()
  await students.click()
  await expect(page).toHaveURL(new RegExp(`course=${otherCourse.id}`))
  await expect(points).toBeEnabled()
  await points.click()
  await changeCourse.click()
  await expect(courseMenu.getByRole('button', { name: dayCourse.name, exact: true })).toHaveCount(0)
  await expect(
    courseMenu.getByRole('button', { name: ar ? 'كل النقاط' : 'All points', exact: true }),
  ).toHaveCount(0)
  await expect(points).toHaveAttribute('aria-current', 'page')

  await page.goto(`${settingsLink}&courseView=edit`)
  await expect(internalCourse).toBeChecked()
  await internalCourse.click()
  await expect(toggle).not.toBeChecked()
  await toggle.click()
  await save.click()
  await expect(list).toBeVisible()
  expect(writes).toEqual([false, true])
  await page.goto(`/?page=app&course=${courseId}`)
  await expect(points).toBeVisible()

  const student = 'Synthetic Student'
  await mockSyntheticNotebook(page, {
    userId: crypto.randomUUID(),
    role: 'teacher',
    names: [student],
    courses: [{ ...dayCourse, pointsEnabled: false }, otherCourse],
  })
  await page.goto(`/?page=app&course=${courseId}`)
  const home = page.locator('.dashboard')
  await home.getByRole('searchbox', { name: ar ? 'ابحث عن طالب' : 'Find a student' }).fill(student)
  await expect(points).toBeDisabled()
  await home.getByRole('button', { name: student, exact: true }).click()
  const actions = page.getByRole('dialog', { name: student })
  await expect(
    actions.getByRole('button', { name: ar ? 'إضافة ملاحظة' : 'Add note' }),
  ).toBeVisible()
  await expect(actions.getByRole('button', { name: ar ? 'منح نقاط' : 'Award points' })).toHaveCount(
    0,
  )
  await expect(
    actions.getByRole('button', { name: ar ? 'تسجيل الحفظ' : 'Record memorization' }),
  ).toHaveCount(0)
}
