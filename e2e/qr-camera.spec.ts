import { expect, test, type Locator, type Page } from '@playwright/test'
import jsQR from 'jsqr'
import { create } from 'qrcode'
import { z } from 'zod'
import { courseId, mockSyntheticNotebook } from './syntheticNotebook'

const qrPayload = 'synthetic-student-qr'
const sessionId = 'synthetic-qr-session'
const scanBodySchema = z.object({ sequence: z.number(), qr: z.string() })
const stationCreationSchema = z.object({ mode: z.literal('mounted'), name: z.string().optional() })
const stationActionSchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('rename'), name: z.string() }),
  z.object({ action: z.literal('set_enabled'), enabled: z.boolean() }),
])
const stationStatus = {
  courseName: 'Synthetic course',
  date: '2026-12-01',
  expiresAt: '2099-01-01T00:00:00.000Z',
  nextSequence: 1,
}

type MountedStation = {
  sessionId: string
  name: string
  enabled: boolean
  paired: boolean
  expiresAt: string
  pairingCode: string
}

function stationSummary({ sessionId, name, enabled, paired, expiresAt }: MountedStation) {
  return { sessionId, name, enabled, paired, expiresAt }
}

function mockMountedStations() {
  const stations: MountedStation[] = []
  const sessionsPath = '/api/attendance/qr/sessions'
  return {
    stations,
    async installStaff(page: Page) {
      await page.route(
        (url) => url.pathname === sessionsPath,
        (route) => {
          if (route.request().method() === 'GET') {
            return route.fulfill({ json: { stations: stations.map(stationSummary) } })
          }
          const { name } = stationCreationSchema.parse(route.request().postDataJSON())
          const number = stations.length + 2
          const station = {
            sessionId: `${sessionId}-${number}`,
            name: name ?? `Station ${stations.length + 1}`,
            enabled: true,
            paired: false,
            expiresAt: stationStatus.expiresAt,
            pairingCode: `AS3FG5JK7${number}`,
          }
          stations.push(station)
          return route.fulfill({
            json: { ...station, pairingExpiresAt: stationStatus.expiresAt },
          })
        },
      )
      await page.route(`**${sessionsPath}/*/station`, (route) => {
        const id = new URL(route.request().url()).pathname.split('/').at(-2)
        const station = stations.find(({ sessionId }) => sessionId === id)
        if (!station) return route.fulfill({ status: 404, json: {} })
        const action = stationActionSchema.parse(route.request().postDataJSON())
        if (action.action === 'rename') station.name = action.name
        else station.enabled = action.enabled
        return route.fulfill({ json: stationSummary(station) })
      })
      await page.route(`**${sessionsPath}/*/end`, (route) => {
        expect(route.request().method()).toBe('POST')
        const id = new URL(route.request().url()).pathname.split('/').at(-2)
        const index = stations.findIndex(({ sessionId }) => sessionId === id)
        if (index < 0) return route.fulfill({ status: 404, json: {} })
        stations.splice(index, 1)
        return route.fulfill({ json: { ended: true } })
      })
    },
    async installDevice(page: Page, stationUrl: URL) {
      let connected: MountedStation | undefined
      const attempts: string[] = []
      await page.route('**/attendance-station/status', (route) =>
        route.fulfill(
          connected && stations.includes(connected)
            ? {
                json: { ...stationStatus, enabled: connected.enabled, name: connected.name },
              }
            : { status: 401, json: {} },
        ),
      )
      await page.route('**/attendance-station/pair', (route) => {
        expect(route.request().method()).toBe('POST')
        expect(route.request().url()).toBe(new URL('/attendance-station/pair', stationUrl).href)
        const { code } = z.object({ code: z.string() }).parse(route.request().postDataJSON())
        attempts.push(code)
        const station = stations.find((entry) => entry.pairingCode === code && !entry.paired)
        if (!station) return route.fulfill({ status: 403, json: {} })
        station.paired = true
        connected = station
        return route.fulfill({ json: {} })
      })
      return attempts
    },
  }
}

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

