import { expect, test, type Download, type Page, type TestInfo } from '@playwright/test'
import { readFile } from 'node:fs/promises'
import { disconnect, reconnect } from './offlineCheckpoint'
import { mockSyntheticNotebook } from './syntheticNotebook'
import { verifyDawnArches } from './dawnArchJourney'

const dates = Array.from(
  { length: 10 },
  (_, index) => `2026-11-${String(index + 1).padStart(2, '0')}`,
)
const groups = [
  { days: 10, count: 40, title: 'The tower of steady practice', off: [] },
  { days: 9, count: 18, title: 'The lantern arch', off: [9] },
  { days: 8, count: 4, title: 'The open gate', off: [0, 9] },
]
const studentName = (days: number, index = 1) => {
  if (index === 1) return `Ziad test ${days}`
  if (index === 2) return `Adil test ${days}`
  if (index === 4) return `عبد الرحمن محمد مصطفى عبد الكريم الطويل ${days}`
  return `Sample ${days} ${index}`
}
const students = groups.flatMap(({ days, count }) =>
  Array.from({ length: count }, (_, index) => ({ name: studentName(days, index + 1), days })),
)

const second = {
  dates: Array.from({ length: 7 }, (_, index) => `2026-11-${index + 11}`),
  students: [7, 6, 5].map((days, index) => ({ name: studentName(10, index + 1), days })),
}
const all = {
  dates: [...dates, ...second.dates],
  students: second.students.map(({ name, days }) => ({ name, days: days + 10 })),
}

async function mockMilestones(page: Page) {
  let requests = 0
  await page.route('**/api/public/dawn-milestones?periods=1', async (route) => {
    requests++
    expect(await route.request().headerValue('x-user-id')).toBeNull()
    await route.fulfill({ json: { all, periods: [{ dates, students }, second] } })
  })
  return () => requests
}

const posters = (page: Page) => page.locator('[data-dawn-milestone-posters]')
const downloadButtons = (page: Page) => posters(page).getByRole('button', { name: /^Download / })
const poster = (page: Page, days: number) =>
  posters(page).locator(`[data-dawn-milestone="${days}"]`)

async function checkGif(page: Page, download: Download, days: number, info: TestInfo) {
  expect(download.suggestedFilename()).toBe(`dawn-milestone-${days}.gif`)
  const gif = await readFile(await download.path())
  expect(gif.subarray(0, 6).toString()).toBe('GIF89a')
  expect(gif.readUInt16LE(6)).toBe(1170)
  await info.attach(`download-${days}`, { body: gif, contentType: 'image/gif' })
  const result = await page.evaluate(
    async ({ base64, days }) => {
      const data = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0))
      const decoder = new ImageDecoder({ type: 'image/gif', data })
      await decoder.tracks.ready
      const track = decoder.tracks.selectedTrack!
      const canvas = document.createElement('canvas')
      const ctx = canvas.getContext('2d')!
      async function frame(frameIndex: number) {
        const { image } = await decoder.decode({ frameIndex })
        canvas.width = image.displayWidth
        canvas.height = image.displayHeight
        ctx.drawImage(image, 0, 0)
        image.close()
        return new Uint32Array(ctx.getImageData(0, 0, canvas.width, canvas.height).data.buffer)
      }
      const first = await frame(0)
      // Count distinct bright lanterns inside each arch, excluding the text and name tiles.
      const arches =
        days === 17
          ? [
              [90, 158],
              [158, 241],
            ]
          : [[90, 238]]
      const lights = arches.map(([top, bottom]) => {
        const { width, data } = ctx.getImageData(0, top * 3, canvas.width, (bottom - top) * 3)
        const bright = new Uint8Array(width)
        for (let i = 0; i < data.length; i += 4) {
          if (data[i] > 220 && data[i + 1] > 210 && data[i + 2] > 155) bright[(i / 4) % width] = 1
        }
        return bright.reduce((n, lit, i) => n + Number(lit && !bright[i - 1]), 0)
      })
      const later = await frame(Math.floor(track.frameCount / 2))
      const changes = first.reduce((sum, pixel, i) => sum + Number(pixel !== later[i]), 0)
      const body = arches.at(-1)![1] * 3 * canvas.width
      const namesUnchanged = first.subarray(body).every((p, i) => p === later[body + i])
      const loops = track.repetitionCount === Infinity
      decoder.close()
      return { changes, namesUnchanged, loops, lights }
    },
    { base64: gif.toString('base64'), days },
  )
  expect(result.lights).toEqual(days === 17 ? [9, 8] : [days])
  expect(result.loops).toBe(true)
  expect(result.changes).toBeGreaterThan(500)
  expect(result.namesUnchanged).toBe(true)
}

