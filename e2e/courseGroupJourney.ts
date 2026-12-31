import { expect, type Page, type TestInfo } from '@playwright/test'
import { offlineCheckpoint, reconnect } from './offlineCheckpoint'
import { courseId, mockSyntheticNotebook } from './syntheticNotebook'

export async function expandMembership(page: Page, name: string) {
  if ((page.viewportSize()?.width ?? 0) > 1024) return
  const button = page.getByRole('button', { name: new RegExp(' · ' + name + '$') })
  await expect(button).toHaveAttribute('aria-expanded', 'false')
  await button.click()
  await expect(button).toHaveAttribute('aria-expanded', 'true')
}

export async function verifyCourseGroups(page: Page, info: TestInfo, language: 'en' | 'ar') {
  const ar = language === 'ar'
  await page.addInitScript(
    (value) => localStorage.setItem('halaqa-language-preference', value),
    language,
  )
  const courses = ['Morning', 'Evening', 'Withdrawn'].map((name, i) => ({
    id: i ? crypto.randomUUID() : courseId,
    name,
    open: true,
  }))
  const { students, enrollments } = await mockSyntheticNotebook(page, {
    courses,
    names: ['Synthetic Student'],
  })
  const [student] = students
  const groups = courses.map((course, i) => ({
    id: crypto.randomUUID(),
    name: ['Meadow', 'Orchard', 'Garden'][i],
    courseId: course.id,
    courseName: course.name,
    teacherId: null,
    teacherName: null,
    studentIds: [student.studentId],
  }))
  for (const [index, group] of groups.entries()) {
    enrollments[index] = {
      ...enrollments[0],
      id: crypto.randomUUID(),
      courseId: group.courseId,
      groupId: group.id,
      groupName: group.name,
      active: index < 2,
    }
  }
  await page.route('**/api/admin', (route) =>
    route.fulfill({
      json: {
        accounts: [],
        teachers: [],
        students: [{ ...student, firstName: 'Synthetic', lastName: 'Student', teacherId: null }],
      },
    }),
  )
  await page.route(/\/api\/groups(?:\?.*)?$/, (route) => {
    const scope = new URL(route.request().url()).searchParams.get('courseId')
    return route.fulfill({
      json: { groups: groups.filter((g) => !scope || g.courseId === scope), courses },
    })
  })
  await page.route('**/api/groups/enrollments', (route) => {
    expect(route.request().postDataJSON()).toEqual({
      courseId,
      studentIds: [student.studentId],
      groupId: null,
    })
    enrollments[0].groupId = null
    enrollments[0].groupName = null
    return route.fulfill({ json: { ok: true } })
  })
  async function capture(name: string) {
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(
      true,
    )
    await info.attach(name + '-' + language, {
      body: await page.screenshot({ scale: 'css', animations: 'disabled' }),
      contentType: 'image/png',
    })
  }
  await page.goto(`/?page=app&view=student&student=${student.studentId}&course=${courseId}`)
  await expect(
    page.locator('.student-detail-courses').getByText('Meadow', { exact: true }),
  ).toBeVisible()
  await expect(
    page.locator('.student-detail-courses').getByText('Orchard', { exact: true }),
  ).toBeVisible()
  await expect(page.getByText('Garden', { exact: true })).toHaveCount(0)
  await page
    .locator('.student-detail-courses')
    .getByText('Orchard', { exact: true })
    .scrollIntoViewIfNeeded()
  await capture('active-courses')
  await page
    .getByRole('button', { name: ar ? 'تعديل الطالب' : 'Edit student', exact: true })
    .click()
  const choice = page.getByLabel(ar ? 'مجموعة Morning' : 'Group for Morning', { exact: true })
  await expect(choice).toHaveValue(groups[0].id)
  await expect(choice.locator('option')).toHaveCount(2)
  await choice.scrollIntoViewIfNeeded()
  await capture('edit-course')
  const disconnected = await offlineCheckpoint(page)
  await choice.selectOption('')
  await expect(choice).toHaveValue('')
  if (disconnected) {
    await page.reload()
    await expect(choice).toHaveValue('')
    expect(enrollments[0].groupId).toBe(groups[0].id)
    await reconnect(page)
  }
  await expect.poll(() => enrollments[0].groupId).toBeNull()
  await page.reload()
  await expect(choice).toHaveValue('')
  await expect(
    page.getByLabel(ar ? 'مجموعة Evening' : 'Group for Evening', { exact: true }),
  ).toHaveValue(groups[1].id)
  await page.goto(`/?page=app&view=courses&courseView=students&course=${courseId}&q=Synthetic`)
  await expandMembership(page, 'Synthetic Student')
  const group = page.getByLabel((ar ? 'مجموعة الدورة' : 'Course group') + ': Synthetic Student')
  await expect(group).toHaveValue('')
  await expect(group.locator('option')).toHaveCount(2)
  await group.scrollIntoViewIfNeeded()
  await capture('manage-course')
  const profile = page.getByRole('link', { name: /^Synthetic( Student)?$/ })
  const target = `?page=app&view=student&student=${student.studentId}&course=${courseId}&courseView=students`
  await expect(profile).toHaveAttribute('href', target)
  await page
    .getByRole('combobox', { name: ar ? 'عرض الطلاب' : 'Student view' })
    .selectOption('groups')
  await expect(page.getByRole('checkbox', { name: /Synthetic Student/ })).toBeVisible()
  await expect(profile).toHaveAttribute('href', target)
  await profile.click()
  await expect(page).toHaveURL(
    (url) =>
      url.searchParams.get('view') === 'student' &&
      url.searchParams.get('student') === student.studentId &&
      url.searchParams.get('course') === courseId,
  )
}
