import { expect, test } from '@playwright/test'
import { z } from 'zod'
import type { RosterGroup } from '../src/rosterGroupCatalog'
import { verifyStudentTrash } from './studentTrashJourney'
import { verifyStudentContacts } from './studentContactJourney'
import { verifyRosterPhotos } from './rosterPhotoJourney'
import { stripedProfilePhoto } from './profilePhotoFixture'
import { courseId, mockSyntheticNotebook } from './syntheticNotebook'

const groupId = '40000000-0000-4000-8000-000000000018'
const otherCourseId = '40000000-0000-4000-8000-000000000019'
const otherGroupId = '40000000-0000-4000-8000-000000000020'
const idSchema = z.object({ id: z.uuid() })
const teacherEdit = idSchema.extend({
  name: z.string(),
  phone: z.string().nullable(),
  email: z.string().nullable(),
  notes: z.string().nullable(),
})

for (const language of ['en', 'ar'] as const) {
  test(`roster photos in ${language}`, async ({ page }, info) =>
    verifyRosterPhotos(page, info, language))
  test(`additional student phones on create and edit (${language})`, async ({ page }, testInfo) => {
    if (testInfo.project.name === 'mobile') await page.setViewportSize({ width: 320, height: 844 })
    await verifyStudentContacts(page, testInfo, language)
  })

  test(`students require approval to delete or purge and can be restored (${language})`, async ({
    page,
  }, testInfo) => {
    if (testInfo.project.name === 'mobile') await page.setViewportSize({ width: 320, height: 844 })
    await verifyStudentTrash(page, testInfo, language)
  })
}

test('teachers can view student photos without editing them', async ({ page }) => {
  const { students } = await mockSyntheticNotebook(page, { role: 'teacher' })
  const photo = await stripedProfilePhoto(page)
  await page.route('**/api/roster-photos?*', (route) =>
    route.fulfill({ json: { image: 'data:image/png;base64,' + photo.buffer.toString('base64') } }),
  )
  await page.goto(`/?page=app&view=student&student=${students[0].studentId}&course=${courseId}`)
  await expect(page.locator('.student-details-overview img')).toBeVisible()
  await expect(page.getByRole('button', { name: 'Profile photo', exact: true })).toHaveCount(0)
})

test('teacher contact profile can be created, edited and removed from Settings', async ({
  page,
}) => {
  await mockSyntheticNotebook(page)
  let teacher: z.infer<typeof teacherEdit> | undefined
  await page.route('**/api/admin', (route) =>
    route.fulfill({
      json: {
        accounts: [],
        teachers: [],
        students: [],
        teacherDirectory: teacher
          ? [{ ...teacher, teacherId: teacher.id, groups: [], approvedAccess: false }]
          : [],
      },
    }),
  )
  await page.route('**/api/admin/teachers/save', (route) => {
    teacher = teacherEdit.parse(route.request().postDataJSON())
    return route.fulfill({ json: { ok: true } })
  })
  await page.route('**/api/admin/teachers/remove', (route) => {
    expect(idSchema.parse(route.request().postDataJSON()).id).toBe(teacher?.id)
    teacher = undefined
    return route.fulfill({ json: { ok: true } })
  })
  await page.goto('/?page=app&view=settings&settingsSection=teachers')
  await page.getByRole('button', { name: 'Add teacher', exact: true }).click()
  await page.getByLabel('Name', { exact: true }).fill('Synthetic Teacher Profile')
  await page.getByLabel('Phone', { exact: true }).fill('+12025550117')
  await page.getByLabel('Email', { exact: true }).fill('synthetic@example.test')
  const notes = page.getByRole('textbox', { name: 'Notes', exact: true })
  await notes.fill('Prefers morning groups')
  await page.getByRole('button', { name: 'Save', exact: true }).click()
  const record = page.getByRole('button', { name: 'Synthetic Teacher Profile', exact: true })
  await record.click()
  await expect(page.getByLabel('Phone', { exact: true })).toHaveValue('+12025550117')
  await expect(page.getByLabel('Email', { exact: true })).toHaveValue('synthetic@example.test')
  await expect(notes).toHaveValue('Prefers morning groups')
  await notes.fill('Updated notes')
  await page.getByRole('button', { name: 'Save', exact: true }).click()
  await record.click()
  await expect(notes).toHaveValue('Updated notes')
  await page.getByRole('button', { name: 'Remove teacher', exact: true }).click()
  await expect(
    page.getByText('Current group links will be cleared. History will be kept.'),
  ).toBeVisible()
  await page.getByRole('button', { name: 'Confirm removal', exact: true }).click()
  await expect(page.getByText('No teachers.')).toBeVisible()
})

