import { expect, test, type Locator, type Page } from '@playwright/test'
import { disconnect, reconnect } from './offlineCheckpoint'
import { mockSyntheticNotebook } from './syntheticNotebook'

const dates = Array.from(
  { length: 10 },
  (_, index) => `2026-11-${String(index + 1).padStart(2, '0')}`,
)
const groups = [
  { days: 10, count: 23, artwork: 'tower', title: 'The tower of steady practice', lamps: 0 },
  { days: 9, count: 19, artwork: 'arch', title: 'The lantern arch', lamps: 9 },
  { days: 8, count: 9, artwork: 'gate', title: 'The open gate', lamps: 8 },
]
const studentName = (days: number, index = 1) => {
  if (index === 1) return `Ziad test ${days}`
  if (index === 2) return `Adil test ${days}`
  if (index === 5) return `Abdul Rahman test ${days}`
  return `Sample ${days} ${index}`
}
const students = groups.flatMap(({ days, count }) =>
  Array.from({ length: count }, (_, index) => ({ name: studentName(days, index + 1), days })),
)

async function mockMilestones(page: Page) {
  let requests = 0
  await page.route('**/api/public/dawn-milestones', async (route) => {
    requests++
    expect(await route.request().headerValue('x-user-id')).toBeNull()
    await route.fulfill({ json: { dates, students } })
  })
  return () => requests
}

const posters = (page: Page) => page.locator('[data-dawn-milestone-posters]')
const downloadButtons = (page: Page) => posters(page).getByRole('button', { name: /^Download / })
const poster = (page: Page, days: number) =>
  posters(page).locator(`[data-dawn-milestone="${days}"]`)

async function verifySingleLineNames(scene: Locator) {
  await expect
    .poll(() =>
      scene.getByRole('listitem').evaluateAll((items) => {
        const rows = new Map<string, number>()
        for (const item of items) {
          const row = item.getAttribute('data-dawn-name-row') ?? 'missing'
          rows.set(row, (rows.get(row) ?? 0) + 1)
          const cell = item.getBoundingClientRect()
          const label = item.querySelector('bdi')
          if (!label) return false
          const range = document.createRange()
          range.selectNodeContents(label)
          const lines = [...range.getClientRects()].filter((rect) => rect.width > 0)
          if (
            new Set(lines.map(({ top }) => Math.round(top))).size !== 1 ||
            lines.some(({ left, right }) => left < cell.left - 1 || right > cell.right + 1)
          ) {
            return false
          }
        }
        return (
          !rows.has('missing') &&
          rows.size > 0 &&
          [...rows.values()].every((size) => size === 3 || size === 4)
        )
      }),
    )
    .toBe(true)
}

