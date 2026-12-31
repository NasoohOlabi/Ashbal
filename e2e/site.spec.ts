import { expect, test } from '@playwright/test'
import { loadSite } from '../scripts/site'
import { mockSyntheticNotebook } from './syntheticNotebook'

const { profile, palette } = loadSite()

for (const language of ['ar', 'en']) {
  test(`deployed site identity in ${language} @landscape`, async ({ page }, info) => {
    await page.addInitScript(
      (lang) => localStorage.setItem('halaqa-language-preference', lang),
      language,
    )
    const fit = async (container: string, label: string) => {
      const mark = page.locator(container + ' .ashbal-mark:visible')
      await expect(mark).toHaveCount(1)
      await mark.evaluate((image: HTMLImageElement) => image.decode())
      const geometry = await mark.evaluate((image) => {
        const bounds = image.getBoundingClientRect()
        return {
          square: bounds.width === bounds.height && bounds.width > 0,
          radius: getComputedStyle(image).borderRadius,
          overflow: document.documentElement.scrollWidth - innerWidth,
        }
      })
      expect(geometry.square).toBe(true)
      expect(geometry.overflow).toBeLessThanOrEqual(1)
      if (profile.markShape === 'circle') expect(geometry.radius).toBe('50%')
      await info.attach(label, { body: await page.screenshot(), contentType: 'image/png' })
    }
    await page.goto('/')
    await expect(page).toHaveTitle(language === 'ar' ? profile.nameAr : profile.nameEn)
    await expect(page.locator('html')).toHaveAttribute('data-palette', profile.palette)
    const bar = page.locator('meta[name=theme-color]')
    await expect(bar).toHaveAttribute('content', palette.bar)
    const rgb = palette.bar
      .slice(1)
      .match(/../g)
      ?.map((hex) => parseInt(hex, 16))
      .join(', ')
    await expect(page.locator('.home-header')).toHaveCSS('background-color', `rgb(${rgb})`)
    await fit('.home-header', 'homepage')
    await page.locator('.home-sign-in').click()
    await fit('.workspace-auth-header', 'sign-in')
    await page.evaluate(() => localStorage.setItem('halaqa-theme', 'dark'))
    await page.reload()
    await expect(bar).toHaveAttribute('content', palette.dark)
    await fit('.workspace-auth-header', 'dark-sign-in')
    await mockSyntheticNotebook(page)
    await page.goto('/?page=app&view=settings&settingsSection=hub')
    await expect(page.locator('.workspace-brand .ashbal-mark:visible')).toHaveAttribute(
      'alt',
      profile.nameAr,
    )
    await fit('.workspace-brand', 'notebook')
  })
}
