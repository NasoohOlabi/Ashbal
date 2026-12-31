import { expect, type Page, type TestInfo } from '@playwright/test'
import { mockSyntheticNotebook } from './syntheticNotebook'

export async function verifyWorkspaceBack(page: Page, info: TestInfo, language: 'en' | 'ar') {
  await mockSyntheticNotebook(page)
  await page.addInitScript(
    (locale) => localStorage.setItem('halaqa-language-preference', locale),
    language,
  )
  const ar = language === 'ar'
  const nav = page.getByRole('navigation', { name: ar ? 'التنقل الرئيسي' : 'Main navigation' })
  const students = nav.getByRole('button', { name: ar ? 'الطلاب' : 'Students', exact: true })
  const settings = nav.getByRole('button', { name: ar ? 'الإعدادات' : 'Settings', exact: true })
  const teachers = page.getByRole('link', { name: ar ? 'المعلمون' : 'Teachers', exact: true })
  await page.route('**/before-workspace', (route) =>
    route.fulfill({ contentType: 'text/html', body: '<title>Previous site</title>' }),
  )
  await page.goto('/before-workspace')
  await page.goto('/?page=app')
  await students.click()
  await settings.click()
  await teachers.click()
  await expect(page).toHaveURL(/settingsSection=teachers/)
  await page.reload()
  await expect(
    page.getByRole('button', { name: ar ? 'العودة إلى الإعدادات' : 'Back to settings' }),
  ).toBeVisible()
  await page.goBack()
  await expect(teachers).toBeVisible()
  await info.attach('settings-after-back', {
    body: await page.screenshot(),
    contentType: 'image/png',
  })
  await teachers.click()
  await students.click()
  await expect(page).toHaveURL(/tab=roster/)
  await page.goBack()
  await expect(page.locator('.dashboard')).toBeVisible()
  await page.goBack()
  await expect(page).toHaveURL(/before-workspace/)

  await page.goto('/?page=app&view=settings&settingsSection=teachers')
  await page.getByRole('button', { name: ar ? 'العودة إلى الإعدادات' : 'Back to settings' }).click()
  await expect(teachers).toBeVisible()
  await page.goBack()
  await expect(page.locator('.dashboard')).toBeVisible()
  await page.goBack()
  await expect(page).toHaveURL(/before-workspace/)
}
