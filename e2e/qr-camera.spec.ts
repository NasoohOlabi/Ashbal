import { expect, test, type Locator, type Page } from '@playwright/test'
import { create } from 'qrcode'
import { z } from 'zod'
import { courseId, mockSyntheticNotebook } from './syntheticNotebook'

const qrPayload = 'synthetic-student-qr'
const sessionId = 'synthetic-qr-session'
const scanBodySchema = z.object({ sequence: z.number(), qr: z.string() })

function syntheticQrPattern(text: string) {
  const code = create(text, { errorCorrectionLevel: 'M' })
  return { size: code.modules.size, modules: Array.from(code.modules.data) }
}

async function installSyntheticCamera(page: Page, vibrate: 'record' | 'missing') {
  await page.addInitScript(
    ({ pattern, vibrate }) => {
      const pulses: number[] = []
      Object.defineProperty(navigator, 'vibrate', {
        configurable: true,
        value:
          vibrate === 'record'
            ? (duration: number) => {
                pulses.push(duration)
                document.body.dataset.qrPulses = pulses.join(',')
                return true
              }
            : undefined,
      })
      const margin = 4
      const scale = 8
      const span = pattern.size + margin * 2
      Object.defineProperty(navigator.mediaDevices, 'getUserMedia', {
        configurable: true,
        value: async () => {
          const canvas = document.createElement('canvas')
          canvas.width = span * scale
          canvas.height = span * scale
          const context = canvas.getContext('2d')
          const stream = canvas.captureStream(20)
          const [track] = stream.getVideoTracks()
          if (!track) throw new Error('Synthetic camera has no video track')
          const paint = () => {
            if (!context || track.readyState !== 'live') return
            context.fillStyle = '#ffffff'
            context.fillRect(0, 0, canvas.width, canvas.height)
            if (document.body.dataset.qrFrame !== 'clear') {
              context.fillStyle = '#000000'
              for (let row = 0; row < pattern.size; row += 1) {
                for (let col = 0; col < pattern.size; col += 1) {
                  if (!pattern.modules[row * pattern.size + col]) continue
                  context.fillRect((col + margin) * scale, (row + margin) * scale, scale, scale)
                }
              }
            }
            window.requestAnimationFrame(paint)
          }
          paint()
          Object.defineProperties(track, {
            label: { value: 'Synthetic rear camera' },
            getSettings: { value: () => ({ facingMode: 'environment' }) },
          })
          return stream
        },
      })
    },
    { pattern: syntheticQrPattern(qrPayload), vibrate },
  )
}

function mockQrSession(page: Page) {
  const scans: { sequence: number; qr: string }[] = []
  let outcome: 'saved' | 'already_present' | 'fail' = 'saved'
  let nextSequence = 1
  const expiresAt = '2099-01-01T00:00:00.000Z'
  return {
    scans,
    setOutcome(next: typeof outcome) {
      outcome = next
    },
    async install() {
      await page.route('**/api/attendance/qr/**', (route) => {
        const { pathname } = new URL(route.request().url())
        if (route.request().method() === 'POST' && pathname === '/api/attendance/qr/sessions') {
          return route.fulfill({ json: { sessionId, expiresAt } })
        }
        if (pathname === `/api/attendance/qr/sessions/${sessionId}`) {
          return route.fulfill({
            json: {
              courseName: 'Synthetic course',
              date: '2026-12-01',
              expiresAt,
              nextSequence,
            },
          })
        }
        if (pathname === `/api/attendance/qr/sessions/${sessionId}/scan`) {
          const body = scanBodySchema.parse(route.request().postDataJSON())
          scans.push(body)
          if (outcome === 'fail') return route.fulfill({ status: 503, json: {} })
          nextSequence = body.sequence + 1
          return route.fulfill({ json: { outcome, studentName: 'Omar' } })
        }
        if (pathname === `/api/attendance/qr/sessions/${sessionId}/end`) {
          return route.fulfill({ json: {} })
        }
        return route.fallback()
      })
    },
  }
}

async function startHandheldScan(page: Page) {
  await page.goto(`/?page=app&tab=attendance&course=${courseId}`)
  await page.getByRole('link', { name: 'QR', exact: true }).click()
  await page.getByRole('button', { name: 'Start scanning' }).click()
  return page.locator('.qr-scanner [role="status"]')
}

async function removeCard(page: Page, status: Locator) {
  await page.locator('body').evaluate((body) => {
    body.dataset.qrFrame = 'clear'
  })
  await expect(status).toBeEmpty({ timeout: 10_000 })
}

async function showCard(page: Page) {
  await page.locator('body').evaluate((body) => {
    delete body.dataset.qrFrame
  })
}

