import { offlineCheckpoint } from './offlineCheckpoint'
import { expect, test } from '@playwright/test'
import { verifyAttendanceDateGuard, verifyAttendanceDateNavigation } from './attendanceDateJourney'
import { courseId, mockSyntheticNotebook } from './syntheticNotebook'

test.use({
  launchOptions: {
    args: ['--disable-blink-features=InputMultipleFieldsUI,InputMultipleFieldsUIWithPointerChecks'],
  },
})

test('fresh attendance navigation uses today and Back returns to Dashboard', async ({ page }) => {
  await verifyAttendanceDateNavigation(page)
})

for (const language of ['en', 'ar'] as const) {
  test(`confirms past attendance before saving in ${language}`, async ({ page }, testInfo) => {
    if (testInfo.project.name === 'mobile') await page.setViewportSize({ width: 320, height: 720 })
    await verifyAttendanceDateGuard(page, testInfo, language)
  })
}

test(
  'keeps the native chevron clear of the date in Arabic',
  { tag: '@offline' },
  async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== 'mobile', 'Checks the narrow attendance toolbar')
    await page.setViewportSize({ width: 390, height: 720 })
    await page.addInitScript(() => localStorage.setItem('halaqa-language-preference', 'ar'))
    await mockSyntheticNotebook(page, { names: ['طالب تجريبي'] })
    await page.goto(`/?page=app&tab=attendance&course=${courseId}&date=2026-12-01`)
    await offlineCheckpoint(page)
    const date = page.getByLabel('تاريخ الجلسة', { exact: true })
    await expect(date).toHaveValue('2026-12-01')
    await page.evaluate(() => document.fonts.ready)

    // The chooser paints its chevron at inline-end outside the value's shadow DOM.
    const cdp = await page.context().newCDPSession(page)
    const { root } = await cdp.send('DOM.getDocument')
    const { nodeId } = await cdp.send('DOM.querySelector', {
      nodeId: root.nodeId,
      selector: '.attendance-session-controls input[type="date"]',
    })
    const { node } = await cdp.send('DOM.describeNode', { nodeId, depth: 2, pierce: true })
    const value = node.shadowRoots?.[0]?.children?.[0]
    if (!value) throw new Error('Missing native chooser value')
    const { object } = await cdp.send('DOM.resolveNode', { backendNodeId: value.backendNodeId })
    if (!object.objectId) throw new Error('Missing resolved chooser objectId')
    const { result } = await cdp.send('Runtime.callFunctionOn', {
      objectId: object.objectId,
      returnByValue: true,
      functionDeclaration: `function () {
      const range = document.createRange()
      range.selectNodeContents(this)
      const value = range.getBoundingClientRect()
      const field = this.getRootNode().host.getBoundingClientRect()
      return value.left - field.left
    }`,
    })
    expect(result.value).toBeGreaterThanOrEqual(16)
    await date.fill('2026-12-29')
    await expect(page).toHaveURL((url) => url.searchParams.get('date') === '2026-12-29')
  },
)
