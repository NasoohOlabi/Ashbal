import type { Page } from '@playwright/test'

export async function openCourseSettings(page: Page, ar = false) {
  await page
    .getByRole('navigation', { name: ar ? 'التنقل الرئيسي' : 'Main navigation' })
    .getByRole('button', { name: ar ? 'الإعدادات' : 'Settings', exact: true })
    .click()
  await page
    .getByRole('navigation', { name: ar ? 'أقسام الإعدادات' : 'Settings sections' })
    .getByRole('link', { name: ar ? 'الدورات' : 'Courses', exact: true })
    .click()
}
