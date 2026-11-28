import { expect, test } from '@playwright/test'
import { z } from 'zod'
import { mockSyntheticNotebook } from './syntheticNotebook'

const courseId = '40000000-0000-4000-8000-000000000017'
const groupId = '40000000-0000-4000-8000-000000000018'
const idSchema = z.object({ id: z.uuid() })
const teacherEdit = idSchema.extend({
  name: z.string(),
  phone: z.string().nullable(),
  email: z.string().nullable(),
  notes: z.string().nullable(),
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

test('group opens directly in its editor and requires a course', async ({ page }) => {
  await mockSyntheticNotebook(page)
  const savedGroup = idSchema.extend({
    name: z.string(),
    teacherId: z.uuid().nullable(),
    courseId: z.uuid(),
  })
  let groups = [
    {
      id: groupId,
      name: 'Existing Group',
      teacherId: null,
      teacherName: null,
      studentIds: [crypto.randomUUID()],
      courseId,
      courseName: 'Course A',
    },
  ]
  await page.route('**/api/groups', (route) =>
    route.fulfill({ json: { groups, courses: [{ id: courseId, name: 'Course A' }] } }),
  )
  await page.route('**/api/groups/save', (route) => {
    const group = savedGroup.parse(route.request().postDataJSON())
    expect(group.courseId).toBe(courseId)
    groups = [
      ...groups.filter(({ id }) => id !== group.id),
      { ...group, teacherId: null, teacherName: null, studentIds: [], courseName: 'Course A' },
    ]
    return route.fulfill({ json: { ok: true } })
  })
  await page.route('**/api/groups/remove', (route) => {
    const { id } = idSchema.parse(route.request().postDataJSON())
    groups = groups.filter((row) => row.id !== id)
    return route.fulfill({ json: { ok: true } })
  })
  await page.goto('/?page=app&view=settings&settingsSection=groups')
  await page.getByRole('button', { name: 'Existing Group', exact: true }).click()
  await expect(page.getByLabel('Group name')).toHaveValue('Existing Group')
  const course = page.getByRole('combobox', { name: 'Course', exact: true })
  await expect(course).toHaveValue(courseId)
  await expect(page.locator('main table')).toHaveCount(0)
  await page.getByLabel('Group name').fill('Renamed Group')
  await page.getByRole('button', { name: 'Save', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Renamed Group', exact: true })).toBeVisible()
  await page.getByRole('button', { name: 'Remove group', exact: true }).click()
  await page.getByRole('button', { name: 'Confirm removal', exact: true }).click()
  await expect(page.getByText('No groups yet.')).toBeVisible()
  await page.getByRole('button', { name: 'Add group', exact: true }).click()
  await page.getByLabel('Group name').fill('New Group')
  const save = page.getByRole('button', { name: 'Save', exact: true })
  await expect(save).toBeDisabled()
  await course.selectOption(courseId)
  await save.click()
  await expect(page.getByRole('heading', { name: 'New Group', exact: true })).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
})
