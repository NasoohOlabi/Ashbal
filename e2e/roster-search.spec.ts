import { expect, test } from '@playwright/test'
import { courseId, mockSyntheticNotebook } from './syntheticNotebook'

for (const language of ['en', 'ar']) {
  test(`roster search ranks closer names and keeps Refresh beside the filters in ${language}`, async ({
    page,
  }, testInfo) => {
    const ar = language === 'ar'
    const names = ar ? ['نديم الحربي', 'نديم المشموش'] : ['Mira Hale', 'Mira Haddad']
    const query = ar ? 'نديم المشم' : 'Mira Had'
    await page.addInitScript((locale) => {
      localStorage.setItem('halaqa-language-preference', locale)
    }, language)
    await mockSyntheticNotebook(page, { names })
    const mobile = testInfo.project.name === 'mobile'
    if (mobile) await page.setViewportSize({ width: 390, height: 720 })
    await page.goto(`/?page=app&tab=roster&course=${courseId}`)

    const rows = page.locator('.roster-students-table tbody tr')
    const search = page.getByRole('searchbox', { name: ar ? 'ابحث عن طالب' : 'Find a student' })
    const group = page.locator('.workspace-course-filters').getByRole('combobox')
    const refreshLabel = ar ? 'تحديث' : 'Refresh'
    const refresh = page.getByRole('button', { name: refreshLabel, exact: true })
    await expect(rows.first()).toContainText(names[0])
    await search.fill(query)
    await expect(rows).toHaveCount(2)
    await expect.soft(rows.first()).toContainText(names[1], { timeout: 1000 })

    for (const width of mobile ? [390, 320, 430] : [1280]) {
      await page.setViewportSize({ width, height: 720 })
      const searchBox = await search.boundingBox()
      const groupBox = await group.boundingBox()
      const refreshBox = await refresh.boundingBox()
      if (!searchBox || !groupBox || !refreshBox) throw new Error('Roster controls are hidden')
      const bottom = searchBox.y + searchBox.height
      expect.soft(Math.abs(bottom - groupBox.y - groupBox.height)).toBeLessThan(2)
      expect.soft(Math.abs(bottom - refreshBox.y - refreshBox.height)).toBeLessThan(2)
      expect(refreshBox.width).toBeGreaterThanOrEqual(44)
      expect(refreshBox.height).toBeGreaterThanOrEqual(44)
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
        width,
      )
    }
    await expect(refresh).toHaveAttribute('title', refreshLabel)
    const [updated] = await Promise.all([
      page.waitForResponse((response) => new URL(response.url()).pathname === '/api/notebook'),
      refresh.click(),
    ])
    expect(updated.ok()).toBe(true)
    await expect(rows.first()).toContainText(names[1])
    await search.fill('')
    await expect(rows.first()).toContainText(names[0])
  })
}