async function decodeDisplayedQr(page: Page, qr: Locator) {
  await qr.evaluate((element) => element.scrollIntoView({ block: 'center', behavior: 'instant' }))
  await expect(qr).toBeInViewport({ ratio: 1 })
  const png = await qr.screenshot({ scale: 'css' })
  const { pixels, width, height } = await page.evaluate(
    async (dataUrl) => {
      const image = new Image()
      image.src = dataUrl
      await image.decode()
      const canvas = document.createElement('canvas')
      canvas.width = image.naturalWidth
      canvas.height = image.naturalHeight
      const context = canvas.getContext('2d')
      if (!context) throw new Error('QR decoding requires a canvas context')
      context.drawImage(image, 0, 0)
      const { data, width, height } = context.getImageData(0, 0, canvas.width, canvas.height)
      return { pixels: Array.from(data), width, height }
    },
    `data:image/png;base64,${png.toString('base64')}`,
  )
  return jsQR(new Uint8ClampedArray(pixels), width, height)?.data
}

for (const language of ['en', 'ar']) {
  test(
    `pairs named self-checkout stations from their setup QRs in ${language}`,
    { tag: '@landscape' },
    async ({ page, browser }, testInfo) => {
      const ar = language === 'ar'
      const mobile = testInfo.project.name !== 'chromium'
      const mounted = mockMountedStations()
      const firstName = ar ? 'المدخل الرئيسي' : 'Main door'
      const secondName = ar ? 'المدخل الجانبي' : 'Side door'
      await mockSyntheticNotebook(page, { role: 'teacher' })
      await mounted.installStaff(page)
      if (testInfo.project.name === 'mobile')
        await page.setViewportSize({ width: 320, height: 720 })
      const setTestLanguage = (value: string) => {
        localStorage.setItem('halaqa-language-preference', value)
      }
      await page.addInitScript(setTestLanguage, language)
      await page.clock.install()

      await page.goto(`/?page=app&tab=attendance&course=${courseId}`)
      await page.getByRole('link', { name: 'QR', exact: true }).click()
      await page
        .getByRole('button', {
          name: ar ? 'إعداد التسجيل الذاتي' : 'Set up self-checkout',
        })
        .click()
      const panel = page.getByRole('region', { name: ar ? 'المحطات' : 'Stations', exact: true })
      const rows = panel.getByRole('listitem')
      const add = panel.getByRole('button', {
        name: ar ? 'إضافة محطة' : 'Add station',
        exact: true,
      })
      const rename = async (row: Locator, name: string) => {
        await row
          .getByRole('button', { name: ar ? 'إعادة تسمية المحطة' : 'Rename station', exact: true })
          .click()
        await row.getByRole('textbox', { name: ar ? 'اسم المحطة' : 'Station name' }).fill(name)
        await row.getByRole('button', { name: ar ? 'حفظ الاسم' : 'Save name', exact: true }).click()
      }
      const qrName = ar ? 'رمز QR لإعداد المحطة' : 'Station setup QR'
      await add.click()
      await expect(rows).toHaveCount(1)
      await rename(rows.first(), firstName)
      const firstRow = panel.getByRole('listitem', { name: firstName, exact: true })
      const firstQr = firstRow.getByRole('img', { name: qrName, exact: true })
      await expect(firstQr).toBeVisible()

      await add.click()
      await expect(rows).toHaveCount(2)
      await rename(rows.filter({ hasNotText: firstName }), secondName)
      const secondRow = panel.getByRole('listitem', { name: secondName, exact: true })
      const secondQr = secondRow.getByRole('img', { name: qrName, exact: true })
      await expect(secondQr).toBeVisible()
      const deleteLabel = ar ? 'حذف المحطة' : 'Delete station'
      const deleteStation = secondRow.getByRole('button', { name: deleteLabel, exact: true })
      await expect(deleteStation).toHaveAttribute('title', deleteLabel)
      const deleteTarget = await deleteStation.boundingBox()
      expect(deleteTarget?.width).toBeGreaterThanOrEqual(44)
      expect(deleteTarget?.height).toBeGreaterThanOrEqual(44)
      await testInfo.attach(`station-controls-${language}`, {
        body: await secondRow.screenshot({ scale: 'css', animations: 'disabled' }),
        contentType: 'image/png',
      })
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
        await page.evaluate(() => window.innerWidth),
      )

      const stationUrl = new URL('/attendance-station', page.url())
      const [first, second] = mounted.stations
      await expect(firstRow).toContainText(first.pairingCode)
      await expect(secondRow).toContainText(second.pairingCode)
      const deviceOptions = {
        viewport: page.viewportSize() ?? undefined,
        isMobile: mobile,
        hasTouch: mobile,
      }
      const stationContext = await browser.newContext(deviceOptions)
      const secondContext = await browser.newContext(deviceOptions)
      try {
        const station = await stationContext.newPage()
        const secondStation = await secondContext.newPage()
        await station.addInitScript(setTestLanguage, language)
        await secondStation.addInitScript(setTestLanguage, language)
        await station.clock.install()
        await secondStation.clock.install()
        const attempts = await mounted.installDevice(station, stationUrl)
        const secondAttempts = await mounted.installDevice(secondStation, stationUrl)

        const input = (device: Page) =>
          device.getByRole('textbox', { name: ar ? 'رمز الإعداد' : 'Setup code' })
        const pair = (device: Page) =>
          device.getByRole('button', { name: ar ? 'اقتران' : 'Pair', exact: true })
        const connect = async (
          device: Page,
          qr: Locator,
          { name, pairingCode: code }: MountedStation,
          posts: string[],
        ) => {
          await page.bringToFront()
          const setupLink = await decodeDisplayedQr(page, qr)
          if (!setupLink) throw new Error('The rendered setup QR was not decodable')
          expect(setupLink).toBe(`${stationUrl.href}#code=${code}`)

          const previous = [...posts]
          await device.goto(setupLink)
          await expect(device).toHaveURL(stationUrl.href)
          await expect(input(device)).toHaveValue(code)
          await expect(pair(device)).toBeInViewport({ ratio: 1 })
          expect(posts).toEqual(previous)
          await pair(device).click()
          await expect(device.getByText(name, { exact: true })).toBeVisible()
          await expect(device.getByText(stationStatus.courseName)).toBeVisible()
          await expect(input(device)).toHaveCount(0)
          expect(posts).toEqual([...previous, code])
        }

        await station.goto(stationUrl.href)
        await expect(input(station)).toBeEmpty()
        await input(station).fill('WRONGCODE9')
        await pair(station).click()
        await expect(
          station.getByText(
            ar ? 'تعذر الاقتران. تحقق من الرمز.' : 'Pairing failed. Check the code.',
          ),
        ).toBeVisible()
        expect(attempts).toEqual(['WRONGCODE9'])

        await station.goto('about:blank')
        await connect(station, firstQr, first, attempts)
        expect(
          await station.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
        ).toBe(true)
        await page.bringToFront()
        await page.clock.fastForward(15000)
        await expect(firstQr).toHaveCount(0)
        await expect(firstRow.getByText(first.pairingCode, { exact: true })).toHaveCount(0)
        await expect(secondQr).toBeVisible()
        await connect(secondStation, secondQr, second, secondAttempts)

        const enabled = (row: Locator) =>
          row.getByRole('switch', { name: ar ? 'تشغيل المحطة' : 'Station enabled', exact: true })
        const paused = (device: Page) =>
          device.getByText(ar ? 'المحطة متوقفة مؤقتًا' : 'Station paused', { exact: true })
        await page.bringToFront()
        await page.clock.fastForward(15000)
        await expect(secondQr).toHaveCount(0)
        await expect(enabled(firstRow)).toBeChecked()
        await expect(enabled(secondRow)).toBeChecked()
        await enabled(firstRow).click()
        await expect(enabled(firstRow)).not.toBeChecked()
        await expect(enabled(secondRow)).toBeChecked()
        await expect.poll(() => first.enabled).toBe(false)

        await station.bringToFront()
        await station.clock.fastForward(15000)
        await expect(paused(station)).toBeVisible()
        await secondStation.bringToFront()
        await secondStation.clock.fastForward(15000)
        await expect(paused(secondStation)).toHaveCount(0)
        expect(second.enabled).toBe(true)

        await enabled(firstRow).click()
        await expect(enabled(firstRow)).toBeChecked()
        await expect.poll(() => first.enabled).toBe(true)
        await station.bringToFront()
        await station.clock.fastForward(15000)
        await expect(paused(station)).toHaveCount(0)
        await expect(input(station)).toHaveCount(0)

        await page.bringToFront()
        await deleteStation.click()
        await expect(secondRow).toHaveCount(0)
        await expect(enabled(firstRow)).toBeChecked()
        expect(mounted.stations).toEqual([first])
        await secondStation.bringToFront()
        await secondStation.clock.fastForward(15000)
        await expect(input(secondStation)).toBeVisible()
      } finally {
        await Promise.all([stationContext.close(), secondContext.close()])
      }
    },
  )
}