test('Dawn honor roll switches periods, remembers a selection and exports the selected totals', async ({
  page,
}, testInfo) => {
  await mockSyntheticNotebook(page)
  const requests = await mockMilestones(page)
  if (testInfo.project.name === 'mobile') await page.setViewportSize({ width: 320, height: 740 })
  await page.goto('/')
  const section = posters(page)
  const tabs = section.getByRole('tab')
  const scores = section.locator('.dawn-poster-score')
  await expect(tabs).toHaveText(['All (17 days)', 'Days 1–10', 'Days 11–20'])
  await expect(tabs.nth(1)).toHaveAttribute('aria-selected', 'true')
  await expect(tabs.last().locator('[data-dawn-period-live]')).toHaveCount(1)
  await section.getByRole('button', { name: 'Pause lantern animation' }).click()
  await tabs.last().click()
  await expect(scores).toHaveText(['7/7', '6/7', '5/7'])
  await expect(section.locator('.dawn-posters-meta')).toContainText(/11.*17.*Nov/)
  await expect(section.getByRole('listitem')).toHaveText(second.students.map(({ name }) => name))
  await expect(downloadButtons(page)).toHaveCount(3)
  await expect(section).toHaveAttribute('data-dawn-motion', 'paused')
  await expect(page).toHaveURL(/dawnPeriod=2/)
  for (const language of ['en', 'ar']) {
    if (language === 'ar') {
      await page.getByRole('button', { name: 'العربية', exact: true }).click()
      await expect(tabs.last()).toHaveAccessibleName('الأيام ١١–٢٠')
    }
    await expect(tabs.last()).toHaveAttribute('aria-selected', 'true')
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
    await testInfo.attach(`period-switch-${language}`, {
      body: await section.screenshot({ scale: 'css' }),
      contentType: 'image/png',
    })
  }
  await tabs.first().press('Enter')
  await expect(scores).toHaveText(['17/17', '16/17', '15/17'])
  await expect(section.getByRole('listitem')).toHaveText(all.students.map(({ name }) => name))
  await expect(poster(page, 15).locator('[data-dawn-lamp="lit"]')).toHaveCount(15)
  await expect(poster(page, 15).locator('[data-dawn-lamp="off"]')).toHaveCount(2)
  await expect(page).toHaveURL(/dawnPeriod=all/)
  expect(requests()).toBe(1)
  await page.reload()
  await expect(tabs.first()).toHaveAttribute('aria-selected', 'true')
  await section.getByRole('button', { name: 'إيقاف حركة الفوانيس' }).click()
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    poster(page, 17)
      .getByRole('button', { name: /تنزيل.*١٧.*١٧/ })
      .click(),
  ])
  await checkGif(page, download, 17, testInfo)
  await tabs.nth(1).click()
  await expect(scores).toHaveText(['10/10', '9/10', '8/10'])
  await expect(page).not.toHaveURL(/dawnPeriod/)
  await expect(poster(page, 10).getByRole('listitem')).toHaveCount(40)
  for (const language of ['en', 'ar']) await verifyDawnArches(page, testInfo, language)
})

test('admin downloads animated milestone GIFs and sign out keeps the names visible', async ({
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
    await checkGif(page, download, days, testInfo)
  }
  await page.evaluate(async () => {
    await fetch('/api/auth/sign-out', { method: 'POST' })
    window.dispatchEvent(new StorageEvent('storage', { key: 'halaqa-session-change' }))
  })
  await expect(downloadButtons(page)).toHaveCount(0)
  await expect(poster(page, 10).getByText(studentName(10), { exact: true })).toBeVisible()
})