test('admin downloads the combined milestone PNGs and sign out keeps the names visible', async ({
  page,
}, testInfo) => {
  await mockSyntheticNotebook(page)
  await mockMilestones(page)
  await page.goto('/')
  await expect(downloadButtons(page)).toHaveCount(3)
  for (const { days, count, title } of groups) {
    const card = poster(page, days)
    await expect(card.getByRole('heading', { name: title })).toBeVisible()
    for (const index of [1, count]) {
      await expect(card.getByText(studentName(days, index), { exact: true })).toBeVisible()
    }
    await testInfo.attach(`poster-${days}`, {
      body: await card.screenshot(),
      contentType: 'image/png',
    })
    const [download] = await Promise.all([
      page.waitForEvent('download'),
      card.getByRole('button', { name: `Download ${days} of 10 mornings` }).click(),
    ])
    expect(download.suggestedFilename()).toBe(`dawn-milestone-${days}.png`)
    const stream = await download.createReadStream()
    const chunks: Buffer[] = []
    for await (const chunk of stream) chunks.push(Buffer.from(chunk))
    const png = Buffer.concat(chunks)
    expect(png.subarray(0, 8)).toEqual(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
    await testInfo.attach(`download-${days}`, { body: png, contentType: 'image/png' })
  }
  await page.evaluate(async () => {
    await fetch('/api/auth/sign-out', { method: 'POST' })
    window.dispatchEvent(new StorageEvent('storage', { key: 'halaqa-session-change' }))
  })
  await expect(downloadButtons(page)).toHaveCount(0)
  await expect(poster(page, 10).getByText(studentName(10), { exact: true })).toBeVisible()
})

test('guests see all names with the matching illustrations and can play the tower', async ({
  page,
}) => {
  await mockMilestones(page)
  await page.goto('/')
  await expect(page.locator('[data-dawn-poster-scene]')).toHaveCount(3)
  await expect(page.locator('#dawn-callouts')).toHaveCount(0)
  await page.evaluate(async () => {
    await document.fonts.ready
  })
  for (const { days, artwork, count, title, lamps } of groups) {
    const card = poster(page, days)
    await expect(card.getByRole('heading', { name: title })).toBeVisible()
    const scene = card.locator(`[data-dawn-poster-scene="${artwork}"]`)
    await expect(scene).toBeVisible()
    await expect(scene.locator('li')).toHaveText(
      Array.from({ length: count }, (_, index) => studentName(days, index + 1)),
    )
    await verifySingleLineNames(scene)
    await expect(scene.locator('[data-dawn-lamp]')).toHaveCount(lamps)
    if (lamps) {
      await card.getByRole('button', { name: `Play animation for «${title}»` }).click()
      await expect(scene).toHaveAttribute('data-dawn-poster-playing', 'true')
      await card.getByRole('button', { name: `Stop animation for «${title}»` }).click()
    }
    await expect(page.getByRole('heading', { name: title, exact: true })).toHaveCount(1)
  }
  await expect(downloadButtons(page)).toHaveCount(0)
  const tower = poster(page, 10)
  const title = groups[0].title
  const scene = tower.locator('[data-dawn-poster-scene="tower"]')
  await tower.getByRole('button', { name: `Play animation for «${title}»` }).click()
  await expect(scene).toHaveAttribute('data-dawn-poster-playing', 'true')
  await expect(tower.getByText(studentName(10), { exact: true })).toBeVisible()
  await tower.getByRole('button', { name: `Stop animation for «${title}»` }).click()
  await expect(scene).not.toHaveAttribute('data-dawn-poster-playing', 'true')
  if ((page.viewportSize()?.width ?? 0) < 500) {
    await page.setViewportSize({ width: 320, height: 740 })
    for (const { artwork } of groups) {
      await verifySingleLineNames(page.locator(`[data-dawn-poster-scene="${artwork}"]`))
    }
  }

  await page.route('**/api/public/dawn-milestones', (route) =>
    route.fulfill({ json: { dates, students: students.filter(({ days }) => days === 10) } }),
  )
  await page.reload()
  await expect(scene.locator('li')).toHaveCount(23)
  await expect(page.locator('[data-dawn-poster-scene]')).toHaveCount(3)
  await expect(page.locator('#dawn-callouts')).toHaveCount(0)
})

test('teachers see public names without a download button', async ({ page }) => {
  await mockSyntheticNotebook(page, { role: 'teacher' })
  await mockMilestones(page)
  let privateRequests = 0
  await page.route('**/api/admin/dawn-attendance-journey**', (route) => {
    privateRequests++
    return route.fulfill({ status: 403 })
  })
  await page.goto('/')
  await expect(page.getByRole('button', { name: 'Go to app' })).toBeVisible()
  await expect(poster(page, 10).getByText(studentName(10), { exact: true })).toBeVisible()
  await expect(downloadButtons(page)).toHaveCount(0)
  expect(privateRequests).toBe(0)
})

test(
  'Dawn milestone names stay visible offline and admin downloads return on reconnect',
  { tag: '@offline' },
  async ({ page }) => {
    await mockSyntheticNotebook(page)
    const requests = await mockMilestones(page)
    await page.goto('/')
    await page.evaluate(async () => {
      await navigator.serviceWorker.ready
    })
    await page.reload()
    await expect(downloadButtons(page)).toHaveCount(3)
    await expect(poster(page, 10).getByText(studentName(10), { exact: true })).toBeVisible()
    await disconnect(page, 'public')
    await expect(downloadButtons(page)).toHaveCount(0)
    await expect(poster(page, 10).getByText(studentName(10), { exact: true })).toBeVisible()
    await expect(page.getByRole('heading', { name: 'Attendance journey' })).toBeVisible()
    const beforeReconnect = requests()
    await reconnect(page)
    await expect(downloadButtons(page)).toHaveCount(3)
    await expect.poll(requests).toBeGreaterThan(beforeReconnect)
  },
)