for (const { language, theme } of [
  { language: 'en', theme: 'light' },
  { language: 'ar', theme: 'light' },
  { language: 'en', theme: 'dark' },
  { language: 'ar', theme: 'dark' },
]) {
  const title = `switches cameras during handheld QR attendance in ${language} ${theme}`
  test(title, { tag: '@landscape' }, async ({ page }, testInfo) => {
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
    await expect(camera).toHaveCSS('border', '5px solid rgb(74, 222, 128)')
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
    }
    if (testInfo.project.name !== 'chromium') await expect(camera).toBeInViewport({ ratio: 1 })
    await expect(front.locator('svg')).toBeVisible()
    await front.click()
    await expect.poll(cameraLabel).toBe('Synthetic front camera')
    await expect(video).toHaveClass('qr-camera-mirrored')
    await expect(rear).toBeInViewport({ ratio: 1 })
    const bounds = await rear.boundingBox()
    expect(bounds?.width).toBeGreaterThanOrEqual(44)
    expect(bounds?.height).toBeGreaterThanOrEqual(44)
    if (testInfo.project.name !== 'mobile-landscape') expect(bounds?.height).toBe(bounds?.width)
    await expect
      .poll(() => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth))
      .toBe(true)
    await testInfo.attach('QR camera frame', {
      body: await page.screenshot({ scale: 'css' }),
      contentType: 'image/png',
    })

    if (testInfo.project.name === 'chromium') {
      await rear.press('Space')
    } else {
      await rear.tap()
    }
    await expect.poll(cameraLabel).toBe('Synthetic rear camera')
    if (testInfo.project.name === 'chromium') await expect(front).toBeFocused()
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
  await expect(body).toHaveAttribute('data-qr-pulses', '500')
  expect(session.scans).toEqual([{ sequence: 1, qr: qrPayload }])

  session.setOutcome('already_present')
  await removeCard(page, status)
  await showCard(page)
  await expect(status).toHaveText('Already present · Omar', { timeout: 10000 })
  expect(session.scans.map((scan) => scan.sequence)).toEqual([1, 2])
  await expect(body).toHaveAttribute('data-qr-pulses', '500')

  session.setOutcome('fail')
  await removeCard(page, status)
  await showCard(page)
  await expect(status).toHaveText('Connection lost. Ask staff or retry.', { timeout: 10000 })
  expect(session.scans.map((scan) => scan.sequence)).toEqual([1, 2, 3, 3])
  await expect(body).toHaveAttribute('data-qr-pulses', '500')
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
