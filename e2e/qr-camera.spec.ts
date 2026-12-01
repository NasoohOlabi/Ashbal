import { expect, test } from '@playwright/test'
import { courseId, mockSyntheticNotebook } from './syntheticNotebook'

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
    await page.getByRole('button', { name: ar ? 'بدء المسح' : 'Start scanning' }).click()

    const camera = page.locator('.qr-camera')
    const front = page.getByRole('button', { name: ar ? 'أمامية' : 'Front', exact: true })
    const rear = page.getByRole('button', { name: ar ? 'خلفية' : 'Rear', exact: true })
    const fill = theme === 'dark' ? 'rgb(224, 200, 121)' : 'rgb(81, 86, 52)'
    await expect(camera).toHaveText('Synthetic rear camera')
    await expect(rear).toHaveCSS('background-color', fill)
    await expect(rear.locator('svg')).toBeVisible()
    await expect(front.locator('svg')).toBeHidden()
    await expect(front).toBeEnabled()
    await front.click()
    await expect(camera).toHaveText('Synthetic front camera')
    await expect(front).toHaveAttribute('aria-pressed', 'true')
    await expect(front).toHaveCSS('background-color', fill)
    await expect(front.locator('svg')).toBeVisible()
    await expect(rear.locator('svg')).toBeHidden()
    await expect(camera.locator('video')).toHaveClass('qr-camera-mirrored')
    const picker = page.getByRole('group', { name: ar ? 'الكاميرا' : 'Camera', exact: true })
    await expect(picker).toBeInViewport({ ratio: 1 })
    for (const choice of [front, rear]) {
      const bounds = await choice.boundingBox()
      expect(bounds?.width).toBeGreaterThanOrEqual(44)
      expect(bounds?.height).toBeGreaterThanOrEqual(44)
    }
    if (testInfo.project.name === 'mobile') {
      await testInfo.attach('Camera selection', {
        body: await picker.screenshot(),
        contentType: 'image/png',
      })
    }

    if (testInfo.project.name === 'mobile') {
      await rear.tap()
    } else {
      await front.focus()
      await page.keyboard.press(ar ? 'ArrowRight' : 'ArrowLeft')
      await expect(rear).toBeFocused()
      await page.keyboard.press('Space')
    }
    await expect(camera).toHaveText('Synthetic rear camera')
    await expect(rear).toHaveAttribute('aria-pressed', 'true')
    await expect(rear).toHaveCSS('background-color', fill)
    await expect(camera.locator('video')).not.toHaveClass('qr-camera-mirrored')

    await page.locator('body').evaluate((body) => body.setAttribute('data-camera-test', 'hold'))
    await front.click()
    await expect(page.locator('body')).toHaveAttribute('data-camera-test', 'opening')
    await rear.click()
    await page.evaluate(() => window.dispatchEvent(new Event('release-test-camera')))
    await expect
      .poll(() =>
        camera.locator('video').evaluate((video) => {
          if (video instanceof HTMLVideoElement && video.srcObject instanceof MediaStream) {
            return video.srcObject.getVideoTracks()[0]?.label
          }
        }),
      )
      .toBe('Synthetic rear camera')
    expect(sessions).toBe(1)
    expect(ended).toBe(0)
    await page.getByRole('button', { name: ar ? 'إنهاء الجلسة' : 'End session' }).click()
    await expect(camera).toHaveCount(0)
    expect(ended).toBe(1)
  })
}