for (const { language, theme } of [
  { language: 'en', theme: 'light' },
  { language: 'ar', theme: 'light' },
  { language: 'en', theme: 'dark' },
  { language: 'ar', theme: 'dark' },
]) {
  test(`switches cameras during handheld QR attendance in ${language} ${theme}`, async ({
    page,
  }, testInfo) => {
    const ar = language === 'ar'
    await mockSyntheticNotebook(page, { role: 'teacher' })
    if (testInfo.project.name === 'mobile') await page.setViewportSize({ width: 320, height: 720 })
    await page.addInitScript(
      ({ language, theme }) => {
        localStorage.setItem('halaqa-language-preference', language)
        localStorage.setItem('halaqa-theme', theme)
        let previous: MediaStreamTrack | undefined
        let opening = false
        Object.defineProperty(navigator.mediaDevices, 'getUserMedia', {
          value: async ({ video }: MediaStreamConstraints) => {
            if (opening || previous?.readyState === 'live')
              throw new DOMException('Camera busy', 'NotReadableError')
            const preference = typeof video === 'object' && video.facingMode
            const facingMode =
              typeof preference === 'object' && 'ideal' in preference ? preference.ideal : undefined
            if (document.body.dataset.cameraTest === 'hold') {
              opening = true
              document.body.dataset.cameraTest = 'opening'
              await new Promise<void>((resolve) => {
                window.addEventListener('release-test-camera', () => resolve(), { once: true })
              })
              opening = false
            }
            const canvas = document.createElement('canvas')
            canvas.width = 300
            canvas.height = 400
            const context = canvas.getContext('2d')
            const stream = canvas.captureStream()
            const [track] = stream.getVideoTracks()
            Object.defineProperties(track, {
              label: {
                value: facingMode === 'user' ? 'Synthetic front camera' : 'Synthetic rear camera',
              },
              getSettings: { value: () => ({ facingMode }) },
            })
            previous = track
            context?.fillRect(0, 0, canvas.width, canvas.height)
            return stream
          },
        })
      },
      { language, theme },
    )

    let sessions = 0
    let ended = 0
    const sessionId = 'synthetic-qr-session'
    const expiresAt = '2099-01-01T00:00:00.000Z'
    await page.route('**/api/attendance/qr/sessions', (route) => {
      sessions += 1
      return route.fulfill({ json: { sessionId, expiresAt } })
    })
    await page.route(`**/api/attendance/qr/sessions/${sessionId}`, (route) =>
      route.fulfill({
        json: { courseName: 'Synthetic course', date: '2026-12-01', expiresAt, nextSequence: 1 },
      }),
    )
    await page.route(`**/api/attendance/qr/sessions/${sessionId}/end`, (route) => {
      ended += 1
      return route.fulfill({ json: {} })
    })
    await page.goto(`/?page=app&tab=attendance&course=${courseId}`)
    await page.getByRole('link', { name: 'QR', exact: true }).click()
    await expect(page.locator('.workspace-context')).toHaveCount(0)
    const frontLabel = ar ? 'التبديل إلى الكاميرا الأمامية' : 'Switch to front camera'
    const front = page.getByRole('button', { name: frontLabel, exact: true })
    const rear = page.getByRole('button', {
      name: ar ? 'التبديل إلى الكاميرا الخلفية' : 'Switch to rear camera',
      exact: true,
    })
    await expect(front).toHaveAttribute('title', frontLabel)
    await front.click()
    await rear.click()
    await page.getByRole('button', { name: ar ? 'بدء المسح' : 'Start scanning' }).click()

    const camera = page.locator('.qr-camera')
    await expect(camera.locator('.qr-camera-guide')).toHaveCSS('border-color', 'rgb(74, 222, 128)')
    const video = camera.locator('video')
    const cameraLabel = () =>
      video.evaluate((element) => {
        if (element instanceof HTMLVideoElement && element.srcObject instanceof MediaStream) {
          return element.srcObject.getVideoTracks()[0]?.label
        }
      })
    const stop = page.getByRole('button', { name: ar ? 'إيقاف' : 'Stop', exact: true })
    const end = page.getByRole('button', { name: ar ? 'إنهاء الجلسة' : 'End session' })
    await expect.poll(cameraLabel).toBe('Synthetic rear camera')
    await expect(camera.getByText('Synthetic rear camera')).toBeHidden()
    await expect(page.locator('.qr-scanner [role="status"]')).toBeEmpty()
    await expect(stop).toBeEmpty()
    await expect(end).toBeEmpty()
    await expect(stop).toBeInViewport({ ratio: 1 })
    await expect(end).toBeInViewport({ ratio: 1 })
    const preview = await camera.boundingBox()
    expect(preview).not.toBeNull()
    if (preview) expect(preview.height).toBeLessThanOrEqual((preview.width * 4 * 0.8) / 3 + 1)
    if (testInfo.project.name === 'mobile') {
      expect(await page.evaluate(() => window.scrollY)).toBe(0)
      await expect(camera).toBeInViewport({ ratio: 1 })
    }
    await expect(front.locator('svg')).toBeVisible()
    await front.click()
    await expect.poll(cameraLabel).toBe('Synthetic front camera')
    await expect(video).toHaveClass('qr-camera-mirrored')
    await expect(rear).toBeInViewport({ ratio: 1 })
    const bounds = await rear.boundingBox()
    expect(bounds?.width).toBeGreaterThanOrEqual(44)
    expect(bounds?.height).toBe(bounds?.width)
    await expect
      .poll(() => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth))
      .toBe(true)
    if (testInfo.project.name === 'mobile') {
      await testInfo.attach('Compact QR scanner', {
        body: await page.screenshot(),
        contentType: 'image/png',
      })
    }

    if (testInfo.project.name === 'mobile') {
      await rear.tap()
    } else {
      await rear.press('Space')
    }
    await expect.poll(cameraLabel).toBe('Synthetic rear camera')
    if (testInfo.project.name !== 'mobile') await expect(front).toBeFocused()
    await expect(video).not.toHaveClass('qr-camera-mirrored')

    await page.locator('body').evaluate((body) => body.setAttribute('data-camera-test', 'hold'))
    await front.click()
    await expect(page.locator('body')).toHaveAttribute('data-camera-test', 'opening')
    await rear.click()
    await page.evaluate(() => window.dispatchEvent(new Event('release-test-camera')))
    await expect.poll(cameraLabel).toBe('Synthetic rear camera')
    await stop.click()
    await expect(camera).toHaveCount(0)
    expect(ended).toBe(0)
    await page.getByRole('button', { name: ar ? 'تشغيل الكاميرا' : 'Start camera' }).click()
    await expect.poll(cameraLabel).toBe('Synthetic rear camera')
    expect(sessions).toBe(1)
    expect(ended).toBe(0)
    await end.click()
    await expect(camera).toHaveCount(0)
    expect(ended).toBe(1)
  })
}

