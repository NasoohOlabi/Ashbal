import { expect, type Page, type TestInfo } from '@playwright/test'
import { studentTrashActionSchema, type StudentTrashAction } from '../shared/studentTrash'
import { mockSyntheticNotebook } from './syntheticNotebook'

export async function verifyStudentTrash(page: Page, testInfo: TestInfo, language: 'en' | 'ar') {
  const label = (en: string, ar: string) => (language === 'ar' ? ar : en)
  const name = label('Synthetic Example Student', 'طالب تجريبي طويل الاسم')
  const protectedName = label('Student With History', 'طالب له سجل حضور')
  const deletedAt = '2026-11-26T14:15:16.123456Z'
  const mock = await mockSyntheticNotebook(page, { names: [protectedName, name] })
  const [protectedStudent, student] = mock.students
  let state: 'active' | 'inactive' | 'deleted' | 'purged' = 'active'
  const writes: StudentTrashAction[] = []

  await page.addInitScript(
    (value) => localStorage.setItem('halaqa-language-preference', value),
    language,
  )
  await page.route('**/api/admin', (route) =>
    route.fulfill({
      json: {
        accounts: [],
        teachers: [],
        students:
          state === 'active' || state === 'inactive'
            ? [
                {
                  ...student,
                  active: state === 'active',
                  firstName: name,
                  lastName: '',
                  teacherId: null,
                },
              ]
            : [],
      },
    }),
  )
  await page.route('**/api/admin/students/trash', (route) => {
    if (route.request().method() === 'GET') {
      return route.fulfill({
        json: {
          students: [
            {
              studentId: protectedStudent.studentId,
              name: protectedName,
              deletedAt,
              canPurge: false,
            },
            ...(state === 'deleted'
              ? [{ studentId: student.studentId, name, deletedAt, canPurge: true }]
              : []),
          ],
        },
      })
    }
    const change = studentTrashActionSchema.parse(route.request().postDataJSON())
    expect(change.studentId).toBe(student.studentId)
    if ('name' in change) expect(change.name).toBe(name)
    if ('deletedAt' in change) expect(change.deletedAt).toBe(deletedAt)
    writes.push(change)
    state = change.kind === 'delete' ? 'deleted' : change.kind === 'restore' ? 'inactive' : 'purged'
    return route.fulfill({ json: { ok: true } })
  })

  const settings = '/?page=app&view=settings&settingsSection=students'
  const edit = `${settings}&student=${student.studentId}`
  const deleteName = label('Delete student', 'حذف الطالب')
  const confirmName = label('Type the full student name', 'اكتب اسم الطالب الكامل')
  const trashName = label('Deleted students', 'الطلاب المحذوفون')
  const restoreName = label('Restore as inactive', 'استعادة كطالب غير نشط')
  const purgeName = label('Purge student', 'حذف الطالب نهائيًا')

  await page.goto(edit)
  const deleteButton = page.getByRole('button', { name: deleteName, exact: true })
  await deleteButton.click()
  const deleteDialog = page.getByRole('alertdialog', { name: deleteName })
  const deleteConfirmation = deleteDialog.getByRole('button', {
    name: label('Move to deleted students', 'نقل إلى الطلاب المحذوفين'),
    exact: true,
  })
  await expect(deleteDialog.getByText(name, { exact: true })).toBeVisible()
  await expect(deleteConfirmation).toBeDisabled()
  await deleteDialog.getByLabel(confirmName).fill(`${name}?`)
  await expect(deleteConfirmation).toBeDisabled()
  await deleteDialog.getByRole('button', { name: label('Cancel', 'إلغاء'), exact: true }).click()
  await expect(deleteDialog).toBeHidden()
  expect(writes).toHaveLength(0)
  await deleteButton.click()
  await deleteDialog.getByLabel(confirmName).fill(name)
  await expect(deleteConfirmation).toBeEnabled()
  await captureStudentTrash(page, testInfo, `confirm-student-delete-${language}`)
  await deleteConfirmation.click()
  await expect(deleteDialog).toBeHidden()
  await expect(page.getByText(name, { exact: true })).toHaveCount(0)
  await page.getByText(trashName, { exact: true }).click()
  await expect(page).toHaveURL(/settingsSection=student-trash/)
  await expect(page.getByText(name, { exact: true })).toBeVisible()
  await expect(page.getByText(protectedName, { exact: true })).toBeVisible()
  await page.reload()
  await expect(page.getByText(name, { exact: true })).toBeVisible()
  const protectedPurge = page
    .getByRole('row')
    .filter({ hasText: protectedName })
    .getByRole('button', { name: purgeName, exact: true })
  await expect(protectedPurge).toBeDisabled()
  const trashRow = page.getByRole('row').filter({ hasText: name })
  const activePurge = trashRow.getByRole('button', { name: purgeName, exact: true })
  await expect(activePurge).toBeEnabled()
  await captureStudentTrash(page, testInfo, `deleted-students-${language}`)

  const restoreButton = trashRow.getByRole('button', { name: restoreName, exact: true })
  await restoreButton.click()
  const restoreDialog = page.getByRole('alertdialog', { name: restoreName })
  await expect(restoreDialog.getByText(name, { exact: true })).toBeVisible()
  await restoreDialog.getByRole('button', { name: restoreName, exact: true }).click()
  await expect(restoreDialog).toBeHidden()
  await expect(page.getByText(name, { exact: true })).toHaveCount(0)
  expect(writes.map(({ kind }) => kind)).toEqual(['delete', 'restore'])

  await page.goto(settings)
  await expect(page.getByText(name, { exact: true })).toHaveCount(0)
  await page
    .getByRole('combobox', { name: label('Student status', 'حالة الطلاب'), exact: true })
    .selectOption('inactive')
  await expect(page.getByText(name, { exact: true })).toBeVisible()
  await page.goto(`${edit}&studentStatus=inactive`)
  await deleteButton.click()
  await deleteDialog.getByLabel(confirmName).fill(name)
  await deleteConfirmation.click()
  await page.getByText(trashName, { exact: true }).click()
  await activePurge.click()
  const purgeDialog = page.getByRole('alertdialog', { name: purgeName })
  const purgeConfirmation = purgeDialog.getByRole('button', {
    name: label('Permanently delete', 'حذف نهائي'),
    exact: true,
  })
  await expect(purgeConfirmation).toBeDisabled()
  await purgeDialog.getByLabel(confirmName).fill(name)
  await captureStudentTrash(page, testInfo, `confirm-student-purge-${language}`)
  await purgeConfirmation.click()
  await expect(purgeDialog).toBeHidden()
  await expect(page.getByText(name, { exact: true })).toHaveCount(0)
  await expect(page.getByText(protectedName, { exact: true })).toBeVisible()
  await expect(protectedPurge).toBeDisabled()
  await expect(activePurge).toHaveCount(0)
  expect(writes.map(({ kind }) => kind)).toEqual(['delete', 'restore', 'delete', 'purge'])
}

async function captureStudentTrash(page: Page, testInfo: TestInfo, name: string) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
    (page.viewportSize()?.width ?? 0) + 1,
  )
  await testInfo.attach(name, {
    body: await page.screenshot({ scale: 'css', animations: 'disabled' }),
    contentType: 'image/png',
  })
}
