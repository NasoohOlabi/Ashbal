import { expect, type Page, type TestInfo } from '@playwright/test'

export async function verifyDawnArches(page: Page, info: TestInfo, language: string) {
  await page.evaluate(
    (value) => localStorage.setItem('halaqa-language-preference', value),
    language,
  )
  for (const total of [19, 40]) {
    const dates = Array.from({ length: total }, (_, i) =>
      new Date(Date.UTC(2026, 10, i + 1)).toISOString().slice(0, 10),
    )
    const periods = Array.from({ length: Math.ceil(total / 10) }, (_, i) => ({
      dates: dates.slice(i * 10, i * 10 + 10),
      students: [],
    }))
    await page.route('**/api/public/dawn-milestones?periods=1', (route) =>
      route.fulfill({ json: { all: { dates, students: [] }, periods } }),
    )
    await page.goto('/?dawnPeriod=all')
    await expect(page.locator('html')).toHaveAttribute('lang', language)
    const arc = page.locator(`[data-dawn-milestone="${total - 2}"] .dawn-lantern-arc`)
    await expect(arc.locator('[data-dawn-lamp="lit"]')).toHaveCount(total - 2)
    await expect(arc.locator('[data-dawn-lamp="off"]')).toHaveCount(2)
    await expect(arc.locator('.lantern-guide')).toHaveCount(total === 19 ? 2 : 3)
    const fits = await arc.evaluate((svg) => {
      const bounds = svg.getBoundingClientRect()
      const frames = Array.from(svg.querySelectorAll('.lantern-frame'), (frame) =>
        frame.getBoundingClientRect(),
      )
      return frames.every(
        (a, i) =>
          a.width > 0 &&
          a.left >= bounds.left &&
          a.right <= bounds.right &&
          a.top >= bounds.top &&
          a.bottom <= bounds.bottom &&
          frames
            .slice(i + 1)
            .every(
              (b) =>
                a.right <= b.left || b.right <= a.left || a.bottom <= b.top || b.bottom <= a.top,
            ),
      )
    })
    expect(fits).toBe(true)
    await info.attach(`arches-${total}-${language}`, {
      body: await arc.screenshot({ scale: 'css' }),
      contentType: 'image/png',
    })
  }
}