test('pulses once when a QR scan saves Present', async ({ page }) => {
  const errors: string[] = []
  page.on('pageerror', (error) => errors.push(error.message))
  await mockSyntheticNotebook(page, { role: 'teacher' })
  await installSyntheticCamera(page, 'record')
  const session = mockQrSession(page)
  await session.install()
  const status = await startHandheldScan(page)

  await expect(status).toHaveText('Present saved · Omar', { timeout: 10000 })
  const body = page.locator('body')
  await expect(body).toHaveAttribute('data-qr-pulses', '250')
  expect(session.scans).toEqual([{ sequence: 1, qr: qrPayload }])

  session.setOutcome('already_present')
  await removeCard(page, status)
  await showCard(page)
  await expect(status).toHaveText('Already present · Omar', { timeout: 10000 })
  expect(session.scans.map((scan) => scan.sequence)).toEqual([1, 2])
  await expect(body).toHaveAttribute('data-qr-pulses', '250')

  session.setOutcome('fail')
  await removeCard(page, status)
  await showCard(page)
  await expect(status).toHaveText('Connection lost. Ask staff or retry.', { timeout: 10000 })
  expect(session.scans.map((scan) => scan.sequence)).toEqual([1, 2, 3, 3])
  await expect(body).toHaveAttribute('data-qr-pulses', '250')
  await expect(page.locator('.qr-camera')).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Retry' })).toBeVisible()
  expect(errors).toEqual([])
})

test(
  'keeps the Present confirmation when vibration is unavailable',
  { tag: '@landscape' },
  async ({ page }, testInfo) => {
    const errors: string[] = []
    page.on('pageerror', (error) => errors.push(error.message))
    await mockSyntheticNotebook(page, { role: 'teacher' })
    await installSyntheticCamera(page, 'missing')
    const session = mockQrSession(page)
    await session.install()
    const status = await startHandheldScan(page)

    await expect(status).toHaveText('Present saved · Omar', { timeout: 10000 })
    if (testInfo.project.name === 'mobile-landscape') {
      const camera = page.locator('.qr-camera')
      await expect(camera).toBeInViewport({ ratio: 0.99 })
      await expect(status).toBeInViewport({ ratio: 0.99 })
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
        801,
      )
      await testInfo.attach('qr-active-landscape', {
        body: await page.screenshot({ scale: 'css', animations: 'disabled' }),
        contentType: 'image/png',
      })
    }
    expect(session.scans).toEqual([{ sequence: 1, qr: qrPayload }])
    expect(errors).toEqual([])
  },
)