test('guests see all names in the RTL honor roll with the matching lantern streaks', async ({
  page,
}, testInfo) => {
  await mockMilestones(page)
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.goto('/')
  const section = posters(page)
  const desktop = (page.viewportSize()?.width ?? 0) >= 1024
  if (!desktop) await page.setViewportSize({ width: 320, height: 740 })
  await expect(section).toHaveAttribute('dir', 'rtl')
  await expect(section).toContainText(/1.*10.*2026/)
  await expect(section.locator('canvas, img')).toHaveCount(0)
  for (const { days, count, title, off } of groups) {
    const card = poster(page, days)
    await expect(card.getByRole('heading', { name: title })).toBeVisible()
    await expect(card.getByText(`${days}/10`, { exact: true })).toBeVisible()
    await expect(card.getByText(`${count} students`, { exact: true })).toBeVisible()
    await expect(card.getByRole('listitem')).toHaveText(
      Array.from({ length: count }, (_, index) => studentName(days, index + 1)),
    )
    const lamps = card.locator('svg [data-dawn-lamp]')
    await expect(lamps).toHaveCount(10)
    expect(
      await lamps.evaluateAll((items) => items.map((item) => item.getAttribute('data-dawn-lamp'))),
    ).toEqual(Array.from({ length: 10 }, (_, index) => (off.includes(index) ? 'off' : 'lit')))
    const first = await lamps.first().boundingBox()
    const center = await lamps.nth(4).boundingBox()
    const last = await lamps.last().boundingBox()
    const arc = await card.locator('.dawn-lantern-arc').boundingBox()
    if (!first || !center || !last || !arc) throw new Error('Dawn lantern positions are missing')
    const span = (first.x + first.width / 2 - last.x - last.width / 2) / arc.width
    expect(span).toBeGreaterThan(0.8)
    expect(span).toBeLessThan(0.9)
    expect(center.y).toBeLessThan(Math.min(first.y, last.y))
  }
  await expect(downloadButtons(page)).toHaveCount(0)
  const cards = section.getByRole('article')
  const bounds = await cards.evaluateAll((items) =>
    items.map((item) => {
      const { x, y, height, width } = item.getBoundingClientRect()
      return { x, y, height, width }
    }),
  )
  if (desktop) {
    for (const { y, height, width } of bounds.slice(1)) {
      expect(y).toBe(bounds[0].y)
      expect(height).toBe(bounds[0].height)
      expect(Math.abs(width - bounds[0].width)).toBeLessThan(1)
    }
    expect(bounds[0].x).toBeGreaterThan(bounds[1].x)
    expect(bounds[1].x).toBeGreaterThan(bounds[2].x)
  } else {
    expect(bounds.map(({ x }) => x)).toEqual(bounds.map(() => bounds[0].x))
    expect(bounds[1].y).toBeGreaterThan(bounds[0].y + bounds[0].height)
    expect(bounds[2].y).toBeGreaterThan(bounds[1].y + bounds[1].height)
  }
  expect(
    await section
      .getByRole('listitem')
      .evaluateAll((items) =>
        items.every(
          (item) =>
            item.scrollWidth <= item.clientWidth + 1 && item.scrollHeight <= item.clientHeight + 1,
        ),
      ),
  ).toBe(true)
  if (desktop) {
    const footerBottoms = await cards
      .locator('footer')
      .evaluateAll((items) => items.map((item) => item.getBoundingClientRect().bottom))
    expect(footerBottoms).toHaveLength(3)
    expect(Math.max(...footerBottoms) - Math.min(...footerBottoms)).toBeLessThan(1)
  }
  await testInfo.attach('honor-roll-en', {
    body: await section.screenshot(),
    contentType: 'image/png',
  })

  await page.getByRole('button', { name: 'العربية', exact: true }).click()
  await expect(section.getByRole('heading', { level: 2 })).toHaveText('لوحات إنجاز رجال الفجر')
  await expect(section.getByText('مستويات الحضور والالتزام')).toBeVisible()
  await expect(section.getByRole('heading', { level: 3 })).toHaveText([
    'برج المواظبة',
    'قوس الفوانيس',
    'البوابة المفتوحة',
  ])
  await testInfo.attach('honor-roll-ar', {
    body: await section.screenshot(),
    contentType: 'image/png',
  })

  const offLamps = poster(page, 8).locator('[data-dawn-lamp="off"]')
  for (const lamp of await offLamps.all()) {
    await expect(lamp.locator('.lantern-frame')).toHaveCSS('opacity', '0.25')
  }
  // Give the independent timers distinct waits even when browser events share a paint frame.
  await page.evaluate(() => {
    const firstWaits = [0.5, 0, 0.99]
    let draw = 0
    Math.random = () => firstWaits[draw++] ?? (draw % 4) / 4
  })
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  const steady = poster(page, 10).locator('.lantern-light').first()
  await expect(steady).toHaveCSS('animation-name', 'lantern-breathe')
  const bursts = await offLamps.evaluateAll((lamps) =>
    Promise.all(
      lamps.map(
        (lamp) =>
          new Promise<{ time: number; peakOpacity: number; duration: number }>((resolve) => {
            const onStart = (event: Event) => {
              if (
                !(event instanceof AnimationEvent) ||
                !event.animationName.startsWith('lantern-sputter') ||
                !(event.target instanceof SVGGElement)
              )
                return
              const animation = event.target
                .getAnimations()
                .find(
                  (item) =>
                    item instanceof CSSAnimation && item.animationName === event.animationName,
                )
              const effect = animation?.effect
              const peakOpacity =
                effect instanceof KeyframeEffect
                  ? Math.max(...effect.getKeyframes().map((frame) => Number(frame.opacity)))
                  : 0
              lamp.removeEventListener('animationstart', onStart)
              window.clearTimeout(timeout)
              resolve({
                time: performance.now(),
                peakOpacity,
                duration: Number(effect?.getTiming().duration),
              })
            }
            const timeout = window.setTimeout(() => {
              lamp.removeEventListener('animationstart', onStart)
              resolve({ time: -1, peakOpacity: 0, duration: 0 })
            }, 2500)
            lamp.addEventListener('animationstart', onStart)
          }),
      ),
    ),
  )
  for (const { time, peakOpacity, duration } of bursts) {
    expect(time, 'the missed lantern starts a burst within 2.5 seconds').toBeGreaterThanOrEqual(0)
    expect(peakOpacity, 'the burst reaches full flash brightness').toBe(1)
    expect(duration, 'the flash burst lasts no longer than 250 ms').toBeLessThanOrEqual(250)
  }
  expect(bursts[0].time).not.toBe(bursts[1].time)
  const pause = section.getByRole('button', { name: 'إيقاف حركة الفوانيس' })
  await pause.press('Enter')
  const resume = section.getByRole('button', { name: 'استئناف حركة الفوانيس' })
  await expect(resume).toBeFocused()
  await expect(section.locator('[data-lantern-burst]')).toHaveCount(0)
  await resume.press('Enter')
  await expect(steady).toHaveCSS('animation-name', 'lantern-breathe')
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await expect(steady).toHaveCSS('animation-name', 'none')

  await page.route('**/api/public/dawn-milestones?periods=1', (route) =>
    route.fulfill({ json: { dates, students: students.filter(({ days }) => days === 10) } }),
  )
  await page.reload()
  await expect(poster(page, 10).getByRole('listitem')).toHaveCount(40)
  await expect(poster(page, 9).getByRole('listitem')).toHaveCount(0)
  await expect(poster(page, 8).getByRole('listitem')).toHaveCount(0)
  await expect(section.locator('[data-dawn-lamp]')).toHaveCount(30)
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
    await posters(page).getByRole('tab', { name: 'Days 11–20' }).click()
    await expect(poster(page, 7).getByRole('listitem')).toHaveText(studentName(10))
    await expect(downloadButtons(page)).toHaveCount(0)
    const beforeReconnect = requests()
    await reconnect(page)
    await expect(downloadButtons(page)).toHaveCount(3)
    await expect.poll(requests).toBeGreaterThan(beforeReconnect)
    await expect(poster(page, 7).getByRole('listitem')).toHaveText(studentName(10))
  },
)