for (const language of ['en', 'ar']) {
  test(`groups belong to their course (${language})`, async ({ page }, testInfo) => {
    const label = (en: string, ar: string) => (language === 'ar' ? ar : en)
    if (testInfo.project.name === 'mobile') await page.setViewportSize({ width: 320, height: 844 })
    await page.addInitScript(
      (value) => localStorage.setItem('halaqa-language-preference', value),
      language,
    )
    const courses = [
      { id: courseId, name: 'Course A', open: true },
      { id: otherCourseId, name: 'Course B', open: false },
    ]
    const { students, enrollments } = await mockSyntheticNotebook(page, {
      courses,
      names: ['Synthetic Student'],
    })
    enrollments[0].groupId = groupId
    const [student] = students
    await page.route('**/api/admin', (route) =>
      route.fulfill({
        json: {
          accounts: [],
          teachers: [],
          students: [{ ...student, firstName: 'Synthetic', lastName: 'Student', teacherId: null }],
        },
      }),
    )
    const savedGroup = idSchema.extend({
      name: z.string(),
      teacherId: z.uuid().nullable(),
      courseId: z.uuid(),
    })
    let groups: RosterGroup[] = [
      {
        id: groupId,
        name: 'Existing Group',
        teacherId: null,
        teacherName: null,
        studentIds: [student.studentId],
        courseId,
        courseName: 'Course A',
      },
      {
        id: otherGroupId,
        name: 'Other Group',
        teacherId: null,
        teacherName: null,
        studentIds: [],
        courseId: otherCourseId,
        courseName: 'Course B',
      },
    ]
    await page.route(/\/api\/groups(?:\?.*)?$/, (route) => {
      const scope = new URL(route.request().url()).searchParams.get('courseId')
      if (scope !== null) expect(scope).toBe(courseId)
      return route.fulfill({ json: { groups, courses } })
    })
    await page.route('**/api/groups/save', (route) => {
      const group = savedGroup.parse(route.request().postDataJSON())
      expect(group.courseId).toBe(courseId)
      groups = [
        ...groups.filter(({ id }) => id !== group.id),
        {
          ...group,
          teacherName: null,
          studentIds: groups.find(({ id }) => id === group.id)?.studentIds ?? [],
          courseName: 'Course A',
        },
      ]
      return route.fulfill({ json: { ok: true } })
    })
    let permanentMove = false
    await page.route('**/api/groups/transfer', (route) => {
      expect(route.request().postDataJSON()).toEqual({
        studentId: student.studentId,
        groupId: otherGroupId,
      })
      permanentMove = true
      return route.fulfill({ json: { ok: true } })
    })
    await page.route('**/api/groups/enrollments', (route) => {
      expect(route.request().postDataJSON()).toEqual({
        courseId,
        studentIds: [student.studentId],
        groupId: null,
      })
      enrollments[0].groupId = null
      groups = groups.map((group) => ({ ...group, studentIds: [] }))
      return route.fulfill({ json: { ok: true } })
    })
    await page.route('**/api/groups/remove', (route) => {
      const { id } = idSchema.parse(route.request().postDataJSON())
      groups = groups.filter((row) => row.id !== id)
      return route.fulfill({ json: { ok: true } })
    })
    await page.goto(`/?page=app&view=settings&settingsSection=groups&rosterGroup=${otherGroupId}`)
    await expect(page).toHaveURL(/view=courses/)
    await expect(page).not.toHaveURL(/(?:settingsSection|rosterGroup)=/)
    await expect(
      page.getByRole('button', { name: label('Back to settings', 'العودة إلى الإعدادات') }),
    ).toBeVisible()
    await page.getByRole('link', { name: 'Course A', exact: true }).click()
    await page
      .getByRole('link', { name: label('Manage groups', 'إدارة المجموعات'), exact: true })
      .click()
    const groupsUrl = page.url()
    await expect(page.getByRole('button', { name: 'Existing Group' })).toBeVisible()
    await expect(page.getByText('Other Group', { exact: true })).toHaveCount(0)
    await expect(
      page.getByRole('columnheader', { name: label('Course', 'الدورة'), exact: true }),
    ).toHaveCount(0)
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
    await testInfo.attach('course-groups', {
      body: await page.screenshot(),
      contentType: 'image/png',
    })
    await page.getByRole('button', { name: 'Existing Group', exact: true }).click()
    const groupName = page.getByLabel(label('Group name', 'اسم المجموعة'))
    await expect(groupName).toHaveValue('Existing Group')
    await page.reload()
    await expect(groupName).toHaveValue('Existing Group')
    const course = page.getByRole('combobox', { name: label('Course', 'الدورة'), exact: true })
    await expect(course).toHaveCount(0)
    await expect(page.locator('main table')).toHaveCount(0)
    await groupName.fill('Renamed Group')
    const save = page.getByRole('button', { name: label('Save', 'حفظ'), exact: true })
    await save.click()
    await expect(page.getByRole('heading', { name: 'Renamed Group', exact: true })).toBeVisible()
    await page.getByRole('button', { name: label('Move student', 'نقل طالب'), exact: true }).click()
    await page
      .getByRole('searchbox', { name: label('Find a student', 'ابحث عن طالب'), exact: true })
      .fill('Synthetic')
    await page
      .getByRole('combobox', { name: label('Student', 'الطالب'), exact: true })
      .selectOption(student.studentId)
    const destination = page.getByRole('combobox', {
      name: label('Destination group', 'المجموعة الجديدة'),
      exact: true,
    })
    await expect(destination.locator(`option[value="${otherGroupId}"]`)).toHaveCount(0)
    await destination.selectOption('unassigned')
    await save.click()
    await expect(page.getByRole('heading', { name: 'Renamed Group', exact: true })).toBeVisible()
    expect(enrollments[0].groupId).toBeNull()
    await page.getByRole('button', { name: label('Move student', 'نقل طالب'), exact: true }).click()
    const scope = page.getByRole('combobox', { name: label('Assignment', 'التعيين'), exact: true })
    await scope.selectOption('roster')
    await expect(scope).toHaveValue('roster')
    await page
      .getByRole('searchbox', { name: label('Find a student', 'ابحث عن طالب') })
      .fill('Synthetic')
    await page
      .getByRole('combobox', { name: label('Student', 'الطالب'), exact: true })
      .selectOption(student.studentId)
    await destination.selectOption(otherGroupId)
    await save.click()
    await expect.poll(() => permanentMove).toBe(true)
    await expect(page.getByRole('heading', { name: 'Renamed Group', exact: true })).toBeVisible()
    await page
      .getByRole('button', { name: label('Remove group', 'حذف المجموعة'), exact: true })
      .click()
    await page
      .getByRole('button', { name: label('Confirm removal', 'تأكيد الحذف'), exact: true })
      .click()
    await expect(page.getByText(label('No groups yet.', 'لا توجد مجموعات بعد.'))).toBeVisible()
    await page
      .getByRole('button', { name: label('Add group', 'إضافة مجموعة'), exact: true })
      .click()
    await expect(page.locator('.roster-groups header').getByText('Course A')).toBeVisible()
    await expect(save).toBeDisabled()
    await groupName.fill('New Group')
    await expect(course).toHaveCount(0)
    await save.click()
    await expect(page.getByRole('heading', { name: 'New Group', exact: true })).toBeVisible()
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
    const backLabel =
      testInfo.project.name === 'mobile'
        ? label('Back to groups', 'العودة إلى المجموعات')
        : label('Groups', 'المجموعات')
    await page.getByRole('button', { name: backLabel, exact: true }).click()
    await expect(page.getByRole('button', { name: 'New Group', exact: true })).toBeVisible()

    const foreignLink = new URL(groupsUrl)
    foreignLink.searchParams.set('rosterGroupView', 'group')
    foreignLink.searchParams.set('rosterGroup', otherGroupId)
    await page.goto(foreignLink.href)
    await expect(page.getByText(label('Group not found.', 'المجموعة غير موجودة.'))).toBeVisible()
    await expect(groupName).toHaveCount(0)
  })
}
