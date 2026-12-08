import { expect, test } from '@playwright/test'
import { disconnect, reconnect } from './offlineCheckpoint'
import { mockSyntheticNotebook } from './syntheticNotebook'

const dates = Array.from(
  { length: 10 },
  (_, index) => `2026-11-${String(index + 1).padStart(2, '0')}`,
)
const students = [
  { name: 'Synthetic ten long student name', days: 10 },
  { name: 'Synthetic nine student', days: 9 },
  { name: 'Synthetic eight student', days: 8 },
]

test('admin downloads all milestone PNGs and clears them on sign out', async ({
  page,
}, testInfo) => {
  const { teacher } = await mockSyntheticNotebook(page)
  await page.route('**/api/public/dawn-attendance-journey', (route) =>
    route.fulfill({ json: { dates, patterns: {} } }),
  )
  await page.route('**/api/admin/dawn-attendance-journey**', async (route) => {
    const query = new URL(route.request().url()).searchParams
    if (query.get('milestones') === '1') {
      expect(await route.request().headerValue('x-user-id')).toBe(teacher.id)
      return route.fulfill({
        json: {
          dates,
          students: [
            ...students,
            ...[10, 9, 8].flatMap((days, group) =>
              Array.from({ length: [22, 18, 8][group] }, (_, index) => ({
                name: `Synthetic long student ${days} ${index + 1}`,
                days,
              })),
            ),
          ],
        },
      })
    }
    return route.fulfill({ json: { dates, students: [] } })
  })
  await page.goto('/')
  const posters = page.locator('[data-dawn-milestone-posters]')
  await expect(posters.locator('canvas')).toHaveCount(3)
  for (const student of students) {
    const poster = posters
      .locator('article')
      .filter({ has: page.getByRole('heading', { name: `${student.days} attendance days` }) })
    await expect(poster.getByRole('img')).toHaveAttribute('aria-label', new RegExp(student.name))
    await testInfo.attach(`poster-${student.days}`, {
      body: await poster.locator('canvas').screenshot(),
      contentType: 'image/png',
    })
    const [download] = await Promise.all([
      page.waitForEvent('download'),
      poster.getByRole('button').click(),
    ])
    expect(download.suggestedFilename()).toBe(`dawn-milestone-${student.days}.png`)
    const stream = await download.createReadStream()
    const chunks: Buffer[] = []
    for await (const chunk of stream) chunks.push(Buffer.from(chunk))
    expect(Buffer.concat(chunks).subarray(0, 8)).toEqual(
      Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    )
  }
  await page.evaluate(async () => {
    await fetch('/api/auth/sign-out', { method: 'POST' })
    window.dispatchEvent(new StorageEvent('storage', { key: 'halaqa-session-change' }))
  })
  await expect(posters).toHaveCount(0)
})

test('teachers never request milestone names', async ({ page }) => {
  await mockSyntheticNotebook(page, { role: 'teacher' })
  let requests = 0
  await page.route('**/api/admin/dawn-attendance-journey**', (route) => {
    requests++
    return route.fulfill({ status: 403 })
  })
  await page.goto('/')
  await expect(page.getByRole('button', { name: 'Go to app' })).toBeVisible()
  await expect(page.locator('[data-dawn-milestone-posters]')).toHaveCount(0)
  expect(requests).toBe(0)
})

test(
  'Dawn milestone posters hide offline and reload after reconnect',
  { tag: '@offline' },
  async ({ page }) => {
    await mockSyntheticNotebook(page)
    await page.route('**/api/public/dawn-attendance-journey', (route) =>
      route.fulfill({ json: { dates, patterns: {} } }),
    )
    let requests = 0
    await page.route('**/api/admin/dawn-attendance-journey**', (route) => {
      if (new URL(route.request().url()).searchParams.get('milestones') === '1') {
        requests++
        return route.fulfill({ json: { dates, students } })
      }
      return route.fulfill({ json: { dates, students: [] } })
    })
    await page.goto('/')
    const posters = page.locator('[data-dawn-milestone-posters]')
    await expect(posters.locator('canvas')).toHaveCount(3)
    await disconnect(page, 'public')
    await expect(posters).toHaveCount(0)
    await expect(page.getByRole('heading', { name: 'Attendance journey' })).toBeVisible()
    const beforeReconnect = requests
    await reconnect(page)
    await expect(posters.locator('canvas')).toHaveCount(3)
    expect(requests).toBeGreaterThan(beforeReconnect)
  },
)
